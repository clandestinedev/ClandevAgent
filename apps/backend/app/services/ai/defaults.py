"""Built-in free model provisioning.

Every user gets one server-managed ``AIConfig`` row (``is_system=True``) so the
mobile app can chat immediately after Gmail sign-in without entering a key.
The credential comes from server environment variables, is encrypted with Fernet
in the database, and is never returned to clients.
"""
from __future__ import annotations

import logging

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.security import decrypt_secret, encrypt_secret
from app.core.urls import validate_ai_base_url
from app.db.models import AIConfig, User
from app.db.session import get_sessionmaker

logger = logging.getLogger(__name__)
_VALIDATED_BASE_URLS: dict[tuple[str, bool], str] = {}


async def _normalized_base_url(raw_base: str) -> str:
    cache_key = (raw_base, bool(settings_allow_private()))
    cached = _VALIDATED_BASE_URLS.get(cache_key)
    if cached is not None:
        return cached
    normalized = await validate_ai_base_url(raw_base)
    _VALIDATED_BASE_URLS[cache_key] = normalized
    return normalized


def settings_allow_private() -> bool:
    return get_settings().allow_private_ai_endpoints


async def ensure_default_ai_config(db: AsyncSession, user: User) -> tuple[AIConfig | None, bool]:
    """Create or refresh the user's built-in free model config.

    Returns ``(config, changed)``; the caller owns the transaction.
    """
    settings = get_settings()
    if not settings.default_ai_configured:
        return None, False

    key = settings.default_ai_api_key.strip()
    name = settings.default_ai_name.strip() or "Clandev Free"
    model_id = settings.default_ai_model_id.strip()
    capabilities = settings.default_ai_capability_list
    raw_base = settings.default_ai_base_url.strip().rstrip("/")
    if raw_base == "https://api.tokenrouter.com/v1" and model_id == "deepseek/deepseek-v4.1-flash-1214-free":
        capabilities = [capability for capability in capabilities if capability != "vision"]

    existing = (
        await db.execute(
            select(AIConfig).where(AIConfig.user_id == user.id, AIConfig.is_system.is_(True))
        )
    ).scalars().first()

    if existing is None:
        try:
            base_url = await _normalized_base_url(raw_base)
        except AppError as exc:
            logger.error("Default AI base URL is invalid (%s); built-in model unavailable.", exc.code)
            return None, False
        config = AIConfig(
            user_id=user.id,
            name=name,
            provider=settings.default_ai_provider,
            base_url=base_url,
            api_key_encrypted=encrypt_secret(key),
            model_id=model_id,
            capabilities=capabilities,
            is_system=True,
        )
        db.add(config)
        await db.flush()
        return config, True

    changed = False
    if existing.base_url != raw_base:
        try:
            normalized = await _normalized_base_url(raw_base)
        except AppError as exc:
            logger.error("Default AI base URL is invalid (%s); keeping previous URL.", exc.code)
            normalized = existing.base_url
        if normalized != existing.base_url:
            existing.base_url = normalized
            changed = True
    for field, value in (
        ("name", name),
        ("provider", settings.default_ai_provider),
        ("model_id", model_id),
    ):
        if getattr(existing, field) != value:
            setattr(existing, field, value)
            changed = True
    if list(existing.capabilities or []) != capabilities:
        existing.capabilities = capabilities
        changed = True
    try:
        current_key = decrypt_secret(existing.api_key_encrypted)
    except Exception:  # noqa: BLE001 - corrupted ciphertext is replaced
        current_key = None
    if current_key != key:
        existing.api_key_encrypted = encrypt_secret(key)
        changed = True
    if changed:
        await db.flush()
    return existing, changed


async def backfill_default_ai_configs() -> None:
    """Ensure every existing user has the latest built-in free model config on startup."""
    settings = get_settings()
    if not settings.default_ai_configured:
        logger.info("Default AI is disabled (DEFAULT_AI_ENABLED=false or missing credentials).")
        return
    async with get_sessionmaker()() as db:
        users = (await db.execute(select(User))).scalars().all()
        updated = 0
        for user in users:
            _, changed = await ensure_default_ai_config(db, user)
            if changed:
                updated += 1
        if updated:
            await db.commit()
            logger.info("Synced built-in free model for %s user(s)", updated)
