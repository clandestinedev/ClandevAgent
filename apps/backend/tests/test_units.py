from __future__ import annotations

import io
import logging
from types import SimpleNamespace
from urllib.parse import urlsplit

import docx
import pytest

from app.core import urls as url_module
from app.core.errors import AppError, ProviderError
from app.core.logging import SecretRedactionFilter
from app.core.security import decrypt_secret, encrypt_secret, hash_token
from app.services import code_service, email_otp
from app.services.ai.http import redact
from app.services.documents.extract import extract_text, validate_extension
from app.services.documents.template_engine import (
    build_template_structure,
    export_docx,
    export_pdf,
    writable_blocks,
)


@pytest.mark.parametrize(
    "value,expected_code",
    [
        ("http://93.184.216.34/v1", "invalid_base_url"),
        ("https://127.0.0.1/v1", "endpoint_private"),
        ("https://[::1]/v1", "endpoint_private"),
        ("https://169.254.169.254/latest", "endpoint_private"),
        ("https://10.0.0.5/v1", "endpoint_private"),
        ("https://192.168.1.10/v1", "endpoint_private"),
        ("https://172.16.0.4/v1", "endpoint_private"),
        ("https://localhost/v1", "endpoint_private"),
        ("https://user:pass@93.184.216.34/v1", "invalid_base_url"),
        ("https://93.184.216.34/v1?key=abc", "invalid_base_url"),
        ("https://93.184.216.34/v1#frag", "invalid_base_url"),
        ("https://93.184.216.34/v1/../admin", "invalid_base_url"),
        ("file:///etc/passwd", "invalid_base_url"),
        ("", "invalid_base_url"),
    ],
)
async def test_validate_ai_base_url_blocks_private_and_unsafe_targets(monkeypatch, value, expected_code):
    monkeypatch.setattr(url_module, "get_settings", lambda: SimpleNamespace(allow_private_ai_endpoints=False))
    with pytest.raises(AppError) as excinfo:
        await url_module.validate_ai_base_url(value)
    assert excinfo.value.code == expected_code


async def test_validate_ai_base_url_normalizes_and_allows_public(monkeypatch):
    monkeypatch.setattr(url_module, "get_settings", lambda: SimpleNamespace(allow_private_ai_endpoints=False))
    normalized = await url_module.validate_ai_base_url("  https://93.184.216.34/v1/  ")
    assert normalized == "https://93.184.216.34/v1"


async def test_validate_ai_base_url_local_dev_override(monkeypatch):
    monkeypatch.setattr(url_module, "get_settings", lambda: SimpleNamespace(allow_private_ai_endpoints=True))
    assert await url_module.validate_ai_base_url("http://127.0.0.1:8000/v1/") == "http://127.0.0.1:8000/v1"
    assert await url_module.validate_ai_base_url("http://localhost:11434/v1") == "http://localhost:11434/v1"


def test_email_otp_helpers():
    assert email_otp.normalize_email("  User@Gmail.COM ") == "user@gmail.com"
    for value in ("user@gmail.com", "a.b+tag@googlemail.com"):
        assert email_otp.is_valid_email(value)
    for value in ("", "user", "@gmail.com", "user@", "user@localhost", "user@@gmail.com", "user@gmail..com"):
        assert not email_otp.is_valid_email(value)
    assert email_otp.is_email_allowed("user@gmail.com", ["gmail.com", "googlemail.com"])
    assert not email_otp.is_email_allowed("user@clandev.id", ["gmail.com"])
    assert email_otp.is_email_allowed("user@clandev.id", [])

    generated = [email_otp.generate_login_code() for _ in range(20)]
    assert all(len(code) == 6 and code.isdigit() for code in generated)
    hashed = email_otp.hash_login_code("User@Gmail.com", "123456")
    assert hashed == email_otp.hash_login_code("user@gmail.com", "123456")
    assert len(hashed) == 64 and "123456" not in hashed
    assert email_otp.verify_login_code_hash("user@gmail.com", "123456", hashed)
    assert not email_otp.verify_login_code_hash("user@gmail.com", "654321", hashed)
    assert email_otp.verify_login_code_hash("user@gmail.com", "123456", hashed, "register") is False

    rendered = email_otp.build_login_email_html("123456", 10)
    assert "123456" in rendered and "10 menit" in rendered
    text = email_otp.build_login_email_text("123456", 10)
    assert "123456" in text and "10 menit" in text and "untuk masuk: 123456" in text
    register_text = email_otp.build_login_email_text("654321", 10, "register")
    assert "untuk mendaftar: 654321" in register_text

    from app.services.passwords import hash_password, validate_password, verify_password

    credentials = hash_password("Secret123!")
    assert credentials.startswith("scrypt$") and "Secret123!" not in credentials
    assert verify_password("Secret123!", credentials)
    assert not verify_password("Wrong123!", credentials)
    assert not verify_password("Secret123!", None)
    for weak in ("short", "allletters", "12345678"):
        with pytest.raises(AppError) as exc_info:
            validate_password(weak)
        assert exc_info.value.code == "weak_password"


