from __future__ import annotations

import hashlib
import re
import uuid

from fastapi import APIRouter, Depends, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.serializers import drop_doc_job_out, file_out
from app.core.errors import AppError, conflict, not_found
from app.db.models import (
    AIConfig,
    DocumentTemplate,
    DropDocJob,
    StoredFile,
    User,
    utcnow,
)
from app.db.session import get_db
from app.schemas import (
    DropDocExportIn,
    DropDocJobCreateIn,
    DropDocJobOut,
    DropDocResultIn,
    StoredFileOut,
)
from app.services.ai.factory import resolve_config
from app.services.documents.extract import mime_for_ext
from app.services.documents.template_engine import export_docx, export_pdf
from app.services.dropdoc import cancel_dropdoc_worker, start_dropdoc_worker
from app.services.storage import get_storage

router = APIRouter(prefix="/drop-doc", tags=["drop-doc"])


def _locale(user: User) -> str:
    return user.locale if user.locale in ("id", "en") else "id"


async def _load_source(db: AsyncSession, job: DropDocJob) -> StoredFile:
    source = await db.get(StoredFile, job.source_file_id)
    if source is None:
        raise not_found("source_file_missing", "Source document not found.")
    return source


async def _get_owned_job(db: AsyncSession, user: User, job_id: uuid.UUID) -> DropDocJob:
    job = (
        await db.execute(select(DropDocJob).where(DropDocJob.id == job_id, DropDocJob.user_id == user.id))
    ).scalar_one_or_none()
    if job is None:
        raise not_found("dropdoc_not_found", "Drop Doc task not found.")
    return job


@router.post("/jobs", response_model=DropDocJobOut, status_code=status.HTTP_201_CREATED)
async def create_job(
    body: DropDocJobCreateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DropDocJobOut:
    source = (
        await db.execute(
            select(StoredFile).where(StoredFile.id == body.source_file_id, StoredFile.user_id == user.id)
        )
    ).scalar_one_or_none()
    if source is None or source.kind != "drop_source":
        raise AppError(400, "source_file_missing", "Upload a source document first.")
    if not (source.extracted_text or "").strip():
        raise AppError(400, "empty_source_text", "No readable text was found in the source document.")
    template = (
        await db.execute(
            select(DocumentTemplate).where(DocumentTemplate.id == body.template_id, DocumentTemplate.user_id == user.id)
        )
    ).scalar_one_or_none()
    if template is None:
        raise AppError(400, "template_not_found", "Choose a template from Custom Doc first.")
    config_row = (
        await db.execute(select(AIConfig).where(AIConfig.id == body.model_config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config_row is None:
        raise AppError(400, "ai_config_not_found", "Choose an AI model first.")
    resolve_config(config_row)  # fail early if the stored credential cannot be decrypted

    job = DropDocJob(
        user_id=user.id,
        source_file_id=source.id,
        template_id=template.id,
        template_name=template.name,
        model_config_id=config_row.id,
        status="queued",
        stage="queued",
        progress=0,
        error=None,
        result=None,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    start_dropdoc_worker(job.id, user.id, _locale(user))
    return DropDocJobOut(**drop_doc_job_out(job, source))


@router.get("/jobs", response_model=list[DropDocJobOut])
async def list_jobs(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[DropDocJobOut]:
    jobs = (
        await db.execute(
            select(DropDocJob).where(DropDocJob.user_id == user.id).order_by(DropDocJob.created_at.desc()).limit(60)
        )
    ).scalars().all()
    source_ids = list({job.source_file_id for job in jobs})
    sources: dict[uuid.UUID, StoredFile] = {}
    if source_ids:
        rows = (await db.execute(select(StoredFile).where(StoredFile.id.in_(source_ids)))).scalars().all()
        sources = {f.id: f for f in rows}
    out: list[DropDocJobOut] = []
    for job in jobs:
        source = sources.get(job.source_file_id)
        if source is not None:
            out.append(DropDocJobOut(**drop_doc_job_out(job, source)))
    return out


@router.get("/jobs/{job_id}", response_model=DropDocJobOut)
async def get_job(
    job_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DropDocJobOut:
    job = await _get_owned_job(db, user, job_id)
    source = await _load_source(db, job)
    return DropDocJobOut(**drop_doc_job_out(job, source))


@router.patch("/jobs/{job_id}/result", response_model=DropDocJobOut)
async def save_result(
    job_id: uuid.UUID,
    body: DropDocResultIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DropDocJobOut:
    job = await _get_owned_job(db, user, job_id)
    if job.status != "ready":
        raise conflict("job_not_ready", "This Drop Doc task is not ready to edit yet.")
    job.result = body.model_dump()
    job.updated_at = utcnow()
    await db.commit()
    await db.refresh(job)
    source = await _load_source(db, job)
    return DropDocJobOut(**drop_doc_job_out(job, source))


@router.post("/jobs/{job_id}/cancel", response_model=DropDocJobOut)
async def cancel_job(
    job_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> DropDocJobOut:
    job = await _get_owned_job(db, user, job_id)
    if job.status not in ("queued", "reading", "mapping"):
        raise conflict("job_not_cancellable", "This Drop Doc task can no longer be stopped.")
    job.status = "cancelled"
    job.stage = "cancelled"
    job.error = None
    job.updated_at = utcnow()
    await db.commit()
    cancel_dropdoc_worker(job.id)
    await db.refresh(job)
    source = await _load_source(db, job)
    return DropDocJobOut(**drop_doc_job_out(job, source))


@router.post("/jobs/{job_id}/export", response_model=StoredFileOut)
async def export_job(
    job_id: uuid.UUID,
    body: DropDocExportIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StoredFileOut:
    job = await _get_owned_job(db, user, job_id)
    if job.status != "ready" or not isinstance(job.result, dict):
        raise conflict("job_not_ready", "This Drop Doc task has no ready result to export.")
    source = await _load_source(db, job)
    sections = [s for s in (job.result.get("sections") or []) if isinstance(s, dict)]
    locale = _locale(user)
    ext = body.format
    template_bytes: bytes | None = None
    if job.template_id is not None:
        template = await db.get(DocumentTemplate, job.template_id)
        if template is not None and template.user_id == user.id:
            if (template.structure or {}).get("format") == "docx":
                template_file = await db.get(StoredFile, template.file_id)
                if template_file is not None and template_file.user_id == user.id:
                    try:
                        template_bytes = await get_storage().read(template_file.storage_key)
                    except AppError:
                        template_bytes = None
    if body.format == "docx":
        data = export_docx(
            template_name=job.template_name or "document",
            template_bytes=template_bytes,
            sections=sections,
            locale=locale,
        )
    else:
        data = export_pdf(template_name=job.template_name or "document", sections=sections, locale=locale)
    mime = (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        if ext == "docx"
        else "application/pdf"
    )
    base = re.sub(r"[^\w.\- ]+", "_", (job.template_name or "document")).strip() or "document"
    filename = f"{base[:80]}_dropdoc.{ext}"
    key = f"users/{user.id}/export/{uuid.uuid4().hex}.{ext}"
    await get_storage().save(key, data, mime)
    stored = StoredFile(
        user_id=user.id,
        kind="export",
        original_name=filename,
        mime_type=mime,
        size_bytes=len(data),
        storage_key=key,
        sha256=hashlib.sha256(data).hexdigest(),
        extracted_text=None,
    )
    db.add(stored)
    await db.commit()
    await db.refresh(stored)
    return StoredFileOut(**file_out(stored))
