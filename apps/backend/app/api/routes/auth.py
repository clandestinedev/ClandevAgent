from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request, Response, status
from google.auth.transport.requests import Request as GoogleRequest
from google.oauth2 import id_token as google_id_token
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthContext, get_auth
from app.api.serializers import user_out
from app.core.config import get_settings
from app.core.errors import AppError, unauthorized
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_token,
    new_refresh_token,
)
from app.db.models import AuthSession, User
from app.db.session import get_db
from app.schemas import AuthOut, GoogleAuthIn, LogoutIn, RefreshIn, UserOut
from app.services.ai.defaults import ensure_default_ai_config
from app.services.google_auth import validate_google_claims

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])


def verify_google_id_token(token: str) -> dict:
    """Verify Google ID token signature, issuer, and expiry. Audience is checked by the caller."""
    return google_id_token.verify_oauth2_token(token, GoogleRequest(), audience=None)


async def _create_session(db: AsyncSession, user: User, user_agent: str | None) -> AuthOut:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    raw_refresh = new_refresh_token()
    session = AuthSession(
        user_id=user.id,
        refresh_token_hash=hash_token(raw_refresh),
        user_agent=(user_agent or "")[:400] or None,
        expires_at=now + timedelta(days=settings.refresh_token_expire_days),
    )
    db.add(session)
    await db.flush()
    access = create_access_token(user.id, session.id)
    return AuthOut(
        access_token=access,
        refresh_token=raw_refresh,
        expires_in=settings.access_token_expire_minutes * 60,
        user=UserOut(**user_out(user)),
    )


@router.post("/google", response_model=AuthOut)
async def google_login(
    body: GoogleAuthIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> AuthOut:
    settings = get_settings()
    allowed_audiences = settings.google_client_id_list
    if not allowed_audiences:
        raise AppError(503, "google_not_configured", "Google Sign-In is not configured on the server.")
    try:
        info = await asyncio.to_thread(verify_google_id_token, body.id_token)
    except Exception as exc:
        logger.info("Google token verification failed: %s", type(exc).__name__)
        raise AppError(401, "google_auth_failed", "Google sign-in could not be verified.") from exc
    identity = validate_google_claims(info, allowed_audiences)
    email, google_sub = identity.email, identity.sub

    user = (await db.execute(select(User).where(User.google_sub == google_sub))).scalar_one_or_none()
    if user is None:
        existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
        if existing is not None:
            existing.google_sub = google_sub
            user = existing
        else:
            user = User(
                google_sub=google_sub,
                email=email,
                name=identity.name,
                avatar_url=identity.avatar_url,
                locale=identity.locale,
            )
            db.add(user)
    if identity.name:
        user.name = identity.name
    if identity.avatar_url:
        user.avatar_url = identity.avatar_url
    now = datetime.now(timezone.utc)
    user.last_login_at = now
    await db.flush()
    await ensure_default_ai_config(db, user)
    response = await _create_session(db, user, request.headers.get("user-agent"))
    await db.commit()
    return response


@router.post("/refresh", response_model=AuthOut)
async def refresh_session(body: RefreshIn, db: AsyncSession = Depends(get_db)) -> AuthOut:
    settings = get_settings()
    token_hash = hash_token(body.refresh_token)
    result = await db.execute(select(AuthSession).where(AuthSession.refresh_token_hash == token_hash).with_for_update())
    session = result.scalar_one_or_none()
    now = datetime.now(timezone.utc)
    if session is None or session.revoked_at is not None or session.expires_at <= now:
        raise unauthorized("session_invalid", "Session is invalid or expired.")
    user = await db.get(User, session.user_id)
    if user is None:
        raise unauthorized("session_invalid", "Session is invalid or expired.")
    raw_refresh = new_refresh_token()
    session.refresh_token_hash = hash_token(raw_refresh)
    session.expires_at = now + timedelta(days=settings.refresh_token_expire_days)
    access = create_access_token(user.id, session.id)
    await db.commit()
    return AuthOut(
        access_token=access,
        refresh_token=raw_refresh,
        expires_in=settings.access_token_expire_minutes * 60,
        user=UserOut(**user_out(user)),
    )


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(
    body: LogoutIn | None = None,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> Response:
    session = await db.get(AuthSession, auth.session_id)
    if session is not None and session.user_id == auth.user.id and session.revoked_at is None:
        session.revoked_at = datetime.now(timezone.utc)
    if body and body.refresh_token:
        other = (
            await db.execute(
                select(AuthSession).where(
                    AuthSession.refresh_token_hash == hash_token(body.refresh_token),
                    AuthSession.user_id == auth.user.id,
                )
            )
        ).scalar_one_or_none()
        if other is not None and other.revoked_at is None:
            other.revoked_at = datetime.now(timezone.utc)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/me", response_model=UserOut)
async def me(auth: AuthContext = Depends(get_auth)) -> UserOut:
    return UserOut(**user_out(auth.user))
