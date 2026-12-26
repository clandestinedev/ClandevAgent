"""A real local HTTP server that mimics OpenAI-compatible, Anthropic, and Gemini endpoints.

Used by integration tests so provider adapters are exercised over real HTTP/SSE.
"""
from __future__ import annotations

import base64
import json
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TINY_PNG_B64 = (
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+Xw0Y2QAAAABJRU5ErkJggg=="
)
LAST_REQUEST: dict = {}
REQUESTS: list[dict] = []
LAST_EMAIL: dict = {}
EMAIL_REQUESTS: list[dict] = []


def _dropdoc_response(messages: list[dict]) -> str:
    user_text = ""
    for msg in reversed(messages):
        content = msg.get("content")
        if isinstance(content, str):
            user_text = content
            break
        if isinstance(content, list):
            user_text = "".join(part.get("text", "") for part in content if isinstance(part, dict))
            break
    match = re.search(r"TEMPLATE BLOCKS.*?:\n(\[.*?\])\n\nSOURCE DOCUMENT:", user_text, re.S)
    blocks = json.loads(match.group(1)) if match else []
    sections = []
    for block in blocks:
        if not block.get("writable"):
            continue
        text = block.get("text", "")
        if "Nama" in text:
            sections.append(
                {
                    "block_ids": [block["id"]],
                    "label": "Nama lengkap",
                    "content": "Nama: Budi Santoso",
                    "needs_input": False,
                    "note": "",
                    "source_excerpt": "Budi Santoso",
                }
            )
        elif "Alamat" in text or "alamat" in text:
            sections.append(
                {
                    "block_ids": [block["id"]],
                    "label": "Alamat",
                    "content": "",
                    "needs_input": True,
                    "note": "Alamat tidak tercantum di dokumen sumber.",
                    "source_excerpt": "",
                }
            )
        elif "Proposal ini" in text:
            sections.append(
                {
                    "block_ids": [block["id"]],
                    "label": "Catatan proposal",
                    "content": "",
                    "needs_input": False,
                    "note": "",
                    "source_excerpt": "",
                }
            )
        else:
            sections.append(
                {
                    "block_ids": [block["id"]],
                    "label": block.get("style") or "Isi",
                    "content": "Ringkasan proyek: pembangunan website company profile untuk Clandev.",
                    "needs_input": False,
                    "note": "",
                    "source_excerpt": "website company profile",
                }
            )
    return json.dumps({"sections": sections, "warnings": ["Sumber berisi catatan tambahan yang tidak dipetakan."]}, ensure_ascii=False)


def _code_response(messages: list[dict]) -> str:
    user_text = ""
    for msg in reversed(messages):
        content = msg.get("content")
        if isinstance(content, str):
            user_text = content
            break
    match = re.search(r"PROJECT FILES:\n(\[.*?\])\n\nUSER REQUEST:", user_text, re.S)
    files = json.loads(match.group(1)) if match else []
    by_path = {f["path"]: f["content"] for f in files}
    if "no-op" in user_text.lower():
        return json.dumps({"explanation": "Tidak ada perubahan file yang diperlukan.", "changes": []})
    changes = []
    if "index.html" in by_path:
        changes.append(
            {
                "path": "index.html",
                "action": "update",
                "content": by_path["index.html"].replace("</body>", "  <!-- ai footer -->\n  </body>"),
            }
        )
    changes.append({"path": "notes.txt", "action": "create", "content": "Catatan dari AI assistant.\n"})
    if "README.md" in by_path:
        changes.append({"path": "README.md", "action": "delete"})
    return json.dumps({"explanation": "Menambahkan catatan dan memperbarui halaman.", "changes": changes}, ensure_ascii=False)


