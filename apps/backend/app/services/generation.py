from __future__ import annotations

import asyncio
import base64
import json
import logging
import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.serializers import attachment_meta, chat_out, file_out, image_snapshot, message_out
from app.core.config import get_settings
from app.core.errors import AppError, ProviderError
from app.db.models import Chat, Memory, Message, StoredFile, User, utcnow
from app.db.session import get_sessionmaker
from app.services.ai.base import ImageInput, ProviderMessage, ResolvedAIConfig
from app.services.ai.factory import get_adapter
from app.services.prompts import (
    build_system_prompt,
    derive_chat_title,
    user_display_name,
)
from app.services.search import web_search
from app.services.storage import get_storage

logger = logging.getLogger(__name__)


@dataclass
class GenerationRequest:
    user_id: uuid.UUID
    chat_id: uuid.UUID
    user_message_id: uuid.UUID
    options: dict[str, bool] = field(default_factory=dict)
    replace_message_id: uuid.UUID | None = None


@dataclass
class GenerationTask:
    id: str
    user_id: uuid.UUID
    chat_id: uuid.UUID
    queue: asyncio.Queue
    worker: asyncio.Task | None = None
    stopping: bool = False
    finalizing: bool = False


class _NullEmit:
    def __call__(self, event: str, data: Any) -> None:  # pragma: no cover
        return None


def _doc_block(name: str, mime: str, text: str) -> str:
    return f"[Attached document: {name} ({mime})]\n<<<DOCUMENT\n{text}\nDOCUMENT>>>\n[End of document: {name}]"


def _is_image_meta(meta: dict[str, Any]) -> bool:
    return meta.get("kind") == "image" or str(meta.get("mime_type", "")).startswith("image/")


def _ext_for_mime(mime: str) -> str:
    return {
        "image/png": "png",
        "image/jpeg": "jpg",
        "image/webp": "webp",
        "image/gif": "gif",
    }.get(mime.split(";")[0].strip().lower(), "png")


