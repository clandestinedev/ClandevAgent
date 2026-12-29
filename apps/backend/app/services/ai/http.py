from __future__ import annotations

import json
import re
from collections.abc import AsyncIterator

import httpx

from app.core.errors import ProviderError

_SECRET_SHAPES = [
    re.compile(r"\bsk-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"\bsk-ant-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"\bAIza[0-9A-Za-z_\-]{16,}"),
    re.compile(r"(?i)bearer\s+[A-Za-z0-9._\-]+"),
]


def new_client(client_timeout: float = 30.0, read_timeout: float = 180.0) -> httpx.AsyncClient:
    """Create an HTTP client with bounded timeouts and no redirect-following (SSRF hardening)."""
    return httpx.AsyncClient(
        timeout=httpx.Timeout(connect=client_timeout, read=read_timeout, write=client_timeout, pool=client_timeout),
        follow_redirects=False,
        headers={"User-Agent": "ClandevAgent/1.0"},
    )


def redact(text: str, api_key: str | None = None) -> str:
    cleaned = text or ""
    if api_key:
        cleaned = cleaned.replace(api_key, "[REDACTED]")
    for pattern in _SECRET_SHAPES:
        cleaned = pattern.sub("[REDACTED]", cleaned)
    return cleaned


def provider_message_from_body(body: bytes, api_key: str | None = None) -> str:
    text = ""
    try:
        parsed = json.loads(body.decode("utf-8", errors="replace"))
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                text = str(err.get("message") or err.get("type") or "")
            elif isinstance(err, str):
                text = err
            if not text:
                text = str(parsed.get("message") or parsed.get("detail") or "")
        elif isinstance(parsed, list) and parsed:
            first = parsed[0]
            if isinstance(first, dict):
                text = str(first.get("msg") or first.get("message") or "")
    except Exception:
        text = body.decode("utf-8", errors="replace")
    text = redact(text.strip(), api_key)
    return text[:300]


def error_from_response(response: httpx.Response, api_key: str | None = None, provider: str = "AI") -> ProviderError:
    status = response.status_code
    if status == 401:
        return ProviderError("provider_auth_error", f"{provider} rejected the API key.", status_code=status)
    if status in (402, 403):
        return ProviderError("provider_forbidden", f"{provider} denied access or quota.", status_code=status)
    if status == 429:
        return ProviderError("provider_rate_limited", f"{provider} rate limit reached. Try again later.", status_code=status)
    if status in (408, 504):
        return ProviderError("provider_timeout", f"{provider} timed out.", status_code=status)
    if status >= 500:
        return ProviderError("provider_unavailable", f"{provider} is unavailable.", status_code=status)
    if status == 400:
        # Match only known feature names. Provider text can echo private input.
        detail = provider_message_from_body(response.content[:16384], api_key).lower()
        if "context" in detail and ("limit" in detail or "length" in detail):
            return ProviderError("provider_context_limit", "Provider context limit exceeded.", status_code=status)
        if any(token in detail for token in ("unsupported", "not supported", "does not support", "unknown parameter")):
            feature = next((label for token, label in (
                ("response_format", "structured"), ("tool", "tools"), ("image", "image"),
            ) if token in detail), "parameter")
            return ProviderError(f"provider_unsupported_{feature}", "The provider rejected the request feature.", status_code=status)
    if status == 404:
        return ProviderError("provider_error", f"{provider} endpoint or model was not found.", status_code=status)
    return ProviderError("provider_error", f"{provider} returned HTTP {status}.", status_code=status)


def map_transport_error(exc: Exception, provider: str = "AI") -> ProviderError:
    if isinstance(exc, httpx.TimeoutException):
        return ProviderError("provider_timeout", f"{provider} timed out.")
    return ProviderError("provider_unreachable", f"{provider} could not be reached.")


async def iter_sse_data(response: httpx.Response) -> AsyncIterator[str]:
    async for line in response.aiter_lines():
        if not line:
            continue
        if line.startswith(":"):
            continue
        if line.startswith("data:"):
            data = line[5:].strip()
            if data:
                yield data


def detect_image_mime(data: bytes, fallback: str = "image/png") -> str:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return fallback
