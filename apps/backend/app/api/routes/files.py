from __future__ import annotations

import hashlib
import logging
import uuid
from typing import Literal
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, Query, Request, Response, UploadFile, status
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.serializers import file_out
from app.core.config import get_settings
from app.core.errors import AppError, conflict, not_found
from app.core.security import decode_file_access_token
from app.db.models import DocumentTemplate, DropDocJob, StoredFile, User, Message
from app.db.session import get_db
from app.schemas import StoredFileOut
from app.services.documents.extract import (
    DOCUMENT_EXTS,
    IMAGE_EXTS,
    TEMPLATE_EXTS,
    extract_text,
    mime_for_ext,
    sanitize_filename,
    validate_extension,
)
from app.services.storage import get_storage
from app.services.documents.source import SOURCE_MIME, parse_source, source_format

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/files", tags=["files"])


async def store_uploaded_file(
    db: AsyncSession,
    *,
    user: User,
    filename: str,
    data: bytes,
    kind: str,
    allowed_exts: set[str],
    extract: bool = True,
) -> StoredFile:
    settings = get_settings()
    name = sanitize_filename(filename)
    if not data:
        raise AppError(400, "empty_file", "The uploaded file is empty.")
    if len(data) > settings.max_upload_bytes:
        raise AppError(413, "file_too_large", "The uploaded file is too large.")
    ext = validate_extension(name, allowed_exts)
    mime_type = mime_for_ext(ext)
    if ext in IMAGE_EXTS:
        valid = {
            "image/jpeg": data.startswith(b"\xff\xd8\xff"),
            "image/png": data.startswith(b"\x89PNG\r\n\x1a\n"),
            "image/gif": data.startswith((b"GIF87a", b"GIF89a")),
            "image/webp": data.startswith(b"RIFF") and data[8:12] == b"WEBP",
        }
        if not valid.get(mime_type) or len(data) < 16:
            raise AppError(400, "invalid_file", "Invalid image.")
    text: str | None = None
    if ext not in IMAGE_EXTS and extract:
        text = extract_text(data, ext)
    key = f"users/{user.id}/{kind}/{uuid.uuid4().hex}.{ext}"
    await get_storage().save(key, data, mime_type)
    stored = StoredFile(
        user_id=user.id,
        kind=kind,
        original_name=name,
        mime_type=mime_type,
        size_bytes=len(data),
        storage_key=key,
        sha256=hashlib.sha256(data).hexdigest(),
        extracted_text=text,
    )
    db.add(stored)
    await db.flush()
    return stored


