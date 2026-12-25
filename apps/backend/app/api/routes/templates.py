from __future__ import annotations

import hashlib
import uuid

from fastapi import APIRouter, Depends, File, Form, Response, UploadFile, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.serializers import template_out
from app.api.routes.files import store_uploaded_file
from app.core.config import get_settings
from app.core.errors import AppError, conflict, not_found
from app.db.models import DocumentTemplate, DropDocJob, StoredFile, User, utcnow
from app.db.session import get_db
from app.schemas import DocumentTemplateOut, TemplateUpdateIn
from app.services.documents.extract import TEMPLATE_EXTS, mime_for_ext, sanitize_filename, validate_extension
from app.services.documents.template_engine import build_template_structure
from app.services.storage import get_storage

router = APIRouter(prefix="/templates", tags=["templates"])

MAX_ACTIVE_JOB_STATES = ("queued", "reading", "mapping")


async def _get_owned(db: AsyncSession, user: User, template_id: uuid.UUID) -> tuple[DocumentTemplate, StoredFile]:
    template = (
        await db.execute(
            select(DocumentTemplate).where(DocumentTemplate.id == template_id, DocumentTemplate.user_id == user.id)
        )
    ).scalar_one_or_none()
    if template is None:
        raise not_found("template_not_found", "Template not found.")
    file = await db.get(StoredFile, template.file_id)
    if file is None or file.user_id != user.id:
        raise not_found("template_file_not_found", "Template file not found.")
    return template, file


async def _ensure_not_in_active_job(db: AsyncSession, template_id: uuid.UUID) -> None:
    active = (
        await db.execute(
            select(DropDocJob.id)
            .where(DropDocJob.template_id == template_id, DropDocJob.status.in_(MAX_ACTIVE_JOB_STATES))
            .limit(1)
        )
    ).scalar_one_or_none()
    if active is not None:
        raise conflict("template_in_use", "This template is used by an active Drop Doc task.")


async def _parse_upload(filename: str, data: bytes) -> tuple[str, dict, str, str, str]:
    """Validate and parse a template upload. Returns name, structure, extracted_text, ext, mime."""
    settings = get_settings()
    name = sanitize_filename(filename)
    if not data:
        raise AppError(400, "empty_file", "The uploaded file is empty.")
    if len(data) > settings.max_upload_bytes:
        raise AppError(413, "file_too_large", "The uploaded file is too large.")
    ext = validate_extension(name, TEMPLATE_EXTS)
    structure, extracted_text = build_template_structure(name, data)
    return name, structure, extracted_text, ext, mime_for_ext(ext)


