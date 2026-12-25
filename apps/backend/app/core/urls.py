from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlsplit, urlunsplit

from app.core.config import get_settings
from app.core.errors import AppError


def _is_forbidden_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return not ip.is_global or ip.is_multicast or ip.is_reserved or ip.is_loopback or ip.is_link_local or ip.is_private


async def validate_ai_base_url(value: str) -> str:
    """Validate a user-supplied AI endpoint and block SSRF targets.

    Rules: HTTPS only (HTTP allowed only when ALLOW_PRIVATE_AI_ENDPOINTS=true for local dev),
    no embedded credentials, no query/fragment, host must resolve to public IPs.
    Returns a normalized base URL without trailing slash.
    """
    settings = get_settings()
    allow_private = settings.allow_private_ai_endpoints
    raw = (value or "").strip()
    if not raw or len(raw) > 500:
        raise AppError(400, "invalid_base_url", "Base URL is required (max 500 characters).")
    try:
        parts = urlsplit(raw)
    except ValueError as exc:
        raise AppError(400, "invalid_base_url", "Base URL is not a valid URL.") from exc
    allowed_schemes = {"https", "http"} if allow_private else {"https"}
    if parts.scheme.lower() not in allowed_schemes:
        raise AppError(400, "invalid_base_url", "Base URL must use https://.")
    if parts.username is not None or parts.password is not None:
        raise AppError(400, "invalid_base_url", "Base URL must not contain credentials.")
    if parts.query or parts.fragment:
        raise AppError(400, "invalid_base_url", "Base URL must not contain a query string or fragment.")
    if not parts.hostname:
        raise AppError(400, "invalid_base_url", "Base URL must include a hostname.")
    host = parts.hostname.rstrip(".").lower()
    try:
        port = parts.port
    except ValueError as exc:
        raise AppError(400, "invalid_base_url", "Base URL has an invalid port.") from exc

    # Normalize path: no empty segments, no traversal.
    path = parts.path or ""
    segments = [seg for seg in path.split("/") if seg not in ("", ".")]
    if any(seg == ".." for seg in segments):
        raise AppError(400, "invalid_base_url", "Base URL path must not contain '..'.")
    normalized_path = "/" + "/".join(segments) if segments else ""
    netloc = host if parts.port is None else f"{host}:{port}"
    if ":" in host and not host.startswith("["):
        netloc = f"[{host}]" + (f":{parts.port}" if parts.port is not None else "")
    normalized = urlunsplit((parts.scheme.lower(), netloc, normalized_path, "", "")).rstrip("/")
    if normalized.endswith(":/"):
        normalized = normalized[:-1]

    if allow_private:
        return normalized

    if host in {"localhost", "localhost.localdomain"} or host.endswith(".localhost") or host.endswith(".local"):
        raise AppError(400, "endpoint_private", "Base URL points to a private or local network address.")

    # Literal IP check first (no DNS lookup needed).
    try:
        literal_ip = ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        literal_ip = None
    if literal_ip is not None:
        if _is_forbidden_ip(literal_ip):
            raise AppError(400, "endpoint_private", "Base URL points to a private or local network address.")
        return normalized

    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port or 443, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as exc:
        raise AppError(400, "invalid_base_url", "Base URL host could not be resolved.") from exc
    if not infos:
        raise AppError(400, "invalid_base_url", "Base URL host could not be resolved.")
    for info in infos:
        addr = info[4][0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            raise AppError(400, "invalid_base_url", "Base URL resolved to an invalid address.")
        if _is_forbidden_ip(ip):
            raise AppError(400, "endpoint_private", "Base URL points to a private or local network address.")
    return normalized
