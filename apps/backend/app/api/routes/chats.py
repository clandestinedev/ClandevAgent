from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, Response, status
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import StreamingResponse

from app.api.deps import AuthContext, get_auth, get_current_user
from app.api.serializers import (
    attachment_meta,
    chat_out,
    chat_title,
    message_out,
)
from app.core.config import get_settings
from app.core.errors import AppError, conflict, not_found
from app.db.models import AIConfig, Chat, Message, StoredFile, User, utcnow
from app.db.session import get_db
from app.schemas import (
    ChatCreateIn,
    ChatDetailOut,
    ChatOptionsIn,
    ChatOut,
    ChatRenameIn,
    ChatSendIn,
    MessageOut,
    RegenerateIn,
)
from app.services.ai.base import ResolvedAIConfig
from app.services.ai.factory import resolve_config
from app.services.documents.extract import DOCUMENT_EXTS, IMAGE_EXTS, ext_of
from app.services.generation import GenerationRequest, generation_manager
from app.services.prompts import derive_chat_title

router = APIRouter(tags=["chats"])

SSE_HEADERS = {
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
    "Connection": "keep-alive",
}


def _sse(event: str, data: Any) -> str:
    payload = json.dumps(jsonable_encoder(data), ensure_ascii=False)
    return f"event: {event}\ndata: {payload}\n\n"


async def _get_owned_chat(db: AsyncSession, user: User, chat_id: uuid.UUID) -> Chat:
    chat = (await db.execute(select(Chat).where(Chat.id == chat_id, Chat.user_id == user.id))).scalar_one_or_none()
    if chat is None:
        raise not_found("chat_not_found", "Conversation not found.")
    return chat


