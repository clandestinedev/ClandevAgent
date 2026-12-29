from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from app.core.config import get_settings
from app.core.security import create_file_access_token
from app.db.models import (
    AIConfig,
    Chat,
    CodeAgentEvent,
    CodeAgentRun,
    CodeChange,
    CodeChangeSet,
    DocumentTemplate,
    DropDocJob,
    Message,
    StoredFile,
    User,
)
from app.services.ai.base import DOCUMENT_EXECUTION

DEFAULT_CHAT_TITLE = {"id": "Percakapan baru", "en": "New conversation"}


def file_url(file_id: uuid.UUID | str, user_id: uuid.UUID | str) -> str:
    settings = get_settings()
    fid = file_id if isinstance(file_id, uuid.UUID) else uuid.UUID(str(file_id))
    uid = user_id if isinstance(user_id, uuid.UUID) else uuid.UUID(str(user_id))
    token = create_file_access_token(fid, uid)
    return f"{settings.api_prefix}/files/{fid}/content?token={token}"


def file_out(file: StoredFile, *, include_url: bool = True) -> dict[str, Any]:
    return {
        "id": file.id,
        "original_name": file.original_name,
        "mime_type": file.mime_type,
        "size_bytes": file.size_bytes,
        "kind": file.kind,
        "created_at": file.created_at,
        "content_url": file_url(file.id, file.user_id) if include_url else None,
        "document": (file.document_data or {}).get("document"),
    }


def attachment_meta(file: StoredFile, kind: str) -> dict[str, Any]:
    return {
        "file_id": str(file.id),
        "original_name": file.original_name,
        "mime_type": file.mime_type,
        "size_bytes": file.size_bytes,
        "kind": kind,
    }


def attachment_with_url(meta: dict[str, Any], user_id: uuid.UUID) -> dict[str, Any]:
    return {
        "file_id": meta["file_id"],
        "original_name": meta["original_name"],
        "mime_type": meta["mime_type"],
        "size_bytes": meta["size_bytes"],
        "kind": meta["kind"],
        "content_url": file_url(meta["file_id"], user_id),
    }


def image_snapshot(file: StoredFile) -> dict[str, Any]:
    return {
        "id": str(file.id),
        "original_name": file.original_name,
        "mime_type": file.mime_type,
        "size_bytes": file.size_bytes,
        "kind": file.kind,
        "created_at": file.created_at.isoformat(),
    }


def image_snapshot_out(snapshot: dict[str, Any], user_id: uuid.UUID) -> dict[str, Any]:
    created = snapshot.get("created_at")
    if isinstance(created, str):
        try:
            created = datetime.fromisoformat(created)
        except ValueError:
            created = datetime.now(timezone.utc)
    return {
        "id": uuid.UUID(str(snapshot["id"])),
        "original_name": snapshot["original_name"],
        "mime_type": snapshot["mime_type"],
        "size_bytes": snapshot["size_bytes"],
        "kind": snapshot.get("kind", "generated"),
        "created_at": created,
        "content_url": file_url(snapshot["id"], user_id),
    }


def ai_config_out(config: AIConfig) -> dict[str, Any]:
    return {
        "id": config.id,
        "name": config.name,
        "provider": config.provider,
        "base_url": config.base_url,
        "model_id": config.model_id,
        "capabilities": list(config.capabilities or []),
        "execution": {"documents": DOCUMENT_EXECUTION, "contextTokens": None},
        "has_api_key": bool(config.api_key_encrypted),
        "is_system": bool(config.is_system),
        "created_at": config.created_at,
        "updated_at": config.updated_at,
    }


def user_out(user: User) -> dict[str, Any]:
    return {
        "id": user.id,
        "email": user.email,
        "name": user.name,
        "avatar_url": user.avatar_url,
        "locale": user.locale if user.locale in ("id", "en") else "id",
        "nickname": user.nickname,
        "ai_nickname": user.ai_nickname,
        "memory_enabled": user.memory_enabled,
        "created_at": user.created_at,
    }


def chat_title(chat: Chat, locale: str) -> str:
    title = (chat.title or "").strip()
    if title:
        return title
    return DEFAULT_CHAT_TITLE.get(locale, DEFAULT_CHAT_TITLE["en"])


def chat_out(
    chat: Chat,
    locale: str,
    *,
    last_message: str | None = None,
    message_count: int | None = None,
) -> dict[str, Any]:
    return {
        "id": chat.id,
        "title": chat_title(chat, locale),
        "model_config_id": chat.model_config_id,
        "created_at": chat.created_at,
        "updated_at": chat.updated_at,
        "last_message": last_message,
        "message_count": message_count,
    }


def message_out(message: Message, user_id: uuid.UUID) -> dict[str, Any]:
    return {
        "id": message.id,
        "chat_id": message.chat_id,
        "role": message.role,
        "content": message.content or "",
        "status": message.status if message.status in ("complete", "stopped", "error") else "complete",
        "model_config_id": message.model_config_id,
        "model_name": message.model_name,
        "attachments": [
            attachment_with_url(meta, user_id)
            for meta in (message.attachments or [])
            if isinstance(meta, dict) and meta.get("file_id")
        ],
        "sources": [
            {"title": s.get("title", ""), "url": s.get("url", ""), "snippet": s.get("snippet")}
            for s in (message.sources or [])
            if isinstance(s, dict) and s.get("url")
        ],
        "images": [
            image_snapshot_out(snap, user_id)
            for snap in (message.images or [])
            if isinstance(snap, dict) and snap.get("id")
        ],
        "error_text": message.error_text,
        "created_at": message.created_at,
    }