async def _load_generation_context(
    db: AsyncSession,
    request: GenerationRequest,
    emit,
) -> tuple[User, Chat, Message, list[ProviderMessage], list[dict[str, Any]], list[dict[str, Any]], str | None]:
    """Returns user, chat, current user message, provider messages, current attachment metas, current image inputs (base64 dict), current doc text."""
    settings = get_settings()
    user = await db.get(User, request.user_id)
    chat = await db.get(Chat, request.chat_id)
    current = await db.get(Message, request.user_message_id)
    if user is None or chat is None or current is None or chat.user_id != user.id:
        raise AppError(404, "chat_not_found", "Conversation not found.")

    rows = (
        await db.execute(
            select(Message).where(Message.chat_id == chat.id).order_by(Message.created_at.asc(), Message.id.asc())
        )
    ).scalars().all()
    messages_all = list(rows)
    try:
        current_index = next(i for i, m in enumerate(messages_all) if m.id == current.id)
    except StopIteration:
        current_index = len(messages_all) - 1
    history = messages_all[: current_index + 1]
    history = [m for m in history if m.id != request.replace_message_id]

    # Preload all referenced files in the history.
    file_ids: set[uuid.UUID] = set()
    for msg in history:
        for meta in msg.attachments or []:
            if not isinstance(meta, dict):
                continue
            try:
                file_ids.add(uuid.UUID(str(meta.get("file_id"))))
            except (ValueError, TypeError):
                continue
    files: dict[uuid.UUID, StoredFile] = {}
    if file_ids:
        file_rows = (await db.execute(select(StoredFile).where(StoredFile.id.in_(file_ids)))).scalars().all()
        files = {f.id: f for f in file_rows}

    memories: list[str] = []
    if user.memory_enabled:
        memory_rows = (
            await db.execute(select(Memory).where(Memory.user_id == user.id).order_by(Memory.created_at.asc()))
        ).scalars().all()
        memories = [m.content for m in memory_rows]

    locale = user.locale if user.locale in ("id", "en") else "id"
    current_metas = [m for m in (current.attachments or []) if isinstance(m, dict) and m.get("file_id")]
    doc_metas: list[tuple[dict[str, Any], StoredFile | None]] = []
    image_metas: list[tuple[dict[str, Any], StoredFile | None]] = []
    for meta in current_metas:
        try:
            fid = uuid.UUID(str(meta["file_id"]))
        except (ValueError, TypeError):
            continue
        stored = files.get(fid)
        if _is_image_meta(meta):
            image_metas.append((meta, stored))
        else:
            doc_metas.append((meta, stored))

    # Assemble provider history (everything before the current message).
    provider_messages: list[ProviderMessage] = []
    for msg in history[:-1]:
        if msg.role == "assistant":
            if msg.status != "complete" or not (msg.content or "").strip():
                continue
            provider_messages.append(ProviderMessage(role="assistant", content=msg.content))
            continue
        if msg.role != "user":
            continue
        text = msg.content or ""
        blocks: list[str] = []
        image_notes: list[str] = []
        budget = settings.max_history_document_chars
        for meta in msg.attachments or []:
            if not isinstance(meta, dict):
                continue
            try:
                stored = files.get(uuid.UUID(str(meta.get("file_id"))))
            except (ValueError, TypeError):
                stored = None
            if _is_image_meta(meta):
                image_notes.append(str(meta.get("original_name") or "image"))
                continue
            if stored and stored.extracted_text:
                excerpt = stored.extracted_text[:budget]
                blocks.append(_doc_block(stored.original_name, stored.mime_type, excerpt))
                budget -= len(excerpt)
                if budget <= 0:
                    break
        if blocks:
            text = (text + "\n\n" + "\n\n".join(blocks)).strip()
        if image_notes:
            text = (text + "\n\n[Images attached earlier: " + ", ".join(image_notes) + "]").strip()
        if text.strip():
            provider_messages.append(ProviderMessage(role="user", content=text))

    # Current user message with reading activity per document.
    total_docs = len(doc_metas)
    blocks = []
    doc_budget = settings.max_chat_document_chars
    per_doc = max(2000, settings.max_chat_document_chars // max(1, total_docs))
    for index, (meta, stored) in enumerate(doc_metas):
        emit("activity", {"stage": "reading", "detail": {"current": index + 1, "total": total_docs}})
        name = str(meta.get("original_name") or "document")
        if stored is None:
            blocks.append(f"[Attached document: {name} — file could not be loaded]")
            continue
        content = stored.extracted_text or ""
        if not content.strip():
            blocks.append(f"[Attached document: {name} — no readable text could be extracted]")
            continue
        limit = min(per_doc, max(1000, doc_budget))
        excerpt = content[:limit]
        if len(content) > limit:
            excerpt += "\n[Document excerpt truncated]"
        blocks.append(_doc_block(name, stored.mime_type, excerpt))
        doc_budget -= len(excerpt)

    current_text = current.content or ""
    if blocks:
        current_text = (current_text + "\n\n" + "\n\n".join(blocks)).strip()

    image_inputs: list[dict[str, str]] = []
    storage = get_storage()
    for meta, stored in image_metas:
        if stored is None:
            continue
        try:
            raw = await storage.read(stored.storage_key)
            image_inputs.append(
                {
                    "mime_type": stored.mime_type,
                    "data_base64": base64.b64encode(raw).decode("ascii"),
                }
            )
        except Exception:
            logger.warning("Could not load image attachment %s for generation", stored.id)
            current_text += f"\n\n[Attached image could not be loaded: {stored.original_name}]"

    provider_messages.append(
        ProviderMessage(
            role="user",
            content=current_text.strip() or "(see attachments)",
            images=[ImageInput(mime_type=i["mime_type"], data_base64=i["data_base64"]) for i in image_inputs],
        )
    )

    # Track current attachment metas (with owner-scoped snapshot) for persistence/validation.
    current_metas_clean = []
    for meta in current_metas:
        current_metas_clean.append(
            {
                "file_id": str(meta["file_id"]),
                "original_name": meta.get("original_name", "file"),
                "mime_type": meta.get("mime_type", "application/octet-stream"),
                "size_bytes": int(meta.get("size_bytes") or 0),
                "kind": meta.get("kind", "document"),
            }
        )
    return user, chat, current, provider_messages, current_metas_clean, image_inputs, ("\n\n".join(blocks) if blocks else None)


async def _persist_assistant_message(
    *,
    request: GenerationRequest,
    config: ResolvedAIConfig,
    content: str,
    status: str,
    sources: list[dict[str, Any]],
    images: list[dict[str, Any]],
    error_code: str | None,
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    async with get_sessionmaker()() as db:
        user = await db.get(User, request.user_id)
        chat = await db.get(Chat, request.chat_id)
        if user is None or chat is None or chat.user_id != user.id:
            return None
        try:
            config_uuid: uuid.UUID | None = uuid.UUID(config.id)
        except (ValueError, TypeError):
            config_uuid = None
        message: Message | None = None
        if request.replace_message_id is not None:
            target = await db.get(Message, request.replace_message_id)
            if target is not None and target.chat_id == chat.id and target.user_id == user.id and target.role == "assistant":
                message = target
        now = utcnow()
        if message is None:
            message = Message(
                chat_id=chat.id,
                user_id=user.id,
                role="assistant",
                created_at=now,
            )
            db.add(message)
        message.content = content
        message.status = status
        message.model_config_id = config_uuid
        message.model_name = config.name
        message.attachments = []
        message.sources = sources
        message.images = images
        message.error_text = error_code
        chat.model_config_id = config_uuid
        chat.updated_at = now
        if user.id is not None:
            pass
        await db.commit()
        await db.refresh(message)
        await db.refresh(chat)
        return message_out(message, user.id), chat_out(chat, user.locale if user.locale in ("id", "en") else "id")


def _empty_error(locale: str) -> str:
    return "Model tidak memberikan jawaban." if locale == "id" else "The model returned an empty response."


async def _execute(
    request: GenerationRequest,
    config: ResolvedAIConfig,
    emit,
) -> tuple[str, str, list[dict[str, Any]], list[dict[str, Any]], str | None]:
    """Run the generation. Returns content, status, sources, image snapshots, error code."""
    options = request.options or {}
    want_search = bool(options.get("web_search"))
    want_image = bool(options.get("generate_image"))
    adapter = get_adapter(config.provider)

    async with get_sessionmaker()() as db:
        user, chat, current, provider_messages, _metas, _imgs, _docs = await _load_generation_context(db, request, emit)
        locale = user.locale if user.locale in ("id", "en") else "id"
        memories = []
        if user.memory_enabled:
            rows = (
                await db.execute(select(Memory).where(Memory.user_id == user.id).order_by(Memory.created_at.asc()))
            ).scalars().all()
            memories = [m.content for m in rows]
        ai_name = (user.ai_nickname or "").strip() or "Clandev"
        raw_prompt = (current.content or "").strip()
        last_user = provider_messages[-1] if provider_messages else ProviderMessage(role="user", content="")

    if want_image:
        emit("activity", {"stage": "generating_image", "detail": {"label": ai_name}})
        prompt = raw_prompt
        if not prompt:
            raise ProviderError("image_prompt_required", "Write an image prompt first.")
        image = await adapter.generate_image(config, prompt)
        settings = get_settings()
        storage = get_storage()
        ext = _ext_for_mime(image.mime_type)
        key = f"users/{request.user_id}/generated/{uuid.uuid4().hex}.{ext}"
        await storage.save(key, image.data, image.mime_type)
        import hashlib

        async with get_sessionmaker()() as db:
            stored = StoredFile(
                user_id=request.user_id,
                kind="generated",
                original_name=f"clandev-image-{uuid.uuid4().hex[:8]}.{ext}",
                mime_type=image.mime_type,
                size_bytes=len(image.data),
                storage_key=key,
                sha256=hashlib.sha256(image.data).hexdigest(),
                extracted_text=None,
            )
            db.add(stored)
            await db.commit()
            await db.refresh(stored)
            snapshot = image_snapshot(stored)
            emit("image", file_out(stored, include_url=True))
        return "", "complete", [], [snapshot], None

    # Optional web search first, so results can be added to the system prompt.
    sources: list[dict[str, Any]] = []
    if want_search:
        emit("activity", {"stage": "searching", "detail": {}})
        query = raw_prompt
        if not query and last_user.content:
            query = last_user.content[:400]
        if not query:
            raise ProviderError("web_search_failed", "Nothing to search for in this message.")
        sources = await web_search(query, max_results=5)
        emit("sources", {"sources": sources})

    system = build_system_prompt(
        user=user,
        locale=locale,
        memories=memories,
        sources=sources if want_search else None,
    )

    emit("activity", {"stage": "thinking", "detail": {}})
    content = ""
    if config.has("streaming"):
        first = True
        async for delta in adapter.stream_chat(config, system, provider_messages, max_tokens=4096):
            if not delta:
                continue
            if first:
                first = False
                emit("activity", {"stage": "writing", "detail": {"label": ai_name}})
            content += delta
            emit("delta", {"text": delta})
    else:
        text = await adapter.complete(config, system, provider_messages, max_tokens=4096)
        if text:
            emit("activity", {"stage": "writing", "detail": {"label": ai_name}})
            content = text
            emit("delta", {"text": text})
    if not content.strip():
        raise ProviderError("provider_error", _empty_error(locale))
    return content, "complete", sources, [], None


class GenerationManager:
    def __init__(self) -> None:
        self._tasks: dict[str, GenerationTask] = {}

    async def start(self, request: GenerationRequest, config: ResolvedAIConfig) -> GenerationTask:
        task_id = uuid.uuid4().hex
        gtask = GenerationTask(id=task_id, user_id=request.user_id, chat_id=request.chat_id, queue=asyncio.Queue())
        self._tasks[task_id] = gtask
        gtask.worker = asyncio.create_task(self._run(gtask, request, config), name=f"generation-{task_id}")
        return gtask

    def stop(self, task_id: str, user_id: uuid.UUID) -> bool:
        task = self._tasks.get(task_id)
        if task is None or task.user_id != user_id:
            return False
        if task.finalizing or task.worker is None or task.worker.done():
            return False
        if task.stopping:
            return True
        task.stopping = True
        task.worker.cancel()
        return True

    def cancel_chat_tasks(self, chat_id: uuid.UUID, user_id: uuid.UUID) -> None:
        for task in list(self._tasks.values()):
            if task.chat_id == chat_id and task.user_id == user_id and task.worker and not task.worker.done():
                task.stopping = True
                task.worker.cancel()

    async def _run(self, gtask: GenerationTask, request: GenerationRequest, config: ResolvedAIConfig) -> None:
        queue: asyncio.Queue = gtask.queue
        queue.put_nowait(("generation", {"id": gtask.id}))
        partial = {"text": ""}

        def emit(event: str, data: Any) -> None:
            if event == "delta" and isinstance(data, dict):
                partial["text"] += str(data.get("text") or "")
            queue.put_nowait((event, data))

        content = ""
        status = "complete"
        sources: list[dict[str, Any]] = []
        images: list[dict[str, Any]] = []
        error_code: str | None = None
        error_message: str | None = None
        error_event: str | None = None

        try:
            try:
                content, status, sources, images, error_code = await _execute(request, config, emit)
            except asyncio.CancelledError:
                status = "stopped"
                error_code = None
                error_event = None
            except ProviderError as exc:
                status = "error"
                error_code = exc.code
                error_message = exc.message
                error_event = exc.code
            except AppError as exc:
                status = "error"
                error_code = exc.code
                error_message = exc.message
                error_event = exc.code
            except Exception as exc:  # noqa: BLE001
                logger.exception("Generation failed unexpectedly: %s", type(exc).__name__)
                status = "error"
                error_code = "internal_error"
                error_message = "The agent could not finish this answer."
                error_event = "internal_error"

            if status in ("error", "stopped"):
                content = partial["text"]

            gtask.finalizing = True
            persisted = None
            try:
                persisted = await _persist_assistant_message(
                    request=request,
                    config=config,
                    content=content,
                    status=status if status in ("complete", "stopped", "error") else "error",
                    sources=sources,
                    images=images,
                    error_code=error_code,
                )
            except Exception as exc:  # noqa: BLE001
                logger.exception("Could not persist assistant message: %s", type(exc).__name__)
                persisted = None
            if error_event:
                emit("error", {"code": error_event, "message": error_message or "Generation failed."})
            if persisted is not None:
                message_payload, chat_payload = persisted
                emit("done", {"message": message_payload, "chat": chat_payload})
            else:
                emit("error", {"code": "persist_failed", "message": "The answer could not be saved."})
            queue.put_nowait(None)
        except asyncio.CancelledError:
            queue.put_nowait(None)
        finally:
            gtask.finalizing = True
            self._tasks.pop(gtask.id, None)

    async def stream(self, task: GenerationTask) -> AsyncIterator[tuple[str, Any]]:
        while True:
            item = await task.queue.get()
            if item is None:
                break
            yield item


generation_manager = GenerationManager()
