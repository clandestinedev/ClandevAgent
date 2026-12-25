from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from app.core.errors import AppError


@dataclass
class GoogleIdentity:
    sub: str
    email: str
    name: str
    avatar_url: str | None
    locale: str


def validate_google_claims(info: dict[str, Any], allowed_audiences: list[str]) -> GoogleIdentity:
    if not allowed_audiences:
        raise AppError(503, "google_not_configured", "Google Sign-In is not configured on the server.")
    audience = str(info.get("aud") or "")
    if audience not in allowed_audiences:
        raise AppError(401, "google_auth_failed", "Google token audience is not allowed.")
    email = str(info.get("email") or "").strip().lower()
    email_verified = info.get("email_verified")
    verified = email_verified is True or str(email_verified).lower() == "true"
    if not email or not verified:
        raise AppError(401, "google_auth_failed", "Google account email is not verified.")
    sub = str(info.get("sub") or "").strip()
    if not sub:
        raise AppError(401, "google_auth_failed", "Google account subject is missing.")
    google_locale = str(info.get("locale") or "").lower()
    return GoogleIdentity(
        sub=sub,
        email=email[:320],
        name=str(info.get("name") or email.split("@")[0])[:200],
        avatar_url=(str(info.get("picture") or "") or None),
        locale="en" if google_locale.startswith("en") else "id",
    )
