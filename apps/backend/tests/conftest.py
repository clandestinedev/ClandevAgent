from __future__ import annotations

import base64
import os
import shutil
import socket
import subprocess
import sys
import time
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx
import pytest
import pytest_asyncio

BACKEND_DIR = Path(__file__).resolve().parents[1]
TEST_DB_URL = "postgresql+asyncpg://clandev:clandev_dev_pw@127.0.0.1:55432/clandevagent_test"
TEST_STORAGE_DIR = "/tmp/opencode/clandevagent-test-storage"

from tests.fake_provider import FakeProvider  # noqa: E402

_FAKE_PROVIDER = FakeProvider()

os.environ.update(
    {
        "APP_ENV": "test",
        "DATABASE_URL": TEST_DB_URL,
        "JWT_SECRET": "test-jwt-secret-0123456789abcdef0123456789abcdef",
        "APP_ENCRYPTION_KEY": base64.urlsafe_b64encode(b"0123456789abcdef0123456789abcdef").decode(),
        "RESEND_API_KEY": "re_test_key_0123456789abcdef",
        "RESEND_API_URL": f"http://127.0.0.1:{_FAKE_PROVIDER.port}/resend/emails",
        "EMAIL_FROM": "noreply@clandev.id",
        "EMAIL_FROM_NAME": "ClandevAgent",
        "EMAIL_ALLOWED_DOMAINS": "gmail.com,googlemail.com",
        "EMAIL_CODE_TTL_MINUTES": "10",
        "EMAIL_CODE_RESEND_SECONDS": "60",
        "EMAIL_CODE_MAX_ATTEMPTS": "5",
        "DEFAULT_AI_ENABLED": "true",
        "DEFAULT_AI_NAME": "Clandev Free",
        "DEFAULT_AI_PROVIDER": "openai_compatible",
        "DEFAULT_AI_BASE_URL": _FAKE_PROVIDER.openai_base,
        "DEFAULT_AI_API_KEY": "test-key",
        "DEFAULT_AI_MODEL_ID": "deepseek/deepseek-v4.1-flash-1214-free",
        "DEFAULT_AI_CAPABILITIES": "streaming,code,agent_tools",
        "ALLOW_PRIVATE_AI_ENDPOINTS": "true",
        "TAVILY_API_KEY": "tvly-test-key",
        "STORAGE_BACKEND": "local",
        "STORAGE_LOCAL_DIR": TEST_STORAGE_DIR,
        "CODE_RUNNER_ENABLED": "false",
        "MAX_UPLOAD_BYTES": str(20 * 1024 * 1024),
    }
)

TABLES = (
    "code_agent_events, code_agent_runs, code_changes, code_changesets, project_files, code_projects, drop_doc_jobs, "
    "document_templates, memories, messages, chats, stored_files, ai_configs, auth_sessions, email_login_codes, users"
)


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _truncate_db() -> None:
    env = {**os.environ, "PGPASSWORD": "clandev_dev_pw"}
    subprocess.run(
        [
            "psql",
            "-h",
            "127.0.0.1",
            "-p",
            "55432",
            "-U",
            "clandev",
            "-d",
            "clandevagent_test",
            "-v",
            "ON_ERROR_STOP=1",
            "-c",
            f"TRUNCATE {TABLES} RESTART IDENTITY CASCADE;",
        ],
        env=env,
        check=True,
        capture_output=True,
    )


@pytest.fixture(scope="session")
def fake_provider():
    yield _FAKE_PROVIDER
    _FAKE_PROVIDER.close()


@pytest.fixture(scope="session")
def server(fake_provider):
    port = _free_port()
    env = os.environ.copy()
    env["PYTHONPATH"] = str(BACKEND_DIR)
    env["TAVILY_API_URL"] = f"http://127.0.0.1:{fake_provider.port}/tavily/search"
    proc = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "warning",
        ],
        cwd=str(BACKEND_DIR),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    base = f"http://127.0.0.1:{port}"
    deadline = time.time() + 25
    while time.time() < deadline:
        if proc.poll() is not None:
            output = proc.stdout.read().decode(errors="replace") if proc.stdout else ""
            raise RuntimeError(f"Backend server exited early:\n{output}")
        try:
            with urllib.request.urlopen(f"{base}/health", timeout=1) as response:
                if response.status == 200:
                    break
        except Exception:
            time.sleep(0.2)
    else:
        proc.terminate()
        raise RuntimeError("Backend server did not start in time")
    yield base
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()


