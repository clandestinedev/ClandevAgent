from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.core.errors import not_found
from app.db.models import Memory, User, utcnow
from app.db.session import get_db
from app.schemas import MemoryIn, MemoryOut

router = APIRouter(prefix="/memories", tags=["memories"])


async def _get_owned(db: AsyncSession, user: User, memory_id: uuid.UUID) -> Memory:
    memory = (
        await db.execute(select(Memory).where(Memory.id == memory_id, Memory.user_id == user.id))
    ).scalar_one_or_none()
    if memory is None:
        raise not_found("memory_not_found", "Memory not found.")
    return memory


@router.get("", response_model=list[MemoryOut])
async def list_memories(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[MemoryOut]:
    rows = (
        await db.execute(select(Memory).where(Memory.user_id == user.id).order_by(Memory.updated_at.desc()))
    ).scalars().all()
    return [MemoryOut.model_validate(m) for m in rows]


@router.post("", response_model=MemoryOut, status_code=status.HTTP_201_CREATED)
async def create_memory(
    body: MemoryIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> MemoryOut:
    memory = Memory(user_id=user.id, content=body.content)
    db.add(memory)
    await db.commit()
    await db.refresh(memory)
    return MemoryOut.model_validate(memory)


@router.patch("/{memory_id}", response_model=MemoryOut)
async def update_memory(
    memory_id: uuid.UUID,
    body: MemoryIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> MemoryOut:
    memory = await _get_owned(db, user, memory_id)
    memory.content = body.content
    memory.updated_at = utcnow()
    await db.commit()
    await db.refresh(memory)
    return MemoryOut.model_validate(memory)


@router.delete("/{memory_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_memory(
    memory_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    memory = await _get_owned(db, user, memory_id)
    await db.delete(memory)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)
