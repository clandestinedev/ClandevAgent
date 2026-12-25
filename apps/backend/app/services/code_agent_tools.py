"""Pure helpers and real tools used by the event-driven Code Agent.

Nothing in this module knows about the database or SSE; it validates model
output, analyzes the project, streams file content helpers, and executes real
checks (local reference validation, `node --check`, sandboxed Python runtime).
"""
from __future__ import annotations

import asyncio
import difflib
import json
import logging
import posixpath
import re
import shutil
from dataclasses import dataclass, field
from typing import Any

from app.core.config import get_settings
from app.core.errors import AppError
from app.services.code_service import compose_live_preview, normalize_project_path, run_project_in_sandbox

logger = logging.getLogger(__name__)

AGENT_ACTIVITIES = {
    "thinking",
    "working",
    "planning",
    "reading_files",
    "analyzing_code",
    "creating_files",
    "editing_code",
    "searching",
    "installing_dependencies",
    "building",
    "testing",
    "debugging",
    "updating_preview",
}
RUN_STATUSES = {"queued", "running", "waiting_approval", "completed", "failed", "cancelled"}
SSE_CLOSING_STATUSES = {"waiting_approval", "completed", "failed", "cancelled"}
STEP_STATUSES = {"pending", "running", "completed", "failed", "skipped"}

LOCAL_REF_RE = re.compile(r"""(?:href|src)\s*=\s*["']([^"']+)["']""", re.IGNORECASE)
CODE_FENCE_RE = re.compile(r"^```[A-Za-z0-9_+-]*\s*\n(.*?)\n```\s*$", re.DOTALL)


def loc(locale: str, en: str, id_: str) -> str:
    return id_ if locale == "id" else en


class AgentProtocolError(Exception):
    pass


class AgentToolError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def limitation_text(locale: str, missing_caps: list[str] | None = None) -> str:
    return loc(
        locale,
        "Regular coding chat mode: this model does not have the Agent tools and Code capabilities enabled. "
        "Enable both in Custom AI so the agent can plan, test, and fix errors automatically.",
        "Mode chat coding biasa: model ini belum memiliki kemampuan Agent tools dan Code. "
        "Aktifkan keduanya di Custom AI agar agent dapat merencanakan, menguji, dan memperbaiki error secara otomatis.",
    )


def extract_json_object(text: str) -> dict[str, Any]:
    cleaned = (text or "").strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise AgentProtocolError("Model response did not contain a JSON object.")
    try:
        parsed = json.loads(cleaned[start : end + 1])
    except json.JSONDecodeError as exc:
        raise AgentProtocolError("Model returned invalid JSON.") from exc
    if not isinstance(parsed, dict):
        raise AgentProtocolError("Model JSON root is not an object.")
    return parsed


def clean_generated_file(text: str) -> str:
    value = (text or "").replace("\r\n", "\n").strip("\n")
    fenced = CODE_FENCE_RE.match(value.strip())
    if fenced:
        value = fenced.group(1)
    # A single leading/trailing fence left over after trimming.
    if value.startswith("```") and value.endswith("```") and len(value) > 6:
        lines = value.split("\n")
        if len(lines) >= 3:
            value = "\n".join(lines[1:-1])
    return value.replace("\r\n", "\n").rstrip() + ("\n" if value.strip() else "")


def line_diff_counts(previous: str | None, new: str | None) -> tuple[int, int]:
    if previous is None and new is None:
        return 0, 0
    if previous is None:
        return len((new or "").splitlines()), 0
    if new is None:
        return 0, len(previous.splitlines())
    matcher = difflib.SequenceMatcher(a=previous.splitlines(), b=new.splitlines(), autojunk=False)
    additions = 0
    deletions = 0
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag in ("replace", "insert"):
            additions += j2 - j1
        if tag in ("replace", "delete"):
            deletions += i2 - i1
    return additions, deletions