async def _get_owned_config(db: AsyncSession, user: User, config_id: uuid.UUID) -> AIConfig:
    config = (
        await db.execute(select(AIConfig).where(AIConfig.id == config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config is None:
        raise not_found("ai_config_not_found", "AI configuration not found.")
    return config


def _chat_detail(chat: Chat, messages: list[Message], user: User) -> ChatDetailOut:
    locale = user.locale if user.locale in ("id", "en") else "id"
    last = messages[-1].content[:160] if messages else None
    return ChatDetailOut(
        **chat_out(chat, locale, last_message=last, message_count=len(messages)),
        messages=[MessageOut(**message_out(m, user.id)) for m in messages],
    )


@router.get("/chats", response_model=list[ChatOut])
async def list_chats(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ChatOut]:
    locale = user.locale if user.locale in ("id", "en") else "id"
    chats = (
        await db.execute(select(Chat).where(Chat.user_id == user.id).order_by(Chat.updated_at.desc()))
    ).scalars().all()
    out: list[ChatOut] = []
    for chat in chats:
        last_msg = (
            await db.execute(
                select(Message)
                .where(Message.chat_id == chat.id)
                .order_by(Message.created_at.desc(), Message.id.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
        count = (
            await db.execute(select(func.count(Message.id)).where(Message.chat_id == chat.id))
        ).scalar_one()
        preview = ""
        if last_msg is not None:
            raw_preview = (last_msg.content or "").strip()
            if raw_preview:
                import re

                cleaned = re.sub(r"[#*_`>\[\]()]+", " ", raw_preview)
                preview = re.sub(r"\s+", " ", cleaned).strip()[:140]
        out.append(ChatOut(**chat_out(chat, locale, last_message=preview, message_count=int(count))))
    return out


@router.post("/chats", response_model=ChatOut, status_code=status.HTTP_201_CREATED)
async def create_chat(
    body: ChatCreateIn | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatOut:
    locale = user.locale if user.locale in ("id", "en") else "id"
    chat = Chat(user_id=user.id, title=(body.title or "").strip() if body else "")
    db.add(chat)
    await db.commit()
    await db.refresh(chat)
    return ChatOut(**chat_out(chat, locale, last_message=None, message_count=0))


@router.get("/chats/{chat_id}", response_model=ChatDetailOut)
async def get_chat(
    chat_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatDetailOut:
    chat = await _get_owned_chat(db, user, chat_id)
    messages = (
        await db.execute(
            select(Message).where(Message.chat_id == chat.id).order_by(Message.created_at.asc(), Message.id.asc())
        )
    ).scalars().all()
    return _chat_detail(chat, list(messages), user)


@router.patch("/chats/{chat_id}", response_model=ChatOut)
async def rename_chat(
    chat_id: uuid.UUID,
    body: ChatRenameIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ChatOut:
    chat = await _get_owned_chat(db, user, chat_id)
    chat.title = body.title.strip()[:200]
    chat.updated_at = utcnow()
    await db.commit()
    await db.refresh(chat)
    locale = user.locale if user.locale in ("id", "en") else "id"
    return ChatOut(**chat_out(chat, locale))


@router.delete("/chats/{chat_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_chat(
    chat_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    chat = await _get_owned_chat(db, user, chat_id)
    generation_manager.cancel_chat_tasks(chat.id, user.id)
    await db.delete(chat)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


async def _load_attachment_files(
    db: AsyncSession,
    user: User,
    attachment_ids: list[uuid.UUID],
) -> list[StoredFile]:
    unique_ids = list(dict.fromkeys(attachment_ids))
    if not unique_ids:
        return []
    if len(unique_ids) > 6:
        raise AppError(400, "too_many_files", "You can attach up to 6 files per message.")
    rows = (
        await db.execute(
            select(StoredFile).where(StoredFile.id.in_(unique_ids), StoredFile.user_id == user.id)
        )
    ).scalars().all()
    by_id = {f.id: f for f in rows}
    ordered: list[StoredFile] = []
    for fid in unique_ids:
        stored = by_id.get(fid)
        if stored is None or stored.kind != "attachment":
            raise AppError(400, "attachment_not_found", "One of the attachments could not be found.")
        ext = ext_of(stored.original_name)
        is_image = stored.mime_type.startswith("image/") or ext in IMAGE_EXTS
        if not is_image and ext not in DOCUMENT_EXTS:
            raise AppError(400, "unsupported_file_type", "Unsupported attachment type.")
        ordered.append(stored)
    return ordered


def _validate_generation_setup(
    config: ResolvedAIConfig,
    content: str,
    files: list[StoredFile],
    options: ChatOptionsIn,
) -> None:
    settings = get_settings()
    if options.web_search and options.generate_image:
        raise AppError(400, "conflicting_tools", "Turn off web search when generating an image.")
    has_image_attachment = any(
        f.mime_type.startswith("image/") or ext_of(f.original_name) in IMAGE_EXTS for f in files
    )
    if sum(f.size_bytes for f in files if f.mime_type.startswith("image/")) > 12 * 1024 * 1024:
        raise AppError(413, "file_too_large", "Images exceed 12 MB.")
    if options.generate_image and files:
        raise AppError(400, "conflicting_tools", "Image generation cannot accept attachments.")
    if options.generate_image:
        if "image_generation" not in config.capabilities:
            raise AppError(400, "image_generation_not_supported", "This model is not configured for image generation.")
        if config.provider == "anthropic":
            raise AppError(400, "image_generation_not_supported", "Anthropic does not support image generation.")
        if not content.strip():
            raise AppError(400, "image_prompt_required", "Write an image prompt first.")
    if options.web_search:
        if "web_search" not in config.capabilities:
            raise AppError(400, "web_search_not_supported", "This model is not configured for web search.")
        if not settings.tavily_api_key.strip():
            raise AppError(400, "web_search_unavailable", "Web search is not configured on the server.")
        if not content.strip() and not files:
            raise AppError(400, "web_search_failed", "Nothing to search for.")
    if has_image_attachment and not options.generate_image and "vision" not in config.capabilities:
        raise AppError(400, "vision_not_supported", "The selected model does not support images.")


@router.post("/chats/{chat_id}/messages")
async def send_message(
    chat_id: uuid.UUID,
    body: ChatSendIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    chat = await _get_owned_chat(db, user, chat_id)
    config_row = await _get_owned_config(db, user, body.config_id)
    config = resolve_config(config_row)
    files = await _load_attachment_files(db, user, body.attachment_ids)
    content = body.content.strip()
    if not content and not files:
        raise AppError(400, "empty_message", "Write a message or attach a file first.")
    _validate_generation_setup(config, content, files, body.options)

    metas: list[dict[str, Any]] = []
    for file in files:
        ext = ext_of(file.original_name)
        kind = "image" if (file.mime_type.startswith("image/") or ext in IMAGE_EXTS) else "document"
        metas.append(attachment_meta(file, kind))

    user_message = Message(
        chat_id=chat.id,
        user_id=user.id,
        role="user",
        content=content,
        status="complete",
        model_config_id=config_row.id,
        model_name=config_row.name,
        attachments=metas,
        sources=[],
        images=[],
        created_at=utcnow(),
    )
    if not (chat.title or "").strip():
        chat.title = derive_chat_title(content, [f.original_name for f in files])
    chat.model_config_id = config_row.id
    chat.updated_at = utcnow()
    db.add(user_message)
    await db.commit()
    await db.refresh(user_message)
    await db.refresh(chat)

    task = await generation_manager.start(
        GenerationRequest(
            user_id=user.id,
            chat_id=chat.id,
            user_message_id=user_message.id,
            options=body.options.model_dump(),
            replace_message_id=None,
        ),
        config,
    )

    async def event_stream():
        async for event, data in generation_manager.stream(task):
            yield _sse(event, data)

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post("/chats/{chat_id}/regenerate")
async def regenerate_message(
    chat_id: uuid.UUID,
    body: RegenerateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    chat = await _get_owned_chat(db, user, chat_id)
    config_row = await _get_owned_config(db, user, body.config_id)
    config = resolve_config(config_row)
    messages = list(
        (
            await db.execute(
                select(Message).where(Message.chat_id == chat.id).order_by(Message.created_at.asc(), Message.id.asc())
            )
        ).scalars().all()
    )
    if not messages:
        raise AppError(400, "nothing_to_regenerate", "There is no answer to regenerate.")
    target = next((m for m in messages if m.id == body.message_id), None)
    if target is None or target.role != "assistant":
        raise not_found("message_not_found", "Answer not found.")
    if messages[-1].id != target.id:
        raise conflict("cannot_regenerate", "Only the latest answer can be regenerated.")
    target_index = next(i for i, m in enumerate(messages) if m.id == target.id)
    prev_user = next((m for m in reversed(messages[:target_index]) if m.role == "user"), None)
    if prev_user is None:
        raise AppError(400, "nothing_to_regenerate", "There is no user message to regenerate from.")
    file_ids: list[uuid.UUID] = []
    for meta in prev_user.attachments or []:
        try:
            file_ids.append(uuid.UUID(str(meta.get("file_id"))))
        except (ValueError, TypeError):
            continue
    files: list[StoredFile] = []
    if file_ids:
        rows = (
            await db.execute(select(StoredFile).where(StoredFile.id.in_(file_ids), StoredFile.user_id == user.id))
        ).scalars().all()
        files = list(rows)
    _validate_generation_setup(config, prev_user.content or "", files, body.options)

    task = await generation_manager.start(
        GenerationRequest(
            user_id=user.id,
            chat_id=chat.id,
            user_message_id=prev_user.id,
            options=body.options.model_dump(),
            replace_message_id=target.id,
        ),
        config,
    )

    async def event_stream():
        async for event, data in generation_manager.stream(task):
            yield _sse(event, data)

    return StreamingResponse(event_stream(), media_type="text/event-stream", headers=SSE_HEADERS)


@router.post("/generations/{generation_id}/stop")
async def stop_generation(
    generation_id: str,
    auth: AuthContext = Depends(get_auth),
) -> dict[str, bool]:
    ok = generation_manager.stop(generation_id, auth.user.id)
    return {"ok": ok}
