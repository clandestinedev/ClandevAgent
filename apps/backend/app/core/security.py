from __future__ import annotations

import base64
import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from functools import lru_cache

import jwt
from cryptography.fernet import Fernet, InvalidToken

from app.core.config import get_settings
from app.core.errors import AppError


@lru_cache
def _fernet() -> Fernet:
    key = get_settings().resolved_encryption_key
    try:
        return Fernet(key.encode("ascii"))
    except Exception as exc:  # pragma: no cover - configuration error
        raise RuntimeError("APP_ENCRYPTION_KEY is not a valid Fernet key") from exc


def reset_crypto_cache() -> None:
    _fernet.cache_clear()


def encrypt_secret(value: str) -> str:
    return _fernet().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt_secret(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise AppError(
            500,
            "secret_decryption_failed",
            "Stored credential could not be decrypted. Re-enter the API key in Custom AI.",
        ) from exc


def mask_key_hint(encrypted: str) -> None:  # pragma: no cover - intentionally no hints exposed
    return None


def hash_token(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def safe_compare(a: str, b: str) -> bool:
    import hmac

    return hmac.compare_digest(a.encode("utf-8"), b.encode("utf-8"))


def generate_encryption_key() -> str:
    return Fernet.generate_key().decode("ascii")


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


# ---------------------------------------------------------------------------
# Tokens
# ---------------------------------------------------------------------------


def create_access_token(user_id: uuid.UUID, session_id: uuid.UUID) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "sid": str(session_id),
        "jti": uuid.uuid4().hex,
        "type": "access",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.access_token_expire_minutes)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_access_token(token: str) -> dict:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.PyJWTError as exc:
        raise AppError(401, "session_invalid", "Session is invalid or expired.") from exc
    if payload.get("type") != "access" or not payload.get("sub") or not payload.get("sid"):
        raise AppError(401, "session_invalid", "Session is invalid or expired.")
    return payload


def new_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def create_file_access_token(file_id: uuid.UUID, user_id: uuid.UUID) -> str:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "fid": str(file_id),
        "type": "file",
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(minutes=settings.file_access_token_minutes)).timestamp()),
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm=settings.jwt_algorithm)


def decode_file_access_token(token: str, file_id: uuid.UUID) -> uuid.UUID:
    settings = get_settings()
    try:
        payload = jwt.decode(token, settings.jwt_secret, algorithms=[settings.jwt_algorithm])
    except jwt.PyJWTError as exc:
        raise AppError(401, "session_invalid", "File link is invalid or expired.") from exc
    if payload.get("type") != "file" or payload.get("fid") != str(file_id) or not payload.get("sub"):
        raise AppError(401, "session_invalid", "File link is invalid or expired.")
    return uuid.UUID(str(payload["sub"]))
