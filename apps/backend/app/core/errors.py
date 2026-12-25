from __future__ import annotations

from typing import Any


class AppError(Exception):
    """Application error with a stable machine-readable code and safe message."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        detail: Any | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.detail = detail
        self.headers = headers


class ProviderError(Exception):
    """Sanitized provider failure. Never contains secrets or raw request headers."""

    def __init__(self, code: str, message: str, *, status_code: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message[:500]
        self.status_code = status_code


def bad_request(code: str, message: str) -> AppError:
    return AppError(400, code, message)


def not_found(code: str = "not_found", message: str = "Resource not found.") -> AppError:
    return AppError(404, code, message)


def conflict(code: str, message: str) -> AppError:
    return AppError(409, code, message)


def unauthorized(code: str = "unauthorized", message: str = "Authentication required.") -> AppError:
    return AppError(401, code, message)
