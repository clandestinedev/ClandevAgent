from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.routes import ai_configs, android, auth, chats, code, drop_doc, files, memories, templates, users
from app.core.errors import AppError
from app.db.session import get_db

api_router = APIRouter()
api_router.include_router(android.router)
api_router.include_router(auth.router)
api_router.include_router(users.router)
api_router.include_router(ai_configs.router)
api_router.include_router(files.router)
api_router.include_router(chats.router)
api_router.include_router(memories.router)
api_router.include_router(templates.router)
api_router.include_router(drop_doc.router)
api_router.include_router(code.router)


@api_router.get("/health", tags=["health"])
async def health(db: AsyncSession = Depends(get_db)) -> dict[str, str]:
    """Check database readiness. The root /health endpoint only checks the process."""
    try:
        async with asyncio.timeout(3):
            await db.execute(select(1))
    except (OSError, SQLAlchemyError) as exc:
        raise AppError(503, "api_unavailable", "Database unavailable.") from exc
    return {"status": "ok"}