def template_out(template: DocumentTemplate, file: StoredFile) -> dict[str, Any]:
    return {
        "id": template.id,
        "name": template.name,
        "category": template.category,
        "description": template.description,
        "file": file_out(file),
        "structure": template.structure or {"format": "text", "blocks": []},
        "extracted_text_preview": (template.extracted_text or "")[:800],
        "is_favorite": template.is_favorite,
        "is_default": template.is_default,
        "created_at": template.created_at,
        "updated_at": template.updated_at,
    }


def drop_doc_job_out(job: DropDocJob, source_file: StoredFile, *, include_questions: bool = False) -> dict[str, Any]:
    activity = job.document_activity or {}
    return {
        "id": job.id,
        "status": job.status,
        "stage": job.stage,
        "progress": job.progress,
        "error": job.error,
        "source_file": file_out(source_file),
        "template_id": job.template_id,
        "template_name": job.template_name,
        "model_config_id": job.model_config_id,
        "result": job.result,
        "coverage": activity.get("coverage"),
        "references": activity.get("references", []),
        "questions": activity.get("questions", []) if include_questions else [],
        "created_at": job.created_at,
        "updated_at": job.updated_at,
    }


def change_out(change: CodeChange) -> dict[str, Any]:
    return {
        "id": change.id,
        "path": change.path,
        "action": change.action,
        "previous_content": change.previous_content,
        "new_content": change.new_content,
        "status": change.status,
    }


def changeset_out(
    changeset: CodeChangeSet,
    changes: list[CodeChange],
    *,
    agent_run_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    return {
        "id": changeset.id,
        "project_id": changeset.project_id,
        "prompt": changeset.prompt,
        "explanation": changeset.explanation,
        "status": changeset.status,
        "model_config_id": changeset.model_config_id,
        "changes": [change_out(c) for c in changes],
        "created_at": changeset.created_at,
        "applied_at": changeset.applied_at,
        "undone_at": changeset.undone_at,
        "requires_approval": any(c.action == "delete" for c in changes),
        "agent_run_id": agent_run_id,
    }


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value is not None else None


def agent_run_out(run: CodeAgentRun) -> dict[str, Any]:
    steps = []
    for raw in run.steps or []:
        if not isinstance(raw, dict):
            continue
        steps.append(
            {
                "id": str(raw.get("id") or ""),
                "title": str(raw.get("title") or ""),
                "activity": str(raw.get("activity") or "working"),
                "status": raw.get("status") if raw.get("status") in ("pending", "running", "completed", "failed", "skipped") else "pending",
                "files": [str(f) for f in (raw.get("files") or [])],
                "summary": str(raw.get("summary") or ""),
                "error": raw.get("error"),
                "requires_approval": bool(raw.get("requires_approval")),
                "started_at": raw.get("started_at"),
                "finished_at": raw.get("finished_at"),
            }
        )
    logs = []
    for raw in run.logs or []:
        if not isinstance(raw, dict):
            continue
        logs.append(
            {
                "ts": str(raw.get("ts") or ""),
                "level": raw.get("level") if raw.get("level") in ("info", "success", "warning", "error") else "info",
                "scope": str(raw.get("scope") or "agent"),
                "message": str(raw.get("message") or ""),
                "files": [str(f) for f in (raw.get("files") or [])],
            }
        )
    files = []
    for raw in run.files or []:
        if not isinstance(raw, dict) or not raw.get("path"):
            continue
        action = raw.get("action") if raw.get("action") in ("create", "update", "delete") else "update"
        files.append(
            {
                "path": str(raw.get("path")),
                "action": action,
                "additions": int(raw.get("additions") or 0),
                "deletions": int(raw.get("deletions") or 0),
            }
        )
    return {
        "id": run.id,
        "project_id": run.project_id,
        "model_config_id": run.model_config_id,
        "retry_of": run.retry_of,
        "mode": "chat" if run.mode == "chat" else "agent",
        "prompt": run.prompt,
        "status": run.status if run.status in ("queued", "running", "waiting_approval", "completed", "failed", "cancelled") else "queued",
        "activity": run.activity,
        "summary": run.summary or "",
        "steps": steps,
        "logs": logs,
        "files": files,
        "iterations": int(run.iterations or 0),
        "max_iterations": int(run.max_iterations or 3),
        "changeset_id": run.changeset_id,
        "requires_approval": bool(run.requires_approval),
        "error": run.error,
        "duration_ms": run.duration_ms,
        "last_event_seq": int(run.last_event_seq or 0),
        "created_at": run.created_at,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "updated_at": run.updated_at,
    }


def agent_event_out(event: CodeAgentEvent, task_id: uuid.UUID | None = None) -> dict[str, Any]:
    """Every event carries task ID, timestamp, kind, activity, related files, and a safe summary."""
    return {
        "run_id": event.run_id,
        "task_id": str(task_id or event.run_id),
        "seq": event.seq,
        "kind": event.kind,
        "type": event.kind,
        "timestamp": event.created_at,
        "status": event.status,
        "activity": event.activity,
        "stage_status": event.stage_status,
        "summary": event.summary or "",
        "files": event.files or [],
        "data": event.data or {},
    }
