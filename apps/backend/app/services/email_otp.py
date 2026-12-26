"""Email OTP helpers and Resend delivery for login and registration."""
from __future__ import annotations

import hashlib
import hmac
import html
import logging
import re
import secrets

import httpx

from app.core.config import get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

_EMAIL_RE = re.compile(
    r"^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?"
    r"(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$"
)


def normalize_email(value: str) -> str:
    return (value or "").strip().lower()


def is_valid_email(email: str) -> bool:
    if not email or len(email) > 320:
        return False
    if email.count("@") != 1:
        return False
    local, domain = email.split("@", 1)
    if not local or len(local) > 64 or domain.startswith(".") or domain.endswith(".") or ".." in domain:
        return False
    return bool(_EMAIL_RE.fullmatch(email))


def email_domain(email: str) -> str:
    return email.rsplit("@", 1)[-1] if "@" in email else ""


def is_email_allowed(email: str, allowed_domains: list[str]) -> bool:
    if not allowed_domains:
        return True
    return email_domain(email) in {domain.strip().lower() for domain in allowed_domains if domain.strip()}


def generate_login_code() -> str:
    return f"{secrets.randbelow(1_000_000):06d}"


def hash_login_code(email: str, code: str, purpose: str = "login") -> str:
    settings = get_settings()
    prefix = "login_code" if purpose == "login" else f"{purpose}_code"
    digest = hmac.new(
        settings.jwt_secret.encode("utf-8"),
        f"{prefix}:{normalize_email(email)}:{code.strip()}".encode("utf-8"),
        hashlib.sha256,
    )
    return digest.hexdigest()


def verify_login_code_hash(email: str, code: str, expected_hash: str, purpose: str = "login") -> bool:
    return hmac.compare_digest(hash_login_code(email, code, purpose), expected_hash)


def _sender() -> str:
    settings = get_settings()
    name = settings.email_from_name.strip()
    address = settings.email_from.strip()
    return f"{name} <{address}>" if name else address


def _purpose_copy(purpose: str) -> tuple[str, str, str, str]:
    if purpose == "register":
        return (
            "Verifikasi email ClandevAgent",
            "Verifikasi email kamu",
            "Gunakan kode 6 digit ini untuk mendaftar ke ClandevAgent:",
            "mendaftar",
        )
    return (
        "Kode masuk ClandevAgent",
        "Kode masuk kamu",
        "Gunakan kode 6 digit ini untuk masuk ke ClandevAgent:",
        "masuk",
    )


def build_login_email_html(code: str, ttl_minutes: int, purpose: str = "login") -> str:
    safe_code = html.escape(code)
    subject, heading, intro, _ = _purpose_copy(purpose)
    return f"""<!doctype html>
<html lang="id">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>{html.escape(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#0B0B0F;font-family:Arial,Helvetica,sans-serif;color:#F5F3FF;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0B0B0F;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;background-color:#16161E;border:1px solid #30303D;border-radius:18px;padding:32px;">
            <tr>
              <td style="font-family:monospace;font-size:12px;letter-spacing:2px;color:#B49AFF;padding-bottom:18px;">CLANDEVAGENT</td>
            </tr>
            <tr>
              <td style="font-size:24px;font-weight:700;line-height:30px;color:#F5F3FF;padding-bottom:10px;">{html.escape(heading)}</td>
            </tr>
            <tr>
              <td style="font-size:14px;line-height:22px;color:#A5A1B5;padding-bottom:22px;">{html.escape(intro)}</td>
            </tr>
            <tr>
              <td align="center" style="font-family:'Courier New',Courier,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:#F5F3FF;background-color:#0B0B0F;border:1px solid #8B5CF6;border-radius:12px;padding:18px 8px;">{safe_code}</td>
            </tr>
            <tr>
              <td style="font-size:13px;line-height:20px;color:#A5A1B5;padding-top:22px;">Kode berlaku {ttl_minutes} menit. Jangan bagikan kode ini kepada siapa pun.</td>
            </tr>
            <tr>
              <td style="font-size:12px;line-height:18px;color:#A5A1B5;padding-top:14px;">Jika kamu tidak meminta kode ini, abaikan email ini.</td>
            </tr>
          </table>
          <div style="font-family:monospace;font-size:10px;letter-spacing:1px;color:#A5A1B5;padding-top:16px;">CLANDEV.ID</div>
        </td>
      </tr>
    </table>
  </body>
</html>"""


def build_login_email_text(code: str, ttl_minutes: int, purpose: str = "login") -> str:
    _, heading, _, verb = _purpose_copy(purpose)
    return (
        f"ClandevAgent — {heading}\n\n"
        f"Gunakan kode 6 digit ini untuk {verb}: {code}\n\n"
        f"Kode berlaku {ttl_minutes} menit. Jangan bagikan kode ini kepada siapa pun.\n"
        "Jika kamu tidak meminta kode ini, abaikan email ini.\n"
    )


async def send_login_code(email: str, code: str, purpose: str = "login") -> None:
    settings = get_settings()
    if not settings.resend_configured:
        raise AppError(503, "email_not_configured", "Login email belum dikonfigurasi di server.")
    subject, _, _, _ = _purpose_copy(purpose)
    payload = {
        "from": _sender(),
        "to": [email],
        "subject": subject,
        "html": build_login_email_html(code, settings.email_code_ttl_minutes, purpose),
        "text": build_login_email_text(code, settings.email_code_ttl_minutes, purpose),
    }
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            response = await client.post(
                settings.resend_api_url,
                headers={
                    "Authorization": f"Bearer {settings.resend_api_key.strip()}",
                    "Content-Type": "application/json",
                    "User-Agent": "ClandevAgent/1.0",
                },
                json=payload,
            )
    except httpx.HTTPError as exc:
        logger.warning("Resend request failed: %s", type(exc).__name__)
        raise AppError(502, "email_delivery_failed", "Kode login tidak dapat dikirim. Coba lagi.") from exc
    if not (200 <= response.status_code < 300):
        logger.warning("Resend rejected login email (status=%s)", response.status_code)
        raise AppError(502, "email_delivery_failed", "Kode login tidak dapat dikirim. Coba lagi.")