@router.get("", response_model=list[DocumentTemplateOut])
async def list_templates(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[DocumentTemplateOut]:
    templates = (
        await db.execute(
            select(DocumentTemplate)
            .where(DocumentTemplate.user_id == user.id)
            .order_by(DocumentTemplate.is_default.desc(), DocumentTemplate.is_favorite.desc(), DocumentTemplate.updated_at.desc())
        )
    ).scalars().all()
    file_ids = [t.file_id for t in templates]
    files: dict[uuid.UUID, StoredFile] = {}
    if file_ids:
        rows = (await db.execute(select(StoredFile).where(StoredFile.id.in_(file_ids)))).scalars().all()
        files = {f.id: f for f in rows}
    out: list[DocumentTemplateOut] = []
    for template in templates:
        file = files.get(template.file_id)
        if file is not None:
            out.append(DocumentTemplateOut(**template_out(template, file)))
    return out


@router.post("", response_model=DocumentTemplateOut, status_code=status.HTTP_201_CREATED)
async def create_template(
    file: UploadFile = File(...),
    name: str = Form(...),
    category: str = Form("General"),
    description: str = Form(""),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DocumentTemplateOut:
    clean_name = name.strip()[:160]
    if not clean_name:
        raise AppError(400, "validation_error", "Template name is required.")
    data = await file.read()
    original_name, structure, extracted_text, ext, mime = await _parse_upload(file.filename or "template", data)
    storage = get_storage()
    key = f"users/{user.id}/template/{uuid.uuid4().hex}.{ext}"
    await storage.save(key, data, mime)
    stored = StoredFile(
        user_id=user.id,
        kind="template",
        original_name=original_name,
        mime_type=mime,
        size_bytes=len(data),
        storage_key=key,
        sha256=hashlib.sha256(data).hexdigest(),
        extracted_text=None,
    )
    db.add(stored)
    await db.flush()
    existing_count = len(
        (
            await db.execute(select(DocumentTemplate.id).where(DocumentTemplate.user_id == user.id))
        ).scalars().all()
    )
    template = DocumentTemplate(
        user_id=user.id,
        name=clean_name,
        category=(category.strip() or "General")[:80],
        description=description.strip()[:2000],
        file_id=stored.id,
        structure=structure,
        extracted_text=extracted_text,
        is_default=existing_count == 0,
        is_favorite=False,
    )
    db.add(template)
    await db.commit()
    await db.refresh(template)
    await db.refresh(stored)
    return DocumentTemplateOut(**template_out(template, stored))


@router.get("/{template_id}", response_model=DocumentTemplateOut)
async def get_template(
    template_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DocumentTemplateOut:
    template, file = await _get_owned(db, user, template_id)
    return DocumentTemplateOut(**template_out(template, file))


@router.patch("/{template_id}", response_model=DocumentTemplateOut)
async def update_template(
    template_id: uuid.UUID,
    body: TemplateUpdateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DocumentTemplateOut:
    template, file = await _get_owned(db, user, template_id)
    data = body.model_dump(exclude_unset=True)
    if "name" in data:
        clean = (data["name"] or "").strip()
        if not clean:
            raise AppError(400, "validation_error", "Template name is required.")
        template.name = clean[:160]
    if "category" in data:
        template.category = ((data["category"] or "").strip() or "General")[:80]
    if "description" in data:
        template.description = (data["description"] or "").strip()[:2000]
    if data.get("is_default") is True:
        await db.execute(
            update(DocumentTemplate)
            .where(DocumentTemplate.user_id == user.id, DocumentTemplate.id != template.id)
            .values(is_default=False)
        )
        template.is_default = True
    elif data.get("is_default") is False:
        template.is_default = False
    if "is_favorite" in data and data["is_favorite"] is not None:
        template.is_favorite = bool(data["is_favorite"])
    template.updated_at = utcnow()
    await db.commit()
    await db.refresh(template)
    return DocumentTemplateOut(**template_out(template, file))


@router.put("/{template_id}/file", response_model=DocumentTemplateOut)
async def replace_template_file(
    template_id: uuid.UUID,
    file: UploadFile = File(...),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DocumentTemplateOut:
    template, stored = await _get_owned(db, user, template_id)
    await _ensure_not_in_active_job(db, template.id)
    data = await file.read()
    original_name, structure, extracted_text, ext, mime = await _parse_upload(file.filename or "template", data)
    old_key = stored.storage_key
    new_key = f"users/{user.id}/template/{uuid.uuid4().hex}.{ext}"
    await get_storage().save(new_key, data, mime)
    stored.original_name = original_name
    stored.mime_type = mime
    stored.size_bytes = len(data)
    stored.storage_key = new_key
    stored.sha256 = hashlib.sha256(data).hexdigest()
    stored.extracted_text = None
    template.structure = structure
    template.extracted_text = extracted_text
    template.updated_at = utcnow()
    await db.commit()
    await db.refresh(template)
    await db.refresh(stored)
    try:
        await get_storage().delete(old_key)
    except Exception:
        pass
    return DocumentTemplateOut(**template_out(template, stored))


@router.delete("/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_template(
    template_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    template, stored = await _get_owned(db, user, template_id)
    await _ensure_not_in_active_job(db, template.id)
    storage_key = stored.storage_key
    await db.delete(template)
    await db.flush()
    await db.delete(stored)
    await db.commit()
    try:
        await get_storage().delete(storage_key)
    except Exception:
        pass
    return Response(status_code=status.HTTP_204_NO_CONTENT)
