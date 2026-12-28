from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import re
import shutil
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Any
from urllib.parse import quote

from app.core.config import get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

EXT_LANGUAGE = {
    "c": "c", "h": "c", "cpp": "cpp", "hpp": "cpp", "cs": "csharp", "java": "java", "kt": "kotlin",
    "swift": "swift", "go": "go", "rs": "rust", "rb": "ruby", "php": "php", "dart": "dart", "lua": "lua",
    "zig": "zig", "ex": "elixir", "exs": "elixir", "ps1": "powershell", "vue": "vue", "svelte": "svelte",
    "xml": "xml", "toml": "toml", "astro": "astro", "csproj": "xml",
    "js": "javascript",
    "jsx": "javascript",
    "mjs": "javascript",
    "cjs": "javascript",
    "ts": "typescript",
    "tsx": "typescript",
    "html": "html",
    "htm": "html",
    "css": "css",
    "json": "json",
    "py": "python",
    "md": "markdown",
    "txt": "text",
    "csv": "text",
    "sql": "sql",
    "sh": "bash",
    "yml": "yaml",
    "yaml": "yaml",
}

RUN_LANGUAGE_BY_EXT = {"py": "python", "js": "javascript", "mjs": "javascript"}


def detect_language(path: str) -> str:
    ext = path.rsplit(".", 1)[-1].lower() if "." in path else ""
    return EXT_LANGUAGE.get(ext, "text")