def _agent_payload(messages: list[dict], marker: str) -> dict:
    text = ""
    for msg in reversed(messages):
        content = msg.get("content")
        if isinstance(content, str) and marker in content:
            text = content
            break
    idx = text.find(marker)
    if idx == -1:
        return {}
    rest = text[idx + len(marker) :]
    start = rest.find("{")
    if start == -1:
        return {}
    try:
        obj, _ = json.JSONDecoder().raw_decode(rest[start:])
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _agent_plan_response(messages: list[dict]) -> str:
    payload = _agent_payload(messages, "AGENT_PLAN_REQUEST")
    files = {str(f.get("path")): str(f.get("content") or "") for f in (payload.get("files") or []) if isinstance(f, dict)}
    request = str(payload.get("user_request") or "")
    low = request.lower()
    locale = payload.get("locale") or "id"
    if "invalid_plan" in low:
        return "Maaf, saya tidak bisa mengikuti format JSON tool saat ini."
    if "slow_agent" in low:
        time.sleep(5)
    operations: list[dict] = []
    if "no-op" in low or "tidak perlu" in low:
        operations = []
    elif "fail_test_forever" in low or "gagal total" in low:
        target = "app.js" if "app.js" in files else ("main.js" if "main.js" in files else "app.js")
        operations = [
            {
                "path": target,
                "action": "update" if target in files else "create",
                "instruction": "Tambahkan kode yang gagal diuji untuk menguji batas iterasi.",
            }
        ]
    elif "broken_once" in low or "perbaiki error" in low:
        target = "app.js" if "app.js" in files else ("main.js" if "main.js" in files else "app.js")
        operations = [
            {
                "path": target,
                "action": "update" if target in files else "create",
                "instruction": "Perbaiki error sintaks pada file ini.",
            }
        ]
    elif ("hapus" in low or "delete" in low or "remove" in low) and "README.md" in files:
        if "index.html" in files:
            operations.append({"path": "index.html", "action": "update", "instruction": "Tambahkan catatan perubahan pada halaman."})
        operations.append({"path": "README.md", "action": "delete", "instruction": ""})
    else:
        if "index.html" in files:
            operations.append({"path": "index.html", "action": "update", "instruction": "Tambahkan footer dan catatan proyek pada halaman."})
        elif "main.py" in files:
            operations.append({"path": "main.py", "action": "update", "instruction": "Tambahkan ringkasan perubahan pada file."})
        if "notes.txt" not in files:
            operations.append({"path": "notes.txt", "action": "create", "instruction": "Buat catatan proyek yang menjelaskan perubahan."})
    if not operations:
        summary = "Tidak ada perubahan file yang diperlukan." if locale == "id" else "No file changes are needed."
    else:
        summary = f"Menyiapkan {len(operations)} perubahan file." if locale == "id" else f"Preparing {len(operations)} file changes."
    return json.dumps({"summary": summary, "operations": operations})


def _agent_file_from_messages(messages: list[dict]) -> str:
    payload = _agent_payload(messages, "AGENT_FILE_REQUEST")
    path = str(payload.get("path") or "file.txt")
    existing = str(payload.get("existing_content") or "")
    request = str(payload.get("user_request") or "").lower()
    repair = bool(payload.get("repair"))
    ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    if "fail_test_forever" in request or "gagal total" in request:
        if ext in ("js", "mjs", "cjs"):
            if repair:
                base = existing if "const broken = ;" in existing else "const broken = ;\n"
                return base.rstrip("\n") + "\n// repair attempt\n"
            return "const broken = ;\n"
    if ("broken_once" in request or "perbaiki error" in request) and ext in ("js", "mjs", "cjs"):
        if not repair:
            return (existing.rstrip() + "\nconst broken = ;\n") if existing else "const broken = ;\n"
        base = existing.replace("const broken = ;", "").rstrip()
        return (base + "\n// fixed by ClandevAgent agent\n") if base else '// fixed by ClandevAgent agent\nconsole.log("fixed");\n'
    if path == "index.html" or ext in ("html", "htm"):
        base = existing or (
            '<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n'
            "    <title>App</title>\n  </head>\n  <body>\n    <main><h1>Hello</h1></main>\n  </body>\n</html>\n"
        )
        footer = '    <footer data-agent="clandev">Built with ClandevAgent · footer</footer>\n'
        if 'data-agent="clandev"' in base:
            return base
        if "</body>" in base:
            return base.replace("</body>", footer + "  </body>")
        return base.rstrip() + "\n" + footer
    if path == "notes.txt" or ext == "txt":
        return "Catatan proyek dari ClandevAgent: halaman diperbarui dengan footer dan ringkasan pekerjaan.\n"
    if ext == "css":
        return (existing.rstrip() + "\n/* agent update: footer */\nfooter { margin-top: 24px; color: #a5a1b5; }\n") if existing else "/* agent styles */\n"
    if ext in ("js", "mjs", "cjs"):
        if existing:
            return existing.rstrip() + "\n// updated by ClandevAgent agent\n"
        return '// created by ClandevAgent agent\nconsole.log("agent update");\n'
    if ext == "py":
        return (existing.rstrip() + "\n# updated by ClandevAgent agent\n") if existing else "# created by ClandevAgent agent\n"
    if ext == "md":
        return (existing.rstrip() + "\n\n## Agent update\n\nDiperbarui oleh ClandevAgent.\n") if existing else "# Catatan\n"
    return (existing.rstrip() + "\nupdated by ClandevAgent\n") if existing else "created by ClandevAgent\n"