@router.post("", response_model=StoredFileOut, status_code=status.HTTP_201_CREATED)
async def upload_file(
    request: Request,
    kind: Literal["attachment", "template", "drop_source"] = Query(default="attachment"),
    upload_id: str | None = Query(default=None, pattern=r"^[A-Za-z0-9-]{16,96}$"),
    original_name: str | None = Form(default=None, max_length=240),
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StoredFileOut:
    try:
        if kind == "drop_source" and len((await request.form()).getlist("file")) != 1:
            raise AppError(400, "file_part_missing", "Upload exactly one document.")
        data = await file.read(get_settings().max_upload_bytes + 1)
        filename = file.filename or "file"
        mime = file.content_type
    finally:
        await file.close()
    if kind == "drop_source":
        try:
            stored = await store_drop_source(db, user, original_name or filename, mime, data, upload_id)
        except AppError as exc:
            logger.info("Drop Doc upload rejected request_id=%s status=%s code=%s",
                        getattr(request.state, "document_request_id", None), exc.status_code, exc.code)
            raise
        return StoredFileOut(**file_out(stored))
    if kind == "attachment":
        allowed = DOCUMENT_EXTS | IMAGE_EXTS
    else:
        allowed = TEMPLATE_EXTS
    stored = await store_uploaded_file(
        db, user=user, filename=filename, data=data, kind=kind, allowed_exts=allowed, extract=True
    )
    await db.commit()
    await db.refresh(stored)
    return StoredFileOut(**file_out(stored))


async def store_drop_source(
    db: AsyncSession, user: User, filename: str, mime: str | None, data: bytes, upload_id: str | None,
) -> StoredFile:
    if not data:
        raise AppError(400, "empty_file", "The uploaded file is empty.")
    if len(data) > get_settings().max_upload_bytes:
        raise AppError(413, "file_too_large", "The uploaded file is too large.")
    owner = user.id
    name = sanitize_filename(filename)
    checksum = hashlib.sha256(data).hexdigest()
    receipt = select(StoredFile).where(StoredFile.user_id == owner, StoredFile.upload_id == upload_id)

    async def existing() -> StoredFile | None:
        if not upload_id:
            return None
        old = await db.scalar(receipt)
        if old and (old.sha256 != checksum or old.original_name != name or old.kind != "drop_source"):
            raise conflict("upload_conflict", "That upload ID already identifies a different file.")
        return old

    if old := await existing():
        return old
    ext = source_format(name, mime)
    document = await parse_source(data, ext)
    if upload_id:
        await db.execute(select(User.id).where(User.id == owner).with_for_update())
        if old := await existing():
            return old
    key = f"users/{owner}/drop_source/{uuid.uuid4().hex}.{ext}"
    storage = get_storage()
    await storage.save(key, data, SOURCE_MIME[ext])
    stored = StoredFile(user_id=owner, kind="drop_source", original_name=name, mime_type=SOURCE_MIME[ext],
                        size_bytes=len(data), storage_key=key, sha256=checksum, upload_id=upload_id,
                        document_data=document, extracted_text="\n".join(chunk["text"] for chunk in document["chunks"]))
    db.add(stored)
    try:
        await db.commit()
    except Exception:
        await db.rollback()
        await storage.delete(key)
        raise
    await db.refresh(stored)
    return stored


@router.get("/drop-source-policy")
async def drop_source_policy(_user: User = Depends(get_current_user)) -> dict[str, bool]:
    return {"idempotent": True}


@router.get("/{file_id}", response_model=StoredFileOut)
async def get_file(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StoredFileOut:
    stored = (
        await db.execute(select(StoredFile).where(StoredFile.id == file_id, StoredFile.user_id == user.id))
    ).scalar_one_or_none()
    if stored is None:
        raise not_found("file_not_found", "File not found.")
    return StoredFileOut(**file_out(stored))


@router.get("/{file_id}/content")
async def get_file_content(
    file_id: uuid.UUID,
    token: str = Query(min_length=10),
    db: AsyncSession = Depends(get_db),
) -> Response:
    owner_id = decode_file_access_token(token, file_id)
    stored = (
        await db.execute(select(StoredFile).where(StoredFile.id == file_id, StoredFile.user_id == owner_id))
    ).scalar_one_or_none()
    if stored is None:
        raise not_found("file_not_found", "File not found.")
    data = await get_storage().read(stored.storage_key)
    encoded_name = quote(stored.original_name, safe="")
    disposition = "attachment" if stored.kind == "drop_source" else "inline"
    headers = {
        "Content-Disposition": f"{disposition}; filename*=UTF-8''{encoded_name}",
        "Cache-Control": "private, max-age=1800",
        "X-Content-Type-Options": "nosniff",
    }
    if stored.kind == "drop_source":
        headers["Content-Security-Policy"] = "default-src 'none'; sandbox"
    return Response(content=data, media_type=stored.mime_type, headers=headers)


@router.delete("/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_file(
    file_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    stored = (
        await db.execute(select(StoredFile).where(StoredFile.id == file_id, StoredFile.user_id == user.id))
    ).scalar_one_or_none()
    if stored is None:
        raise not_found("file_not_found", "File not found.")
    template_ref = (
        await db.execute(select(DocumentTemplate.id).where(DocumentTemplate.file_id == file_id).limit(1))
    ).scalar_one_or_none()
    job_conditions = [DropDocJob.source_file_id == file_id]
    if template_ref is not None:
        job_conditions.append(DropDocJob.template_id == template_ref)
    job_ref = (
        await db.execute(select(DropDocJob.id).where(or_(*job_conditions)).limit(1))
    ).scalar_one_or_none()
    if template_ref is not None or job_ref is not None:
        raise conflict("file_in_use", "This file is still used by a template or Drop Doc task.")
    if await db.scalar(select(Message.id).where(Message.attachments.cast(JSONB).contains([{"file_id": str(file_id)}])).limit(1)):
        raise conflict("file_in_use", "This file belongs to a chat.")
    storage_key = stored.storage_key
    await db.delete(stored)
    await db.commit()
    await get_storage().delete(storage_key)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
