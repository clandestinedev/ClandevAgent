from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.api.serializers import user_out
from app.db.models import User
from app.db.session import get_db
from app.schemas import UserOut, UserUpdateIn

router = APIRouter(prefix="/users", tags=["users"])


@router.patch("/me", response_model=UserOut)
async def update_me(
    body: UserUpdateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> UserOut:
    data = body.model_dump(exclude_unset=True)
    for key, value in data.items():
        if key == "name" and value is not None:
            value = str(value).strip()
        setattr(user, key, value)
    await db.commit()
    await db.refresh(user)
    return UserOut(**user_out(user))
