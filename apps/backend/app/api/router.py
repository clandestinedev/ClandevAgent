from __future__ import annotations

from fastapi import APIRouter

from app.api.routes import ai_configs, auth, chats, code, drop_doc, files, memories, templates, users

api_router = APIRouter()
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
async def health() -> dict[str, str]:
    return {"status": "ok"}