def _agent_repair_response(messages: list[dict]) -> str:
    payload = _agent_payload(messages, "AGENT_REPAIR_REQUEST")
    files = payload.get("files") or []
    paths = [str(f.get("path")) for f in files if isinstance(f, dict)]
    target = next((p for p in paths if p.endswith(".js")), None) or (paths[0] if paths else "app.js")
    locale = payload.get("locale") or "id"
    summary = "Memperbaiki error sintaks berdasarkan output pengujian." if locale == "id" else "Fixing syntax errors from the test output."
    return json.dumps(
        {
            "summary": summary,
            "operations": [{"path": target, "action": "update", "instruction": "Perbaiki error berdasarkan output pengujian."}],
        }
    )


def _text_reply(messages: list[dict]) -> str:
    last = ""
    for msg in reversed(messages):
        if msg.get("role") == "user":
            content = msg.get("content")
            if isinstance(content, str):
                last = content
                break
            if isinstance(content, list):
                last = " ".join(part.get("text", "") for part in content if isinstance(part, dict) and part.get("type") == "text")
                if any(part.get("type") == "image_url" for part in content if isinstance(part, dict)):
                    last += " [image received]"
                break
    if "AGENT_FILE_REQUEST" in last:
        return _agent_file_from_messages(messages)
    if "AGENT_REPAIR_REQUEST" in last:
        return _agent_repair_response(messages)
    if "AGENT_PLAN_REQUEST" in last:
        return _agent_plan_response(messages)
    if "SLOW_MAP_PREVIEW" in last:
        time.sleep(14)
    if "SLOW_MAP" in last:
        time.sleep(2.5)
    if "TEMPLATE BLOCKS" in last:
        return _dropdoc_response(messages)
    if "PROJECT FILES" in last:
        return _code_response(messages)
    if "SLOW_STREAM" in last:
        return " ".join(f"chunk{i}" for i in range(40))
    if "SLOW_PREVIEW" in last:
        return " ".join(f"token{i}" for i in range(26))
    return f"Jawaban mock untuk: {last[:80]}"