async def test_readiness_reports_database_outage():
    from unittest.mock import AsyncMock

    from app.api.router import health

    db = AsyncMock()
    db.execute.side_effect = ConnectionRefusedError("private host details")
    with pytest.raises(AppError) as error:
        await health(db)
    assert error.value.status_code == 503
    assert error.value.code == "api_unavailable"
    assert "private" not in error.value.message


def test_encryption_key_from_documented_environment(monkeypatch):
    from app.core.config import Settings
    from app.core.security import generate_encryption_key

    key = generate_encryption_key()
    monkeypatch.setenv("APP_ENCRYPTION_KEY", key)
    assert Settings(_env_file=None).resolved_encryption_key == key
    monkeypatch.setenv("APP_ENCRYPTION_KEY", "invalid")
    with pytest.raises(RuntimeError, match="APP_ENCRYPTION_KEY"):
        Settings(_env_file=None, app_env="production").validate_runtime_safety()


def test_production_safety_requires_resend_and_default_ai_credentials():
    from app.core.config import Settings

    base = dict(
        _env_file=None,
        app_env="production",
        jwt_secret="a" * 48,
        encryption_key="MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=",
        allow_private_ai_endpoints=False,
        default_ai_enabled=True,
        default_ai_api_key="free-key",
        default_ai_base_url="https://api.tokenrouter.com/v1",
        default_ai_model_id="deepseek/deepseek-v4.1-flash-1214-free",
    )
    with pytest.raises(RuntimeError, match="RESEND_API_KEY"):
        Settings(**base, resend_api_key="", email_from="noreply@clandev.id").validate_runtime_safety()
    with pytest.raises(RuntimeError, match="DEFAULT_AI_API_KEY"):
        Settings(
            **{**base, "default_ai_api_key": ""},
            resend_api_key="re_test_key_0123456789abcdef",
            email_from="noreply@clandev.id",
        ).validate_runtime_safety()
    Settings(
        **base,
        resend_api_key="re_test_key_0123456789abcdef",
        email_from="noreply@clandev.id",
    ).validate_runtime_safety()


def test_secret_encryption_roundtrip_and_redaction():
    secret = "sk-test-super-secret-key-1234567890"
    token1 = encrypt_secret(secret)
    token2 = encrypt_secret(secret)
    assert token1 != token2 != secret and secret not in token1
    assert decrypt_secret(token1) == secret
    assert decrypt_secret(token2) == secret
    assert hash_token(secret) != secret and len(hash_token(secret)) == 64
    with pytest.raises(AppError) as e:
        decrypt_secret("not-a-valid-token")
    assert e.value.code == "secret_decryption_failed"

    raw = "Authorization: Bearer abc.def.ghi key=sk-1234567890abcdef api_key=supersecret"
    cleaned = redact(raw, "supersecret")
    assert "abc.def.ghi" not in cleaned and "sk-1234567890abcdef" not in cleaned and "supersecret" not in cleaned

    record = logging.LogRecord("x", logging.INFO, __file__, 1, "header Bearer topsecretvalue123", (), None)
    SecretRedactionFilter().filter(record)
    assert "topsecretvalue123" not in record.getMessage()
    assert "[REDACTED]" in record.getMessage()

    resend_key = "re_" + "a" * 32
    record2 = logging.LogRecord("x", logging.INFO, __file__, 1, f"failed send with {resend_key}", (), None)
    SecretRedactionFilter().filter(record2)
    assert resend_key not in record2.getMessage()