@pytest.fixture(autouse=True)
def clean_state():
    _truncate_db()
    shutil.rmtree(TEST_STORAGE_DIR, ignore_errors=True)
    yield


@pytest_asyncio.fixture
async def client(server):
    async with httpx.AsyncClient(base_url=f"{server}/api/v1", timeout=60) as async_client:
        yield async_client


def _query_test_db(sql: str) -> str:
    env = {**os.environ, "PGPASSWORD": "clandev_dev_pw"}
    result = subprocess.run(
        [
            "psql",
            "-h",
            "127.0.0.1",
            "-p",
            "55432",
            "-U",
            "clandev",
            "-d",
            "clandevagent_test",
            "-v",
            "ON_ERROR_STOP=1",
            "-Atc",
            sql,
        ],
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout


def _sql(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


async def login_user(client: httpx.AsyncClient, email: str = "user@clandev.id", name: str = "Test User") -> dict:
    """Create a user + session directly in the test DB and mint real API tokens.

    Production signs in with an email verification code; tests seed credentials at the database
    layer so every HTTP request still goes through the real bearer auth dependency.
    """
    from app.core.security import create_access_token, hash_token, new_refresh_token

    user_id = uuid.uuid4()
    session_id = uuid.uuid4()
    raw_refresh = new_refresh_token()
    now = datetime.now(timezone.utc)
    expires = now + timedelta(days=30)
    email_norm = email.strip().lower()
    _query_test_db(
        "INSERT INTO users (id, email, name, locale, memory_enabled, created_at, updated_at) VALUES "
        f"({_sql(str(user_id))}, {_sql(email_norm)}, {_sql(name)}, 'id', true, "
        f"{_sql(now.isoformat())}, {_sql(now.isoformat())});"
        "INSERT INTO auth_sessions (id, user_id, refresh_token_hash, expires_at, created_at) VALUES "
        f"({_sql(str(session_id))}, {_sql(str(user_id))}, {_sql(hash_token(raw_refresh))}, "
        f"{_sql(expires.isoformat())}, {_sql(now.isoformat())});"
    )
    access = create_access_token(user_id, session_id)
    headers = {"Authorization": f"Bearer {access}"}
    me = await client.get("/auth/me", headers=headers)
    assert me.status_code == 200, me.text
    return {
        "Authorization": f"Bearer {access}",
        "user": me.json(),
        "refresh_token": raw_refresh,
        "access_token": access,
    }


async def create_openai_config(
    client: httpx.AsyncClient,
    fake_provider: FakeProvider,
    headers: dict,
    *,
    name: str = "Mock OpenAI",
    model: str = "mock-gpt",
    api_key: str = "test-key",
    capabilities: list[str] | None = None,
) -> dict:
    response = await client.post(
        "/ai-configs",
        headers={"Authorization": headers["Authorization"]},
        json={
            "name": name,
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "api_key": api_key,
            "model_id": model,
            "capabilities": capabilities or ["streaming", "vision", "web_search", "image_generation", "code", "agent_tools"],
        },
    )
    assert response.status_code == 201, response.text
    return response.json()


def parse_sse(text: str) -> list[tuple[str, dict]]:
    import json

    events: list[tuple[str, dict]] = []
    for block in text.replace("\r\n", "\n").split("\n\n"):
        if not block.strip():
            continue
        event = "message"
        data_lines: list[str] = []
        for line in block.split("\n"):
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                data_lines.append(line[5:].strip())
        if data_lines:
            events.append((event, json.loads("\n".join(data_lines))))
    return events