def _sse_chunks(text: str):
    words = text.split(" ")
    for index, word in enumerate(words):
        piece = word if index == 0 else " " + word
        yield piece


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):  # noqa: A002
        return

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            return json.loads(raw or b"{}")
        except Exception:
            return {}

    def _json(self, status: int, payload: dict):
        data = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _stream_headers(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "close")
        self.end_headers()

    def _sse(self, event: str | None, payload: dict | str):
        if event:
            self.wfile.write(f"event: {event}\n".encode())
        data = payload if isinstance(payload, str) else json.dumps(payload)
        self.wfile.write(f"data: {data}\n\n".encode())
        self.wfile.flush()

    def do_GET(self):  # noqa: N802
        if self.path == "/v1/models":
            if self.headers.get("Authorization") != "Bearer test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            self._json(200, {"data": [{"id": "mock-gpt"}, {"id": "mock-image"}]})
            return
        if self.path.startswith("/v1beta/models/"):
            if self.headers.get("x-goog-api-key") != "test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            model = self.path.split("/v1beta/models/")[1].split(":")[0]
            if model == "missing-model":
                self._json(404, {"error": {"message": "Model not found"}})
                return
            self._json(200, {"name": f"models/{model}"})
            return
        self._json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        body = self._read_json()
        LAST_REQUEST.clear()
        LAST_REQUEST.update({"path": self.path, "body": body, "headers": dict(self.headers)})
        REQUESTS.append({"path": self.path, "body": body})

        # ---------------- Resend email delivery ----------------
        if self.path == "/resend/emails":
            LAST_EMAIL.clear()
            LAST_EMAIL.update({"headers": dict(self.headers), "body": body})
            EMAIL_REQUESTS.append({"headers": dict(self.headers), "body": body})
            if self.headers.get("Authorization") != "Bearer re_test_key_0123456789abcdef":
                self._json(401, {"statusCode": 401, "message": "Invalid API key"})
                return
            recipients = body.get("to") or []
            if recipients and str(recipients[0]).startswith("fail."):
                self._json(422, {"statusCode": 422, "name": "validation_error", "message": "Simulated delivery failure"})
                return
            self._json(200, {"id": "email_mock_123"})
            return

        # ---------------- OpenAI-compatible ----------------
        if self.path == "/v1/chat/completions":
            if self.headers.get("Authorization") != "Bearer test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            messages = body.get("messages") or []
            text = _text_reply(messages)
            if body.get("stream"):
                self._stream_headers()
                slow = any("SLOW_STREAM" in str(m.get("content")) for m in messages)
                very_slow = any("SLOW_PREVIEW" in str(m.get("content")) for m in messages)
                for index, piece in enumerate(_sse_chunks(text)):
                    chunk = {"choices": [{"delta": {"content": piece}, "index": 0}]}
                    self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
                    self.wfile.flush()
                    if very_slow:
                        time.sleep(0.42)
                    elif slow:
                        time.sleep(0.08)
                self.wfile.write(b"data: [DONE]\n\n")
                self.wfile.flush()
                return
            self._json(200, {"choices": [{"message": {"role": "assistant", "content": text}}]})
            return

        if self.path == "/v1/images/generations":
            if self.headers.get("Authorization") != "Bearer test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            self._json(200, {"data": [{"b64_json": TINY_PNG_B64}]})
            return

        if self.path == "/tavily/search":
            query = str(body.get("query") or "")
            self._json(
                200,
                {
                    "results": [
                        {
                            "title": "Clandev — Intelligence beyond limits",
                            "url": "https://clandev.id",
                            "content": f"Mock search result for {query[:60]} about AI agents and developer tools.",
                        },
                        {
                            "title": "AI agent overview",
                            "url": "https://example.com/ai-agents",
                            "content": "An overview of AI agent architectures and tool use.",
                        },
                    ]
                },
            )
            return

        # ---------------- Anthropic ----------------
        if self.path == "/v1/messages":
            if self.headers.get("x-api-key") != "test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            messages = body.get("messages") or []
            raw_reply = _text_reply(messages)
            agent_call = "AGENT_" in json.dumps(messages)
            text = raw_reply if agent_call else ("Anthropic mock: " + raw_reply[:120])
            if body.get("stream"):
                self._stream_headers()
                self._sse("message_start", {"type": "message_start", "message": {"id": "msg_mock"}})
                for piece in _sse_chunks(text):
                    self._sse("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": piece}})
                self._sse("message_stop", {"type": "message_stop"})
                return
            self._json(200, {"content": [{"type": "text", "text": text}]})
            return

        # ---------------- Gemini ----------------
        if self.path.startswith("/v1beta/models/"):
            if self.headers.get("x-goog-api-key") != "test-key":
                self._json(401, {"error": {"message": "Invalid API key"}})
                return
            model = self.path.split("/v1beta/models/")[1].split(":")[0]
            contents = body.get("contents") or []
            flat = []
            for item in contents:
                for part in item.get("parts") or []:
                    flat.append(part.get("text", ""))
            agent_call = "AGENT_" in " ".join(flat)
            raw_reply = _text_reply([{"role": "user", "content": " ".join(flat)}])
            text = raw_reply if agent_call else ("Gemini mock: " + raw_reply[:120])
            if ":streamGenerateContent" in self.path:
                self._stream_headers()
                for piece in _sse_chunks(text):
                    self._sse(None, {"candidates": [{"content": {"role": "model", "parts": [{"text": piece}]}}]})
                return
            if model == "mock-image":
                self._json(
                    200,
                    {
                        "candidates": [
                            {
                                "content": {
                                    "role": "model",
                                    "parts": [
                                        {"text": "Here is your image."},
                                        {"inlineData": {"mimeType": "image/png", "data": TINY_PNG_B64}},
                                    ],
                                }
                            }
                        ]
                    },
                )
                return
            self._json(200, {"candidates": [{"content": {"role": "model", "parts": [{"text": text}]}}]})
            return

        self._json(404, {"error": {"message": "not found"}})


class FakeProvider:
    def __init__(self, port: int = 0) -> None:
        self.server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @property
    def openai_base(self) -> str:
        return f"http://127.0.0.1:{self.port}/v1"

    @property
    def anthropic_base(self) -> str:
        return f"http://127.0.0.1:{self.port}/v1"

    @property
    def gemini_base(self) -> str:
        return f"http://127.0.0.1:{self.port}/v1beta"

    @property
    def resend_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/resend/emails"

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()
