from __future__ import annotations

import logging
import math
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import AuthContext, get_auth
from app.api.serializers import user_out
from app.core.config import Settings, get_settings
from app.core.errors import AppError, unauthorized
from app.core.security import (
    create_access_token,
    decode_access_token,
    hash_token,
    new_refresh_token,
)
from app.db.models import AuthSession, EmailLoginCode, User
from app.db.session import get_db
from app.schemas import (
    AuthOut,
    EmailCodeRequestIn,
    EmailCodeRequestOut,
    EmailCodeVerifyIn,
    LogoutIn,
    PasswordLoginIn,
    RefreshIn,
    RegisterRequestIn,
    RegisterVerifyIn,
    UserOut,
)
from app.services.ai.defaults import ensure_default_ai_config
from app.services.email_otp import (
    generate_login_code,
    hash_login_code,
    is_email_allowed,
    is_valid_email,
    normalize_email,
    send_login_code,
    verify_login_code_hash,
)
from app.services.passwords import hash_password, validate_password, verify_password

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/auth", tags=["auth"])


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _default_display_name(email: str) -> str:
    local = email.split("@", 1)[0]
    friendly = " ".join(part for part in local.replace(".", " ").replace("_", " ").replace("-", " ").split() if part)
    return (friendly.title() if friendly else "Clandev User")[:200]


def _normalize_email_or_400(raw_email: str, settings: Settings) -> str:
    email = normalize_email(raw_email)
    if not is_valid_email(email):
        raise AppError(400, "invalid_email", "Masukkan alamat email yang valid.")
    if not is_email_allowed(email, settings.email_allowed_domain_list):
        raise AppError(400, "email_domain_not_allowed", "Domain email ini tidak diizinkan.")
    return email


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