def normalize_project_path(raw: str) -> str:
    if not isinstance(raw, str):
        raise AppError(400, "invalid_path", "File path is invalid.")
    path = raw.strip().replace("\\", "/")
    if path.startswith("/"):
        raise AppError(400, "invalid_path", "Use a relative path inside the project.")
    while path.startswith("./"):
        path = path[2:]
    path = path.rstrip("/")
    if not path or len(path) > 300:
        raise AppError(400, "invalid_path", "File path is required (max 300 characters).")
    parts = [p for p in path.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise AppError(400, "invalid_path", "File path must stay inside the project.")
    if any(p.startswith(".") and p not in (".gitignore", ".env.example") for p in parts):
        raise AppError(400, "invalid_path", "Hidden files and folders are not allowed.")
    for part in parts:
        if not re.fullmatch(r"[A-Za-z0-9_@+\-][A-Za-z0-9_.@+\-() ]{0,80}", part):
            raise AppError(400, "invalid_path", "File path contains unsupported characters.")
    normalized = "/".join(parts)
    if len(normalized) > 300:
        raise AppError(400, "invalid_path", "File path is too long.")
    return normalized


TEMPLATES = json.loads((Path(__file__).resolve().parents[4] / "deploy/cloudflare/src/templates.json").read_text(encoding="utf-8"))


def starter_files(name: str, description: str, template: str) -> list[tuple[str, str]]:
    spec = next((item for item in TEMPLATES if item["id"] == template), None)
    if not spec:
        raise AppError(422, "validation_error", "Unknown template.")
    readme = f"# {name}\n\n{description or spec['description']}\n\n{spec['build']}\n"
    return [("README.md", readme), *spec["files"].items()]


def parse_completion_json(text: str) -> dict[str, Any]:
    cleaned = (text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise ValueError("No JSON object found")
    parsed = json.loads(cleaned[start : end + 1])
    if not isinstance(parsed, dict):
        raise ValueError("JSON root is not an object")
    return parsed


def build_zip(files: list[tuple[str, str]]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path, content in sorted(files):
            path = normalize_project_path(path)
            if re.search(r"(?i)(^|/)(node_modules|dist|build|__pycache__|credentials(\.\w+)?|secrets?(\.\w+)?|id_rsa|id_ed25519)(/|$)|\.(pem|key|pfx|p12|jks|keystore|tmp|log|pyc)$", path):
                continue
            if re.search(r"""(?i)-----BEGIN [\w ]*PRIVATE KEY-----|\b(sk-[\w-]{20,}|AKIA[A-Z0-9]{16}|ghp_\w{30,})|(?:api[_-]?key|password|access[_-]?token|secret)\s*["']?\s*[:=]\s*["'][^"'\r\n]{8,}["']""", content):
                continue
            info = zipfile.ZipInfo(path)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, content.encode("utf-8"))
    return buffer.getvalue()


def _truncate(value: bytes, limit: int = 20_000) -> str:
    text = value.decode("utf-8", errors="replace")
    if len(text) > limit:
        return text[:limit] + "\n…[output truncated]"
    return text


async def run_project_in_sandbox(entry_path: str, files: list[tuple[str, str]]) -> dict[str, Any]:
    settings = get_settings()
    if not settings.code_runner_enabled:
        raise AppError(400, "code_runtime_disabled", "Code runtime is disabled on this server.")
    entry = normalize_project_path(entry_path)
    file_map = {path: content for path, content in files}
    if entry not in file_map:
        raise AppError(400, "entry_not_found", "Entry file was not found in this project.")
    ext = entry.rsplit(".", 1)[-1].lower() if "." in entry else ""
    run_language = RUN_LANGUAGE_BY_EXT.get(ext)
    if run_language != settings.code_runner_language:
        raise AppError(
            400,
            "runtime_language_unsupported",
            f"This runtime runs {settings.code_runner_language} files only.",
        )
    workdir = tempfile.mkdtemp(prefix="clandev-run-")
    try:
        # The sandbox container runs as a non-root user; allow read-only traversal of the mounted files.
        os.chmod(workdir, 0o755)
        for path, content in files:
            try:
                safe_path = normalize_project_path(path)
            except AppError:
                continue
            target = os.path.join(workdir, safe_path)
            parent = os.path.dirname(target)
            os.makedirs(parent, exist_ok=True)
            probe = parent
            while probe.startswith(workdir) and probe != workdir:
                try:
                    os.chmod(probe, 0o755)
                except OSError:
                    pass
                probe = os.path.dirname(probe)
            with open(target, "w", encoding="utf-8") as handle:
                handle.write(content)
            os.chmod(target, 0o644)
        if run_language == "python":
            inner = ["python", "-I", "-B", f"/workspace/{entry}"]
        else:
            inner = ["node", f"/workspace/{entry}"]
        timeout_s = max(1, settings.code_runner_timeout_seconds)
        cmd = [
            "docker",
            "run",
            "--rm",
            "--network",
            "none",
            "--memory",
            settings.code_runner_memory,
            "--memory-swap",
            settings.code_runner_memory,
            "--cpus",
            settings.code_runner_cpus,
            "--pids-limit",
            "64",
            "--read-only",
            "--tmpfs",
            "/tmp:rw,noexec,nosuid,size=16m",
            "--security-opt",
            "no-new-privileges",
            "--cap-drop",
            "ALL",
            "-v",
            f"{workdir}:/workspace:ro",
            "-w",
            "/workspace",
            settings.code_runner_image,
            "timeout",
            str(timeout_s),
            *inner,
        ]
        started = time.perf_counter()
        try:
            process = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
        except FileNotFoundError as exc:
            raise AppError(500, "runtime_unavailable", "Docker is not available on the server.") from exc
        timed_out = False
        try:
            stdout_b, stderr_b = await asyncio.wait_for(process.communicate(), timeout=timeout_s + 8)
        except asyncio.TimeoutError:
            timed_out = True
            process.kill()
            stdout_b, stderr_b = await process.communicate()
        duration_ms = int((time.perf_counter() - started) * 1000)
        exit_code = process.returncode
        if exit_code == 124:
            timed_out = True
        return {
            "ok": exit_code == 0 and not timed_out,
            "exit_code": exit_code,
            "stdout": _truncate(stdout_b or b""),
            "stderr": _truncate(stderr_b or b""),
            "timed_out": timed_out,
            "duration_ms": duration_ms,
        }
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def compose_live_preview(files: list[tuple[str, str]]) -> str | None:
    """Compose a self-contained index.html for sandboxed live preview (server-side helper used in tests)."""
    file_map = {normalize_project_path(p): c for p, c in files if _safe(p)}
    index = file_map.get("index.html")
    if index is None:
        return None
    base_dir = ""

    def resolve(href: str) -> str | None:
        href = href.split("?")[0].split("#")[0].strip()
        if href.startswith(("http://", "https://", "//", "data:", "blob:")):
            return None
        while href.startswith("./"):
            href = href[2:]
        candidate = "/".join(x for x in (base_dir, href.lstrip("/")) if x)
        return candidate if candidate in file_map else None

    def replace_css(match: re.Match) -> str:
        href = match.group(1)
        path = resolve(href)
        if path is None:
            return match.group(0)
        escaped = file_map[path].replace("</style", "<\\/style")
        return f"<style data-source=\"{quote(path)}\">{escaped}</style>"

    def replace_js(match: re.Match) -> str:
        src = match.group(1)
        path = resolve(src)
        if path is None:
            return match.group(0)
        escaped = file_map[path].replace("</script", "<\\/script")
        return f"<script data-source=\"{quote(path)}\">{escaped}</script>"

    html = re.sub(r'<link[^>]+rel=["\']stylesheet["\'][^>]*href=["\']([^"\']+)["\'][^>]*>', replace_css, index, flags=re.IGNORECASE)
    html = re.sub(r'<link[^>]+href=["\']([^"\']+)["\'][^>]*rel=["\']stylesheet["\'][^>]*>', replace_css, html, flags=re.IGNORECASE)
    html = re.sub(r'<script[^>]+src=["\']([^"\']+)["\'][^>]*>\s*</script>', replace_js, html, flags=re.IGNORECASE)
    return html


def _safe(path: str) -> bool:
    try:
        normalize_project_path(path)
        return True
    except AppError:
        return False
