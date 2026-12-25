from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.serializers import ai_config_out
from app.core.errors import AppError, ProviderError, not_found
from app.core.security import decrypt_secret, encrypt_secret
from app.core.urls import validate_ai_base_url
from app.db.models import AIConfig, User
from app.db.session import get_db
from app.schemas import (
    AIConfigCreateIn,
    AIConfigOut,
    AIConfigTestIn,
    AIConfigUpdateIn,
    ConnectionTestOut,
)
from app.services.ai.base import ResolvedAIConfig
from app.services.ai.defaults import ensure_default_ai_config
from app.services.ai.factory import get_adapter

router = APIRouter(prefix="/ai-configs", tags=["ai-configs"])


async def _get_owned(db: AsyncSession, user: User, config_id: uuid.UUID) -> AIConfig:
    config = (
        await db.execute(select(AIConfig).where(AIConfig.id == config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config is None:
        raise not_found("ai_config_not_found", "AI configuration not found.")
    return config


@router.get("", response_model=list[AIConfigOut])
async def list_configs(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[AIConfigOut]:
    _, changed = await ensure_default_ai_config(db, user)
    if changed:
        await db.commit()
    rows = (
        await db.execute(
            select(AIConfig)
            .where(AIConfig.user_id == user.id)
            .order_by(AIConfig.is_system.desc(), AIConfig.created_at.asc(), AIConfig.id.asc())
        )
    ).scalars().all()
    return [AIConfigOut(**ai_config_out(c)) for c in rows]


@router.post("", response_model=AIConfigOut, status_code=status.HTTP_201_CREATED)
async def create_config(
    body: AIConfigCreateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AIConfigOut:
    normalized_url = await validate_ai_base_url(body.base_url)
    config = AIConfig(
        user_id=user.id,
        name=body.name,
        provider=body.provider,
        base_url=normalized_url,
        api_key_encrypted=encrypt_secret(body.api_key),
        model_id=body.model_id,
        capabilities=list(body.capabilities),
    )
    db.add(config)
    await db.commit()
    await db.refresh(config)
    return AIConfigOut(**ai_config_out(config))


@router.get("/{config_id}", response_model=AIConfigOut)
async def get_config(
    config_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AIConfigOut:
    config = await _get_owned(db, user, config_id)
    return AIConfigOut(**ai_config_out(config))


@router.patch("/{config_id}", response_model=AIConfigOut)
async def update_config(
    config_id: uuid.UUID,
    body: AIConfigUpdateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> AIConfigOut:
    config = await _get_owned(db, user, config_id)
    if config.is_system:
        raise AppError(403, "system_config_locked", "The built-in free model is managed by the server.")
    data = body.model_dump(exclude_unset=True)
    if data.get("base_url"):
        data["base_url"] = await validate_ai_base_url(data["base_url"])
    api_key = data.pop("api_key", None)
    if api_key:
        config.api_key_encrypted = encrypt_secret(api_key)
    for key, value in data.items():
        if value is not None:
            setattr(config, key, value)
    await db.commit()
    await db.refresh(config)
    return AIConfigOut(**ai_config_out(config))


@router.delete("/{config_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_config(
    config_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    config = await _get_owned(db, user, config_id)
    if config.is_system:
        raise AppError(403, "system_config_locked", "The built-in free model is managed by the server.")
    await db.delete(config)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/test", response_model=ConnectionTestOut)
async def test_config(
    body: AIConfigTestIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ConnectionTestOut:
    api_key = body.api_key
    if not api_key and body.id is not None:
        config = await _get_owned(db, user, body.id)
        if config.api_key_encrypted:
            api_key = decrypt_secret(config.api_key_encrypted)
    if not api_key:
        raise AppError(400, "missing_api_key", "Enter an API key before testing the connection.")
    normalized_url = await validate_ai_base_url(body.base_url)
    resolved = ResolvedAIConfig(
        id=str(body.id) if body.id else "test",
        name=body.name or "Test",
        provider=body.provider,
        base_url=normalized_url,
        api_key=api_key,
        model_id=body.model_id,
        capabilities=list(body.capabilities or []),
    )
    adapter = get_adapter(body.provider)
    try:
        latency = await adapter.test_connection(resolved)
    except ProviderError as exc:
        raise AppError(400, exc.code, exc.message) from exc
    return ConnectionTestOut(ok=True, latency_ms=latency)
