"""Short-lived download for a verified APK staged by the operator."""
from __future__ import annotations

import time
from pathlib import Path

from fastapi import APIRouter
from fastapi.responses import FileResponse

from app.core.config import get_settings
from app.core.errors import not_found
from app.core.security import hash_token

router = APIRouter(prefix="/android", include_in_schema=False)


def update_path(ticket: str) -> Path:
    root = Path(get_settings().storage_local_dir).expanduser()
    return root / "android-updates" / (hash_token(ticket) + ".apk")


@router.api_route("/ClandevAgent.apk", methods=["GET", "HEAD"])
async def download_update(ticket: str = "") -> FileResponse:
    apk = update_path(ticket)
    if len(ticket) != 43 or apk.is_symlink() or not apk.is_file() or time.time() - apk.stat().st_mtime >= 86400:
        raise not_found("file_not_found")
    return FileResponse(
        apk,
        filename="ClandevAgent.apk",
        media_type="application/vnd.android.package-archive",
        headers={"Cache-Control": "private, no-store", "X-Robots-Tag": "noindex"},
    )