def test_template_structure_writable_blocks_and_docx_fill_highlight():
    document = docx.Document()
    document.add_heading("Judul", level=1)
    document.add_paragraph("Nama: {{nama}}")
    document.add_paragraph("Alamat: ____")
    document.add_paragraph("Teks statis")
    table = document.add_table(rows=1, cols=2)
    table.cell(0, 0).text = "Item"
    table.cell(0, 1).text = "Nilai"
    buf = io.BytesIO()
    document.save(buf)
    data = buf.getvalue()
    structure, extracted = build_template_structure("t.docx", data)
    assert structure["format"] == "docx"
    blocks = structure["blocks"]
    assert blocks[0]["id"] == "p0" and blocks[0]["kind"] == "heading"
    assert blocks[1]["id"] == "p1" and blocks[1]["placeholder"] is True
    writable = writable_blocks(structure)
    assert [b["id"] for b in writable] == ["p1", "p2", "p3", "t0:r0:c0", "t0:r0:c1"]
    assert "Nama: {{nama}}" in extracted

    sections = [
        {"id": "s0", "block_ids": ["p1"], "label": "Nama", "content": "Nama: Budi", "needs_input": False},
        {"id": "s1", "block_ids": ["p2"], "label": "Alamat", "content": "", "needs_input": True},
        {"id": "s2", "block_ids": ["p3"], "label": "Statis", "content": "", "needs_input": False},
    ]
    out = export_docx(template_name="Template", template_bytes=data, sections=sections, locale="id")
    result = docx.Document(io.BytesIO(out))
    texts = [p.text for p in result.paragraphs]
    assert texts == ["Judul", "Nama: Budi", "[Perlu input: Alamat]", "Teks statis"]
    placeholder_run = result.paragraphs[2].runs[0]
    from docx.enum.text import WD_COLOR_INDEX

    assert placeholder_run.font.highlight_color == WD_COLOR_INDEX.YELLOW
    # Table stays intact because no section targeted it.
    assert result.tables[0].cell(0, 0).text == "Item"

    # Fallback rebuild without template.
    rebuilt = export_docx(template_name="Baru", template_bytes=None, sections=sections, locale="en")
    rebuilt_doc = docx.Document(io.BytesIO(rebuilt))
    rebuilt_text = "\n".join(p.text for p in rebuilt_doc.paragraphs)
    assert "Baru" in rebuilt_text and "Nama: Budi" in rebuilt_text and "[Needs input: Alamat]" in rebuilt_text

    pdf = export_pdf(template_name="Template", sections=sections, locale="id")
    assert pdf.startswith(b"%PDF") and len(pdf) > 1000


def test_extract_text_formats_and_validation():
    assert "Halo" in extract_text(b"Halo dunia", "txt")
    csv_text = extract_text(b"Nama,Skor\nBudi,95\n", "csv")
    assert "Budi\t95" in csv_text
    with pytest.raises(AppError) as e:
        validate_extension("script.exe", {"pdf", "docx"})
    assert e.value.code == "unsupported_file_type"
    with pytest.raises(AppError) as e:
        extract_text(b"not a real pdf", "pdf")
    assert e.value.code == "invalid_file"


def test_code_preview_composition_and_zip():
    files = [
        ("index.html", '<html><head><link rel="stylesheet" href="styles.css"></head><body><script src="app.js"></script></body></html>'),
        ("styles.css", "body { color: #8b5cf6; }"),
        ("app.js", "console.log('</script>');"),
    ]
    html = code_service.compose_live_preview(files)
    assert html is not None
    assert "<style" in html and "color: #8b5cf6" in html
    assert "<script" in html and "<\\/script>" in html
    assert "src=\"app.js\"" not in html
    assert code_service.compose_live_preview([("README.md", "x")]) is None
    archive = code_service.build_zip(files)
    import zipfile

    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        assert set(zf.namelist()) == {"index.html", "styles.css", "app.js"}
        assert zf.read("styles.css").decode() == files[1][1]


async def test_sandbox_runner_disabled_rejects():
    with pytest.raises(AppError) as e:
        await code_service.run_project_in_sandbox("main.py", [("main.py", "print(1)")])
    assert e.value.code == "code_runtime_disabled"


def test_provider_error_is_short_and_safe():
    error = ProviderError("provider_error", "x" * 1000)
    assert len(error.message) <= 500