def validate_plan(parsed: dict[str, Any], existing_paths: set[str], max_operations: int) -> tuple[str, list[dict[str, str]]]:
    summary_raw = parsed.get("summary")
    summary = summary_raw.strip()[:600] if isinstance(summary_raw, str) and summary_raw.strip() else ""
    raw_ops = parsed.get("operations")
    if not isinstance(raw_ops, list):
        raise AgentProtocolError("Plan is missing an operations list.")
    operations: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in raw_ops:
        if not isinstance(raw, dict):
            continue
        try:
            path = normalize_project_path(str(raw.get("path") or ""))
        except AppError:
            continue
        action = str(raw.get("action") or "").lower()
        if action not in ("create", "update", "delete"):
            continue
        if path in seen:
            continue
        if action in ("update", "delete") and path not in existing_paths:
            continue
        if action == "create" and path in existing_paths:
            action = "update"
        instruction = raw.get("instruction")
        instruction = instruction.strip()[:1500] if isinstance(instruction, str) else ""
        if action != "delete" and not instruction:
            continue
        operations.append({"path": path, "action": action, "instruction": instruction})
        seen.add(path)
        if len(operations) >= max_operations:
            break
    if not summary:
        summary = ""
    return summary, operations


def validate_repair_plan(parsed: dict[str, Any], existing_paths: set[str], max_operations: int) -> tuple[str, list[dict[str, str]]]:
    summary_raw = parsed.get("summary")
    summary = summary_raw.strip()[:500] if isinstance(summary_raw, str) and summary_raw.strip() else ""
    raw_ops = parsed.get("operations")
    if not isinstance(raw_ops, list):
        raise AgentProtocolError("Repair plan is missing an operations list.")
    operations: list[dict[str, str]] = []
    seen: set[str] = set()
    for raw in raw_ops:
        if not isinstance(raw, dict):
            continue
        try:
            path = normalize_project_path(str(raw.get("path") or ""))
        except AppError:
            continue
        action = str(raw.get("action") or "update").lower()
        if action not in ("create", "update"):
            continue
        if action == "update" and path not in existing_paths:
            continue
        if action == "create" and path in existing_paths:
            action = "update"
        instruction = raw.get("instruction")
        instruction = instruction.strip()[:1500] if isinstance(instruction, str) else ""
        if not instruction:
            continue
        if path in seen:
            continue
        operations.append({"path": path, "action": action, "instruction": instruction})
        seen.add(path)
        if len(operations) >= max_operations:
            break
    return summary, operations


def build_context_files(files: dict[str, str], budget: int | None = None, per_file: int | None = None) -> list[dict[str, str]]:
    settings = get_settings()
    total_budget = budget or settings.code_agent_context_budget
    file_limit = per_file or settings.code_agent_file_context_chars
    out: list[dict[str, str]] = []
    used = 0
    for path in sorted(files):
        content = files[path]
        if len(content) > file_limit:
            content = content[:file_limit] + "\n…[file truncated for context]"
        if used + len(content) > total_budget:
            out.append({"path": path, "content": "[omitted: context budget reached]"})
            continue
        used += len(content)
        out.append({"path": path, "content": content})
    return out


# ---------------------------------------------------------------------------
# Project analysis (real, deterministic inspection)
# ---------------------------------------------------------------------------


