from __future__ import annotations

import asyncio
import logging
import shutil
from abc import ABC, abstractmethod
from functools import lru_cache
from pathlib import Path, PurePosixPath

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.core.config import get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)


class StorageService(ABC):
    @abstractmethod
    async def save(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> str: ...

    @abstractmethod
    async def read(self, key: str) -> bytes: ...

    @abstractmethod
    async def delete(self, key: str) -> None: ...


def _safe_parts(key: str) -> list[str]:
    pure = PurePosixPath(key)
    if pure.is_absolute() or any(part in ("..", "") for part in pure.parts):
        raise AppError(400, "invalid_storage_key", "Invalid storage key.")
    return list(pure.parts)


class LocalStorage(StorageService):
    def __init__(self, root: str) -> None:
        self.root = Path(root).expanduser().resolve()
        self.root.mkdir(parents=True, exist_ok=True)

    def _path(self, key: str) -> Path:
        target = self.root.joinpath(*_safe_parts(key))
        if not str(target).startswith(str(self.root)):
            raise AppError(400, "invalid_storage_key", "Invalid storage key.")
        return target

    async def save(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
        target = self._path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        await asyncio.to_thread(target.write_bytes, data)
        return key

    async def read(self, key: str) -> bytes:
        target = self._path(key)
        if not target.is_file():
            raise AppError(404, "file_missing", "File content is no longer available.")
        return await asyncio.to_thread(target.read_bytes)

    async def delete(self, key: str) -> None:
        target = self._path(key)
        if target.is_file():
            await asyncio.to_thread(target.unlink)
        elif target.is_dir():  # pragma: no cover - keys are file paths
            await asyncio.to_thread(shutil.rmtree, target, True)


class S3Storage(StorageService):
    def __init__(self) -> None:
        settings = get_settings()
        kwargs: dict = {
            "region_name": settings.s3_region,
            "config": Config(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 3}),
        }
        if settings.s3_endpoint_url:
            kwargs["endpoint_url"] = settings.s3_endpoint_url
        if settings.s3_access_key and settings.s3_secret_key:
            kwargs["aws_access_key_id"] = settings.s3_access_key
            kwargs["aws_secret_access_key"] = settings.s3_secret_key
        self.bucket = settings.s3_bucket
        self.client = boto3.client("s3", **kwargs)

    def _save_sync(self, key: str, data: bytes, content_type: str) -> None:
        self.client.put_object(Bucket=self.bucket, Key=key, Body=data, ContentType=content_type)

    def _read_sync(self, key: str) -> bytes:
        response = self.client.get_object(Bucket=self.bucket, Key=key)
        return response["Body"].read()

    def _delete_sync(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=key)

    async def save(self, key: str, data: bytes, content_type: str = "application/octet-stream") -> str:
        _safe_parts(key)
        try:
            await asyncio.to_thread(self._save_sync, key, data, content_type)
            return key
        except (BotoCoreError, ClientError) as exc:
            logger.error("Object storage save failed: %s", type(exc).__name__)
            raise AppError(502, "storage_error", "Could not store the file in object storage.") from exc

    async def read(self, key: str) -> bytes:
        _safe_parts(key)
        try:
            return await asyncio.to_thread(self._read_sync, key)
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code in ("NoSuchKey", "404", "NotFound"):
                raise AppError(404, "file_missing", "File content is no longer available.") from exc
            logger.error("Object storage read failed: %s", code or type(exc).__name__)
            raise AppError(502, "storage_error", "Could not read the file from object storage.") from exc
        except BotoCoreError as exc:
            logger.error("Object storage read failed: %s", type(exc).__name__)
            raise AppError(502, "storage_error", "Could not read the file from object storage.") from exc

    async def delete(self, key: str) -> None:
        _safe_parts(key)
        try:
            await asyncio.to_thread(self._delete_sync, key)
        except (BotoCoreError, ClientError) as exc:
            logger.warning("Object storage delete failed: %s", type(exc).__name__)


@lru_cache
def get_storage() -> StorageService:
    settings = get_settings()
    if settings.storage_backend == "s3":
        return S3Storage()
    return LocalStorage(settings.storage_local_dir)


def reset_storage_cache() -> None:
    get_storage.cache_clear()