async def _issue_email_code(
    db: AsyncSession,
    email: str,
    purpose: str,
    password_hash: str | None = None,
) -> EmailCodeRequestOut:
    settings = get_settings()
    if not settings.resend_configured:
        raise AppError(503, "email_not_configured", "Login email belum dikonfigurasi di server.")

    now = datetime.now(timezone.utc)
    latest = (
        await db.execute(
            select(EmailLoginCode)
            .where(EmailLoginCode.email == email, EmailLoginCode.purpose == purpose)
            .order_by(EmailLoginCode.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if latest is not None:
        elapsed = (now - _as_utc(latest.created_at)).total_seconds()
        if elapsed < settings.email_code_resend_seconds:
            retry_after = max(1, int(math.ceil(settings.email_code_resend_seconds - elapsed)))
            raise AppError(
                429,
                "code_rate_limited",
                "Tunggu sebentar sebelum meminta kode baru.",
                headers={"Retry-After": str(retry_after)},
            )

    code = generate_login_code()
    await db.execute(
        update(EmailLoginCode)
        .where(
            EmailLoginCode.email == email,
            EmailLoginCode.purpose == purpose,
            EmailLoginCode.consumed_at.is_(None),
        )
        .values(consumed_at=now)
    )
    db.add(
        EmailLoginCode(
            email=email,
            purpose=purpose,
            code_hash=hash_login_code(email, code, purpose),
            password_hash=password_hash,
            expires_at=now + timedelta(minutes=settings.email_code_ttl_minutes),
        )
    )
    await db.flush()
    try:
        await send_login_code(email, code, purpose)
    except AppError:
        await db.rollback()
        raise
    await db.commit()
    return EmailCodeRequestOut(
        expires_in=settings.email_code_ttl_minutes * 60,
        resend_after=settings.email_code_resend_seconds,
    )


async def _consume_email_code(
    db: AsyncSession,
    email: str,
    code: str,
    purpose: str,
) -> EmailLoginCode:
    settings = get_settings()
    now = datetime.now(timezone.utc)
    record = (
        await db.execute(
            select(EmailLoginCode)
            .where(
                EmailLoginCode.email == email,
                EmailLoginCode.purpose == purpose,
                EmailLoginCode.consumed_at.is_(None),
            )
            .order_by(EmailLoginCode.created_at.desc())
            .limit(1)
            .with_for_update()
        )
    ).scalar_one_or_none()
    if record is None:
        raise AppError(400, "code_invalid", "Kode salah atau sudah kedaluwarsa.")

    if _as_utc(record.expires_at) <= now:
        record.consumed_at = now
        await db.commit()
        raise AppError(400, "code_expired", "Kode sudah kedaluwarsa. Minta kode baru.")

    attempts = int(record.attempts or 0)
    if attempts >= settings.email_code_max_attempts:
        record.consumed_at = now
        await db.commit()
        raise AppError(429, "code_too_many_attempts", "Terlalu banyak percobaan. Minta kode baru.")

    if len(code) != 6 or not code.isdigit() or not verify_login_code_hash(email, code, record.code_hash, purpose):
        record.attempts = attempts + 1
        exhausted = record.attempts >= settings.email_code_max_attempts
        if exhausted:
            record.consumed_at = now
        await db.commit()
        if exhausted:
            raise AppError(429, "code_too_many_attempts", "Terlalu banyak percobaan. Minta kode baru.")
        raise AppError(400, "code_invalid", "Kode salah. Periksa kembali email kamu.")

    record.consumed_at = now
    return record


async def _activate_user(db: AsyncSession, email: str, now: datetime, password_hash_value: str | None = None) -> User:
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None:
        user = User(
            email=email,
            name=_default_display_name(email),
            locale="id",
            password_hash=password_hash_value,
        )
        db.add(user)
    elif password_hash_value is not None and user.password_hash is None:
        user.password_hash = password_hash_value
    user.last_login_at = now
    await db.flush()
    await ensure_default_ai_config(db, user)
    return user


@router.post("/email/request", response_model=EmailCodeRequestOut)
async def request_email_code(
    body: EmailCodeRequestIn,
    db: AsyncSession = Depends(get_db),
) -> EmailCodeRequestOut:
    settings = get_settings()
    if not settings.resend_configured:
        raise AppError(503, "email_not_configured", "Login email belum dikonfigurasi di server.")
    email = _normalize_email_or_400(body.email, settings)
    return await _issue_email_code(db, email, "login")


@router.post("/email/verify", response_model=AuthOut)
async def verify_email_code(
    body: EmailCodeVerifyIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> AuthOut:
    settings = get_settings()
    email = normalize_email(body.email)
    code = (body.code or "").strip()
    if not is_valid_email(email):
        raise AppError(400, "invalid_email", "Masukkan alamat email yang valid.")

    await _consume_email_code(db, email, code, "login")
    user = await _activate_user(db, email, datetime.now(timezone.utc))
    response = await _create_session(db, user, request.headers.get("user-agent"))
    await db.commit()
    return response


@router.post("/register/request", response_model=EmailCodeRequestOut)
async def request_registration_code(
    body: RegisterRequestIn,
    db: AsyncSession = Depends(get_db),
) -> EmailCodeRequestOut:
    settings = get_settings()
    if not settings.resend_configured:
        raise AppError(503, "email_not_configured", "Login email belum dikonfigurasi di server.")
    email = _normalize_email_or_400(body.email, settings)
    validate_password(body.password)
    existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if existing is not None and existing.password_hash is not None:
        raise AppError(409, "email_already_registered", "Email ini sudah terdaftar. Silakan masuk.")
    return await _issue_email_code(db, email, "register", hash_password(body.password))


@router.post("/register/verify", response_model=AuthOut)
async def verify_registration_code(
    body: RegisterVerifyIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> AuthOut:
    email = normalize_email(body.email)
    code = (body.code or "").strip()
    if not is_valid_email(email):
        raise AppError(400, "invalid_email", "Masukkan alamat email yang valid.")

    record = await _consume_email_code(db, email, code, "register")
    existing = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if existing is not None and existing.password_hash is not None:
        await db.commit()
        raise AppError(409, "email_already_registered", "Email ini sudah terdaftar. Silakan masuk.")

    user = await _activate_user(
        db,
        email,
        datetime.now(timezone.utc),
        password_hash_value=record.password_hash,
    )
    response = await _create_session(db, user, request.headers.get("user-agent"))
    await db.commit()
    return response


@router.post("/login", response_model=AuthOut)
async def login_with_password(
    body: PasswordLoginIn,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> AuthOut:
    email = normalize_email(body.email)
    if not is_valid_email(email):
        raise AppError(400, "invalid_email", "Masukkan alamat email yang valid.")
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise AppError(401, "invalid_credentials", "Email atau password salah.")
    user.last_login_at = datetime.now(timezone.utc)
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