def analyze_project(files: dict[str, str], locale: str) -> dict[str, Any]:
    settings = get_settings()
    has_index = "index.html" in files
    py_files = sorted(p for p in files if p.lower().endswith(".py"))
    js_files = sorted(p for p in files if p.lower().endswith((".js", ".mjs", ".cjs")))
    css_files = sorted(p for p in files if p.lower().endswith(".css"))
    node_available = shutil.which("node") is not None
    python_entry = "main.py" if "main.py" in files else (py_files[0] if py_files else None)
    runtime_ok = settings.code_runner_enabled and settings.code_runner_language == "python" and bool(python_entry)

    if has_index:
        kind = "static_web"
    elif py_files:
        kind = "python"
    else:
        kind = "generic"

    if kind == "static_web":
        strategy = "static_web"
    elif kind == "python" and runtime_ok:
        strategy = "python"
    else:
        strategy = "none"

    if kind == "static_web":
        summary = loc(
            locale,
            f"Static web project detected · {len(files)} files · {len(js_files)} JS files"
            + (" · Node available" if node_available else " · Node not available"),
            f"Project web statis terdeteksi · {len(files)} file · {len(js_files)} file JS"
            + (" · Node tersedia" if node_available else " · Node tidak tersedia"),
        )
    elif kind == "python":
        summary = loc(
            locale,
            f"Python project detected · {len(py_files)} Python files"
            + (" · sandbox runtime available" if runtime_ok else " · sandbox runtime unavailable"),
            f"Project Python terdeteksi · {len(py_files)} file Python"
            + (" · runtime sandbox tersedia" if runtime_ok else " · runtime sandbox tidak tersedia"),
        )
    else:
        summary = loc(locale, f"Generic project · {len(files)} files", f"Project umum · {len(files)} file")

    return {
        "kind": kind,
        "has_index": has_index,
        "py_files": py_files,
        "js_files": js_files,
        "css_files": css_files,
        "node_available": node_available,
        "python_entry": python_entry,
        "runtime_enabled": settings.code_runner_enabled,
        "runtime_language": settings.code_runner_language,
        "test_strategy": strategy,
        "summary": summary,
    }


def test_skip_reason(analysis: dict[str, Any], locale: str) -> str | None:
    if analysis["test_strategy"] != "none":
        return None
    if analysis["kind"] == "python":
        if not analysis["runtime_enabled"]:
            return loc(
                locale,
                "Python tests were not run: the sandboxed code runtime is disabled on the server.",
                "Pengujian Python tidak dijalankan: runtime kode sandbox dinonaktifkan di server.",
            )
        if analysis["runtime_language"] != "python":
            return loc(
                locale,
                "Python tests were not run: the configured runtime only runs JavaScript.",
                "Pengujian Python tidak dijalankan: runtime yang dikonfigurasi hanya menjalankan JavaScript.",
            )
        return loc(locale, "Python tests were not run: no entry file was found.", "Pengujian Python tidak dijalankan: file entry tidak ditemukan.")
    return loc(
        locale,
        "No automated test runner is available for this project type; tests were not run.",
        "Tidak ada test runner otomatis untuk tipe project ini; pengujian tidak dijalankan.",
    )


# ---------------------------------------------------------------------------
# Real test execution
# ---------------------------------------------------------------------------


@dataclass
class TestOutcome:
    strategy: str
    ok: bool
    summary: str
    errors: list[str] = field(default_factory=list)
    logs: list[dict[str, Any]] = field(default_factory=list)
    files: list[str] = field(default_factory=list)
    stdout: str = ""
    stderr: str = ""
    checks: list[dict[str, Any]] = field(default_factory=list)


def _resolve_ref(html_path: str, ref: str, files: set[str]) -> str | None:
    raw = ref.strip()
    if not raw or raw.startswith(("#", "//", "/")):
        if raw.startswith("/") and not raw.startswith("//"):
            raw = raw.lstrip("/")
        elif not raw or raw.startswith(("#", "//")):
            return None
    if re.match(r"^(https?:|data:|blob:|mailto:|tel:|javascript:)", raw, re.IGNORECASE):
        return None
    if "{{" in raw or "{%" in raw:
        return None
    clean = raw.split("?")[0].split("#")[0].strip()
    if not clean:
        return None
    joined = posixpath.normpath(posixpath.join(posixpath.dirname(html_path), clean))
    return joined if joined in files else None


