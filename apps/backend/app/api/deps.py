from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import datetime, timezone

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import unauthorized
from app.core.security import decode_access_token
from app.db.models import AuthSession, User
from app.db.session import get_db

bearer_scheme = HTTPBearer(auto_error=False, description="ClandevAgent access token")


@dataclass
class AuthContext:
    user: User
    session_id: uuid.UUID


async def get_auth(
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: AsyncSession = Depends(get_db),
) -> AuthContext:
    if credentials is None or not credentials.credentials:
        raise unauthorized()
    payload = decode_access_token(credentials.credentials)
    try:
        user_id = uuid.UUID(str(payload["sub"]))
        session_id = uuid.UUID(str(payload["sid"]))
    except (ValueError, KeyError) as exc:
        raise unauthorized("session_invalid", "Session is invalid or expired.") from exc
    session = await db.get(AuthSession, session_id)
    now = datetime.now(timezone.utc)
    if (
        session is None
        or session.user_id != user_id
        or session.revoked_at is not None
        or session.expires_at <= now
    ):
        raise unauthorized("session_invalid", "Session is invalid or expired.")
    user = await db.get(User, user_id)
    if user is None:
        raise unauthorized("session_invalid", "Session is invalid or expired.")
    return AuthContext(user=user, session_id=session_id)


async def get_current_user(auth: AuthContext = Depends(get_auth)) -> User:
    return auth.user
