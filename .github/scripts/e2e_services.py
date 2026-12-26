"""CI-only E2E backend: fake AI provider + captured Resend emails."""
from __future__ import annotations

import json
import os
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / 'apps' / 'backend'
sys.path.insert(0, str(BACKEND))

from tests.fake_provider import FakeProvider  # noqa: E402

EMAIL_FILE = Path(os.environ.get('E2E_EMAIL_FILE', '/tmp/last_email.json'))
EMAIL_FILE.write_text('{}')


class CaptureHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002
        return

    def do_POST(self):  # noqa: N802
        if self.path != '/resend/emails':
            self.send_response(404)
            self.end_headers()
            return
        length = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(length)
        try:
            body = json.loads(raw.decode('utf-8'))
        except Exception:
            body = {'raw': raw.decode('utf-8', errors='replace')}
        EMAIL_FILE.write_text(json.dumps({'body': body}, ensure_ascii=False))
        payload = json.dumps({'id': 'email_e2e'}).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


capture = ThreadingHTTPServer(('127.0.0.1', 8020), CaptureHandler)
threading.Thread(target=capture.serve_forever, daemon=True).start()

fake = FakeProvider()
print(f'fake_ai_base={fake.openai_base}', flush=True)

database_url = os.environ.get(
    'E2E_DATABASE_URL',
    'postgresql+asyncpg://clandev:clandev_dev_pw@127.0.0.1:5432/clandevagent_e2e',
)
env = os.environ.copy()
env.update(
    {
        'PYTHONPATH': str(BACKEND),
        'APP_ENV': 'test',
        'DATABASE_URL': database_url,
        'JWT_SECRET': 'e2e-jwt-secret-0123456789abcdef0123456789abcdef',
        'APP_ENCRYPTION_KEY': 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        'RESEND_API_KEY': 're_test_key_0123456789abcdef',
        'RESEND_API_URL': 'http://127.0.0.1:8020/resend/emails',
        'EMAIL_FROM': 'noreply@clandev.id',
        'EMAIL_FROM_NAME': 'ClandevAgent',
        'EMAIL_ALLOWED_DOMAINS': '',
        'EMAIL_CODE_TTL_MINUTES': '10',
        'EMAIL_CODE_RESEND_SECONDS': '60',
        'EMAIL_CODE_MAX_ATTEMPTS': '5',
        'DEFAULT_AI_ENABLED': 'true',
        'DEFAULT_AI_NAME': 'Clandev Free',
        'DEFAULT_AI_PROVIDER': 'openai_compatible',
        'DEFAULT_AI_BASE_URL': fake.openai_base,
        'DEFAULT_AI_API_KEY': 'test-key',
        'DEFAULT_AI_MODEL_ID': 'deepseek/deepseek-v4.1-flash-1214-free',
        'DEFAULT_AI_CAPABILITIES': 'streaming,code,agent_tools',
        'ALLOW_PRIVATE_AI_ENDPOINTS': 'true',
        'STORAGE_BACKEND': 'local',
        'STORAGE_LOCAL_DIR': '/tmp/e2e-storage',
        'CODE_RUNNER_ENABLED': 'false',
    }
)

proc = subprocess.Popen(
    [sys.executable, '-m', 'uvicorn', 'app.main:app', '--host', '0.0.0.0', '--port', '8010'],
    cwd=str(BACKEND),
    env=env,
)


def stop(*_args):
    proc.terminate()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
    capture.shutdown()
    fake.close()
    raise SystemExit(0)


signal.signal(signal.SIGTERM, stop)
signal.signal(signal.SIGINT, stop)

try:
    while proc.poll() is None:
        time.sleep(1)
finally:
    if proc.poll() is None:
        proc.terminate()
    capture.shutdown()
    fake.close()