async def _node_check(path: str, content: str) -> tuple[bool, str]:
    """Run the real `node --check` parser against a file's content via stdin."""
    node = shutil.which("node")
    if not node:
        return True, "Node unavailable"
    input_type = "commonjs" if path.lower().endswith(".cjs") else "module"
    try:
        proc = await asyncio.create_subprocess_exec(
            node,
            f"--input-type={input_type}",
            "--check",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except Exception as exc:  # noqa: BLE001
        return False, f"Could not start node: {exc}"
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(input=content.encode("utf-8")), timeout=6)
    except asyncio.TimeoutError:
        proc.kill()
        await proc.communicate()
        return False, "node --check timed out after 6s"
    stderr = (stderr_b or b"").decode("utf-8", errors="replace").strip()
    stdout = (stdout_b or b"").decode("utf-8", errors="replace").strip()
    if proc.returncode == 0:
        return True, stdout
    # Keep the useful first parser lines, strip the Node banner noise.
    lines = [line for line in stderr.splitlines() if line.strip() and not line.startswith("Node.js v")]
    return False, "\n".join(lines[:12]) or f"node --check exited with {proc.returncode}"


async def run_tests(strategy: str, staging: dict[str, str], analysis: dict[str, Any], locale: str) -> TestOutcome:
    if strategy == "static_web":
        return await _run_static_web_tests(staging, analysis, locale)
    if strategy == "python":
        return await _run_python_tests(staging, analysis, locale)
    return TestOutcome(strategy="none", ok=True, summary=loc(locale, "No tests were run.", "Tidak ada pengujian yang dijalankan."))


async def _run_static_web_tests(staging: dict[str, str], analysis: dict[str, Any], locale: str) -> TestOutcome:
    checks: list[dict[str, Any]] = []
    errors: list[str] = []
    logs: list[dict[str, Any]] = []
    files_in_project = set(staging.keys())

    missing: list[str] = []
    for html_path in sorted(p for p in staging if p.lower().endswith((".html", ".htm"))):
        content = staging[html_path]
        for ref in LOCAL_REF_RE.findall(content):
            if _resolve_ref(html_path, ref, files_in_project) is None:
                # External/anchors return None from _resolve_ref too; detect local-looking misses.
                stripped = ref.strip()
                if not stripped or stripped.startswith(("#", "//")) or re.match(
                    r"^(https?:|data:|blob:|mailto:|tel:|javascript:)", stripped, re.IGNORECASE
                ):
                    continue
                if stripped.startswith("/") and stripped.lstrip("/") in files_in_project:
                    continue
                missing.append(f"{html_path}: local reference not found: {stripped}")
    link_ok = not missing
    checks.append(
        {
            "name": "Local HTML references",
            "ok": link_ok,
            "message": loc(
                locale,
                "All local HTML references resolve." if link_ok else f"{len(missing)} local reference(s) missing.",
                "Semua referensi lokal HTML ditemukan." if link_ok else f"{len(missing)} referensi lokal tidak ditemukan.",
            ),
        }
    )
    for item in missing:
        errors.append(item)
    logs.append(
        {
            "level": "success" if link_ok else "error",
            "scope": "test",
            "message": loc(
                locale,
                f"> check local references: {'OK' if link_ok else 'FAILED'}"
                + ("" if link_ok else " — " + "; ".join(missing[:5])),
                f"> periksa referensi lokal: {'OK' if link_ok else 'GAGAL'}"
                + ("" if link_ok else " — " + "; ".join(missing[:5])),
            ),
            "files": sorted(p for p in staging if p.lower().endswith((".html", ".htm"))),
        }
    )

    js_files = sorted(p for p in staging if p.lower().endswith((".js", ".mjs", ".cjs")))
    if analysis.get("node_available"):
        for js_path in js_files:
            ok, output = await _node_check(js_path, staging[js_path])
            checks.append(
                {
                    "name": f"node --check {js_path}",
                    "ok": ok,
                    "message": "Sintaks valid" if ok else "SyntaxError",
                }
            )
            logs.append(
                {
                    "level": "success" if ok else "error",
                    "scope": "test",
                    "message": f"> node --check {js_path}: {'OK' if ok else 'FAILED'}\n{output}"[:1800],
                    "files": [js_path],
                }
            )
            if not ok:
                errors.append(f"{js_path}: {output}")
    else:
        logs.append(
            {
                "level": "warning",
                "scope": "test",
                "message": loc(
                    locale,
                    "Node is not available on the server; JavaScript syntax checking was skipped.",
                    "Node tidak tersedia di server; pemeriksaan sintaks JavaScript dilewati.",
                ),
                "files": [],
            }
        )

    ok = all(c["ok"] for c in checks) and not errors
    checked_files = js_files if analysis.get("node_available") else []
    if ok:
        summary = loc(
            locale,
            f"Tests passed · local references OK" + (f" · {len(js_files)} JS file(s) valid" if analysis.get("node_available") and js_files else ""),
            f"Pengujian lulus · referensi lokal OK" + (f" · {len(js_files)} file JS valid" if analysis.get("node_available") and js_files else ""),
        )
        errors = []
    else:
        summary = loc(locale, f"Tests failed · {len(errors)} error(s)", f"Pengujian gagal · {len(errors)} error")
    return TestOutcome(
        strategy="static_web",
        ok=ok,
        summary=summary,
        errors=errors,
        logs=logs,
        files=sorted(set(checked_files + [p for p in staging if p.lower().endswith((".html", ".htm"))]))[:20],
        checks=checks,
    )


async def _run_python_tests(staging: dict[str, str], analysis: dict[str, Any], locale: str) -> TestOutcome:
    entry = analysis.get("python_entry") or "main.py"
    logs: list[dict[str, Any]] = []
    if entry not in staging:
        return TestOutcome(
            strategy="python",
            ok=False,
            summary=loc(locale, f"Test failed · entry {entry} not found", f"Pengujian gagal · entry {entry} tidak ditemukan"),
            errors=[f"Entry file not found: {entry}"],
            logs=[{"level": "error", "scope": "test", "message": f"> python {entry}: entry file missing", "files": []}],
            files=[],
        )
    try:
        result = await run_project_in_sandbox(entry, [(p, c) for p, c in staging.items()])
    except AppError as exc:
        return TestOutcome(
            strategy="python",
            ok=False,
            summary=loc(locale, f"Runtime error: {exc.message}", f"Error runtime: {exc.message}"),
            errors=[exc.message],
            logs=[{"level": "error", "scope": "test", "message": f"> python {entry}: {exc.message}", "files": [entry]}],
            files=[entry],
        )
    ok = bool(result.get("ok"))
    stdout = str(result.get("stdout") or "")
    stderr = str(result.get("stderr") or "")
    timed_out = bool(result.get("timed_out"))
    exit_code = result.get("exit_code")
    logs.append(
        {
            "level": "success" if ok else "error",
            "scope": "test",
            "message": f"> python {entry}: exit {exit_code} ({result.get('duration_ms')} ms)"
            + (f"\nSTDOUT:\n{stdout}" if stdout else "")
            + (f"\nSTDERR:\n{stderr}" if stderr else ""),
            "files": [entry],
        }
    )
    if ok:
        summary = loc(locale, f"Python tests passed · exit 0 · {result.get('duration_ms')} ms", f"Pengujian Python lulus · exit 0 · {result.get('duration_ms')} ms")
        errors: list[str] = []
    elif timed_out:
        summary = loc(locale, "Python tests timed out in the sandbox", "Pengujian Python melewati batas waktu di sandbox")
        errors = ["Process timed out in sandbox"]
    else:
        summary = loc(locale, f"Python tests failed · exit {exit_code}", f"Pengujian Python gagal · exit {exit_code}")
        errors = [line for line in (stderr or stdout or f"Exit code {exit_code}").splitlines() if line.strip()][:20] or [f"Exit code {exit_code}"]
    return TestOutcome(
        strategy="python",
        ok=ok,
        summary=summary,
        errors=errors,
        logs=logs,
        files=[entry],
        stdout=stdout,
        stderr=stderr,
        checks=[{"name": f"python {entry}", "ok": ok, "message": summary}],
    )


def build_preview_bundle(staging: dict[str, str]) -> tuple[str | None, int]:
    html = compose_live_preview([(p, c) for p, c in staging.items()])
    return (html, len(html.encode("utf-8"))) if html is not None else (None, 0)
