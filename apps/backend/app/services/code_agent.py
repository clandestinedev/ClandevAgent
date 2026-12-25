"""Event-driven Code Agent: run manager, SSE-friendly events, tools, and debug loop.

Every activity shown to the user is emitted by a real operation in this module:
reading project files, deterministic analysis, provider planning, streamed file
writing, real static-web checks / `node --check`, sandboxed Python runtime,
preview bundling, and error repair based on real tool output.
"""
from __future__ import annotations

import asyncio
import copy
import json
import logging
import re
import time
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select

from app.api.serializers import agent_run_out
from app.core.config import get_settings
from app.core.errors import AppError, ProviderError
from app.db.models import (
    AIConfig,
    CodeAgentEvent,
    CodeAgentRun,
    CodeChange,
    CodeChangeSet,
    CodeProject,
    ProjectFile,
    User,
    utcnow,
)
from app.db.session import get_sessionmaker
from app.services.ai.base import ProviderMessage, ResolvedAIConfig
from app.services.ai.factory import get_adapter, resolve_config
from app.services.code_agent_tools import (
    AgentProtocolError,
    AgentToolError,
    TestOutcome,
    analyze_project,
    build_context_files,
    build_preview_bundle,
    clean_generated_file,
    extract_json_object,
    limitation_text,
    line_diff_counts,
    loc,
    run_tests,
    test_skip_reason,
    validate_plan,
    validate_repair_plan,
)
from app.services.code_service import (
    normalize_project_path,
    parse_completion_json,
)
from app.services.prompts import (
    build_agent_file_system_prompt,
    build_agent_file_user_prompt,
    build_agent_plan_system_prompt,
    build_agent_plan_user_prompt,
    build_agent_repair_system_prompt,
    build_agent_repair_user_prompt,
    build_code_system_prompt,
    build_code_user_prompt,
)

logger = logging.getLogger(__name__)

SSE_POLL_SECONDS = 0.12
MAX_LOG_ENTRIES = 240
MAX_FILE_BYTES = 320_000


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime | None = None) -> str:
    return (value or _now()).isoformat()


def _loc(locale: str, en: str, id_: str) -> str:
    return loc(locale, en, id_)


def _ms(started: datetime | None, ended: datetime | None = None) -> int | None:
    if started is None:
        return None
    end = ended or _now()
    try:
        return max(0, int((end - started).total_seconds() * 1000))
    except Exception:
        return None


def _parse_iso(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value)
    except ValueError:
        return None


async def append_agent_event(
    db,
    run: CodeAgentRun,
    *,
    kind: str,
    summary: str,
    activity: str | None = None,
    stage_status: str | None = None,
    files: list[str] | None = None,
    data: dict[str, Any] | None = None,
    event_status: str | None = None,
) -> CodeAgentEvent:
    """Append an event to a run inside the caller's DB transaction."""
    seq = int(run.last_event_seq or 0) + 1
    run.last_event_seq = seq
    run.updated_at = utcnow()
    event = CodeAgentEvent(
        run_id=run.id,
        seq=seq,
        kind=kind,
        status=event_status or run.status,
        activity=activity if activity is not None else run.activity,
        stage_status=stage_status,
        summary=summary[:4000],
        files=list(files or []),
        data=copy.deepcopy(data or {}),
    )
    db.add(event)
    return event


class AgentRunContext:
    """In-memory state of one run; every emit writes the run row + an event row."""

    def __init__(self, run: CodeAgentRun, locale: str) -> None:
        self.run_id = run.id
        self.project_id = run.project_id
        self.user_id = run.user_id
        self.model_config_id = run.model_config_id
        self.retry_of = run.retry_of
        self.mode = "chat" if run.mode == "chat" else "agent"
        self.prompt = run.prompt
        self.locale = locale
        self.status = run.status
        self.activity = run.activity
        self.summary = run.summary or ""
        self.steps: list[dict[str, Any]] = copy.deepcopy(list(run.steps or []))
        self.logs: list[dict[str, Any]] = copy.deepcopy(list(run.logs or []))
        self.files: list[dict[str, Any]] = copy.deepcopy(list(run.files or []))
        self.iterations = int(run.iterations or 0)
        self.max_iterations = int(run.max_iterations or 3)
        self.changeset_id = run.changeset_id
        self.requires_approval = bool(run.requires_approval)
        self.error = run.error
        self.duration_ms = run.duration_ms
        self.last_seq = int(run.last_event_seq or 0)
        self.created_at = run.created_at
        self.started_at = run.started_at
        self.finished_at = run.finished_at

    # -- persistence -----------------------------------------------------
    def _apply_fields(self, run: CodeAgentRun, now: datetime) -> None:
        run.mode = self.mode
        run.status = self.status
        run.activity = self.activity
        run.summary = self.summary[:4000]
        run.steps = copy.deepcopy(self.steps)
        run.logs = copy.deepcopy(self.logs[-MAX_LOG_ENTRIES:])
        run.files = copy.deepcopy(self.files)
        run.iterations = self.iterations
        run.max_iterations = self.max_iterations
        run.changeset_id = self.changeset_id
        run.requires_approval = self.requires_approval
        run.error = self.error
        run.duration_ms = self.duration_ms
        run.last_event_seq = self.last_seq
        run.started_at = self.started_at
        run.finished_at = self.finished_at
        run.updated_at = now

    async def _emit(
        self,
        *,
        kind: str,
        activity: str | None,
        stage_status: str | None = None,
        summary: str,
        files: list[str] | None = None,
        data: dict[str, Any] | None = None,
    ) -> None:
        now = _now()
        async with get_sessionmaker()() as db:
            run = await db.get(CodeAgentRun, self.run_id)
            if run is None:
                return
            self.last_seq = int(run.last_event_seq or 0) + 1
            self._apply_fields(run, now)
            event = CodeAgentEvent(
                run_id=self.run_id,
                seq=self.last_seq,
                kind=kind,
                status=self.status,
                activity=activity if activity is not None else self.activity,
                stage_status=stage_status,
                summary=summary[:4000],
                files=list(files or []),
                data=copy.deepcopy(data or {}),
            )
            db.add(event)
            await db.commit()

    # -- status helpers --------------------------------------------------
    def _duration_now(self) -> int | None:
        if self.finished_at is not None:
            return self.duration_ms if self.duration_ms is not None else _ms(self.started_at, self.finished_at)
        return _ms(self.started_at)

    async def emit_queued(self) -> None:
        self.status = "queued"
        self.activity = None
        self.summary = _loc(self.locale, "Queued for the coding agent.", "Masuk antrean coding agent.")
        await self._emit(kind="status", activity=None, summary=self.summary)

    async def start(self, activity: str, summary: str, *, files: list[str] | None = None) -> None:
        now = _now()
        if self.started_at is None:
            self.started_at = now
        self.status = "running"
        self.activity = activity
        self.summary = summary
        self.finished_at = None
        await self._emit(kind="status", activity=activity, summary=summary, files=files or [])

    async def set_activity(self, activity: str, summary: str, *, files: list[str] | None = None) -> None:
        if self.started_at is None:
            self.started_at = _now()
        self.status = "running"
        self.activity = activity
        self.summary = summary
        await self._emit(kind="status", activity=activity, summary=summary, files=files or [])

    async def log(self, message: str, *, level: str = "info", scope: str = "agent", files: list[str] | None = None) -> None:
        entry = {
            "ts": _iso(),
            "level": level if level in ("info", "success", "warning", "error") else "info",
            "scope": scope,
            "message": message[:4000],
            "files": list(files or []),
        }
        self.logs.append(entry)
        if len(self.logs) > MAX_LOG_ENTRIES:
            self.logs = self.logs[-MAX_LOG_ENTRIES:]
        await self._emit(kind="log", activity=self.activity, summary=message[:500], files=files or [], data={"log": entry})

    async def step_start(
        self,
        title: str,
        activity: str,
        *,
        files: list[str] | None = None,
        summary: str = "",
        status: str = "running",
        requires_approval: bool = False,
    ) -> dict[str, Any]:
        step_id = f"s{len(self.steps) + 1:02d}"
        now_iso = _iso()
        step = {
            "id": step_id,
            "title": title[:300],
            "activity": activity,
            "status": status,
            "files": list(files or []),
            "summary": summary[:1000],
            "error": None,
            "requires_approval": requires_approval,
            "started_at": now_iso if status == "running" else None,
            "finished_at": None,
        }
        self.steps.append(step)
        await self._emit(
            kind="step",
            activity=activity,
            stage_status=status,
            summary=step["summary"] or step["title"],
            files=step["files"],
            data={"step": copy.deepcopy(step)},
        )
        return step

    async def step_update(
        self,
        step_id: str,
        *,
        status: str,
        summary: str | None = None,
        error: str | None = None,
        files: list[str] | None = None,
    ) -> None:
        step = next((s for s in self.steps if s.get("id") == step_id), None)
        if step is None:
            return
        now_iso = _iso()
        step["status"] = status
        if summary is not None:
            step["summary"] = summary[:1000]
        if error is not None:
            step["error"] = error[:1200]
        if files is not None:
            step["files"] = list(files)
        if status == "running":
            step["started_at"] = step.get("started_at") or now_iso
        if status in ("completed", "failed", "skipped"):
            step["finished_at"] = now_iso
        await self._emit(
            kind="step",
            activity=step.get("activity") or self.activity,
            stage_status=status,
            summary=(step.get("summary") or step.get("title") or "")[:1000],
            files=list(step.get("files") or []),
            data={"step": copy.deepcopy(step)},
        )

    async def emit_delta(self, path: str, action: str, text: str, activity: str, summary: str) -> None:
        if not text:
            return
        await self._emit(
            kind="delta",
            activity=activity,
            stage_status="running",
            summary=summary,
            files=[path],
            data={"path": path, "action": action, "delta": text},
        )

    def upsert_file(self, path: str, action: str, additions: int, deletions: int) -> None:
        existing = next((f for f in self.files if f.get("path") == path), None)
        if existing is not None:
            existing["action"] = action
            existing["additions"] = additions
            existing["deletions"] = deletions
        else:
            self.files.append({"path": path, "action": action, "additions": additions, "deletions": deletions})

    async def finish_completed(self, summary: str, *, files: list[str] | None = None) -> None:
        await self._skip_pending("Tidak dijalankan." if self.locale == "id" else "Not needed.")
        self.status = "completed"
        self.activity = self.activity or "working"
        self.summary = summary
        self.error = None
        self.finished_at = _now()
        self.duration_ms = _ms(self.started_at, self.finished_at)
        await self._emit(kind="status", activity=self.activity, summary=summary, files=files or [])

    async def finish_waiting_approval(
        self,
        summary: str,
        *,
        changeset_id: uuid.UUID,
        requires_approval: bool,
        files: list[str],
    ) -> None:
        self.status = "waiting_approval"
        self.activity = self.activity or "editing_code"
        self.summary = summary
        self.changeset_id = changeset_id
        self.requires_approval = requires_approval
        self.finished_at = None
        self.duration_ms = _ms(self.started_at)
        await self._emit(
            kind="status",
            activity=self.activity,
            summary=summary,
            files=files,
            data={"changeset_id": str(changeset_id), "requires_approval": requires_approval},
        )

    async def _skip_pending(self, summary: str, *, only_pending: bool = True) -> None:
        for step in self.steps:
            if (only_pending and step.get("status") == "pending") or (not only_pending and step.get("status") == "running"):
                step["status"] = "skipped"
                step["summary"] = summary
                step["finished_at"] = _iso()

    async def fail(self, code: str, summary: str, *, failed_files: list[str] | None = None) -> None:
        for step in self.steps:
            if step.get("status") == "running":
                step["status"] = "failed"
                step["summary"] = summary[:1000]
                step["finished_at"] = _iso()
            elif step.get("status") == "pending":
                step["status"] = "skipped"
                step["finished_at"] = _iso()
        self.status = "failed"
        self.error = code
        self.summary = summary
        self.activity = self.activity or "working"
        self.finished_at = _now()
        self.duration_ms = _ms(self.started_at, self.finished_at)
        await self._emit(kind="status", activity=self.activity, summary=summary, files=failed_files or [], data={"error": code})

    async def cancel(self) -> None:
        for step in self.steps:
            if step.get("status") in ("running", "pending"):
                step["status"] = "skipped"
                step["summary"] = _loc(self.locale, "Stopped by user.", "Dihentikan oleh user.")
                step["finished_at"] = _iso()
        self.status = "cancelled"
        self.error = "cancelled"
        self.summary = _loc(self.locale, "Task stopped by user.", "Tugas dihentikan oleh user.")
        self.activity = self.activity or "working"
        self.finished_at = _now()
        self.duration_ms = _ms(self.started_at, self.finished_at)
        await self._emit(kind="status", activity=self.activity, summary=self.summary, data={"error": "cancelled"})


# ---------------------------------------------------------------------------
# Worker execution
# ---------------------------------------------------------------------------


class _AgentFlow:
    def __init__(self, ctx: AgentRunContext, project: CodeProject, config: ResolvedAIConfig) -> None:
        self.ctx = ctx
        self.project = project
        self.config = config
        self.settings = get_settings()
        self.adapter = get_adapter(config.provider)
        self.original: dict[str, str] = {}
        self.analysis: dict[str, Any] = {}
        self.staging: dict[str, str] = {}
        self.touched: dict[str, dict[str, Any]] = {}
        self.previous_operations: list[dict[str, str]] = []

    @property
    def locale(self) -> str:
        return self.ctx.locale

    async def _load_files(self) -> None:
        async with get_sessionmaker()() as db:
            rows = (
                await db.execute(select(ProjectFile).where(ProjectFile.project_id == self.project.id).order_by(ProjectFile.path.asc()))
            ).scalars().all()
            self.original = {row.path: row.content for row in rows}
        self.staging = dict(self.original)

    # -- entry points ----------------------------------------------------
    async def run_agent_mode(self) -> None:
        ctx = self.ctx
        await ctx.set_activity("thinking", _loc(self.locale, "Preparing the coding agent task…", "Menyiapkan tugas coding agent…"))

        # 1. Read files (actual DB read inside the step).
        await ctx.set_activity("reading_files", _loc(self.locale, "Reading project files…", "Membaca file project…"))
        read_step = await ctx.step_start(
            _loc(self.locale, "Read project files", "Membaca file project"),
            "reading_files",
            summary=_loc(self.locale, "Loading files from the workspace…", "Memuat file dari workspace…"),
        )
        await self._load_files()
        file_paths = sorted(self.original.keys())
        read_summary = _loc(self.locale, f"{len(file_paths)} files read from the project.", f"{len(file_paths)} file dibaca dari project.")
        await ctx.step_update(read_step["id"], status="completed", summary=read_summary, files=file_paths[:30])
        await ctx.log(read_summary, level="success", scope="tool", files=file_paths[:30])

        # 2. Analyze code (deterministic inspection of the real files).
        await ctx.set_activity("analyzing_code", _loc(self.locale, "Analyzing project code…", "Menganalisis kode project…"))
        analysis_step = await ctx.step_start(
            _loc(self.locale, "Analyze project code", "Menganalisis kode project"),
            "analyzing_code",
            summary=_loc(self.locale, "Detecting project type and available checks…", "Mendeteksi tipe project dan pengujian yang tersedia…"),
        )
        self.analysis = analyze_project(self.original, self.locale)
        await ctx.step_update(analysis_step["id"], status="completed", summary=self.analysis["summary"], files=file_paths[:10])
        await ctx.log(self.analysis["summary"], level="info", scope="analyzer")

        # 3. Planning through the provider (structured tool protocol).
        await ctx.set_activity("planning", _loc(self.locale, "Planning the work…", "Menyusun rencana pekerjaan…"))
        plan_step = await ctx.step_start(
            _loc(self.locale, "Plan the work", "Menyusun rencana"),
            "planning",
            summary=_loc(self.locale, "Asking the model for a small work plan…", "Meminta model menyusun rencana kerja…"),
        )
        plan_result: tuple[str, list[dict[str, str]]] | None = None
        last_error: Exception | None = None
        context_files = build_context_files(self.original)
        for attempt in range(2):
            try:
                raw_plan = await self.adapter.complete(
                    self.config,
                    build_agent_plan_system_prompt(self.locale),
                    [
                        ProviderMessage(
                            role="user",
                            content=build_agent_plan_user_prompt(
                                locale=self.locale,
                                project_name=self.project.name,
                                user_request=ctx.prompt,
                                analysis=self.analysis,
                                files=context_files,
                                max_operations=self.settings.code_agent_max_operations,
                            ),
                        )
                    ],
                    max_tokens=2000,
                )
                parsed = extract_json_object(raw_plan)
                plan_result = validate_plan(parsed, set(self.original.keys()), self.settings.code_agent_max_operations)
                break
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                await ctx.log(
                    _loc(
                        self.locale,
                        f"Plan response was not valid tool JSON (attempt {attempt + 1}); asking again.",
                        f"Respons rencana bukan JSON tool yang valid (percobaan {attempt + 1}); mencoba ulang.",
                    ),
                    level="warning",
                    scope="planner",
                )
        if plan_result is None:
            # Provider capability/protocol limitation → regular coding chat fallback.
            limitation = limitation_text(self.locale)
            await ctx.step_update(
                plan_step["id"],
                status="skipped",
                summary=_loc(
                    self.locale,
                    "Model did not follow the agent tool protocol; switching to regular coding chat mode.",
                    "Model tidak mengikuti protokol tool agent; beralih ke mode chat coding biasa.",
                ),
            )
            await ctx.log(limitation, level="warning", scope="mode")
            ctx.mode = "chat"
            await self._chat_generate_changeset(limited=True)
            return

        plan_summary, operations = plan_result
        if not plan_summary:
            plan_summary = _loc(self.locale, "Work plan prepared.", "Rencana kerja disusun.")
        await ctx.step_update(plan_step["id"], status="completed", summary=plan_summary, files=[op["path"] for op in operations])
        await ctx.log(
            _loc(self.locale, f"Plan: {plan_summary}", f"Rencana: {plan_summary}"),
            level="info",
            scope="planner",
            files=[op["path"] for op in operations],
        )
        if not operations:
            await ctx.finish_completed(plan_summary)
            return

        # 4. Execute plan operations (streamed file generation, staged only).
        for op in operations:
            await self._execute_operation(op, repair=False)
        self.previous_operations = [op for op in operations if op["action"] != "delete"]

        if not self.touched:
            await ctx.finish_completed(
                _loc(self.locale, "No file changes were needed.", "Tidak ada perubahan file yang diperlukan.")
            )
            return

        # 5. Tests + bounded repair loop based on real tool output.
        strategy = self.analysis.get("test_strategy", "none")
        if strategy == "static_web" or strategy == "python":
            ok = await self._test_and_repair_loop(strategy)
            if not ok:
                return
        else:
            reason = test_skip_reason(self.analysis, self.locale) or _loc(
                self.locale, "No automated tests were run.", "Tidak ada pengujian otomatis yang dijalankan."
            )
            await ctx.log(reason, level="warning", scope="test")

        # 6. Build the self-contained preview bundle (real preview build for web projects).
        if "index.html" in self.staging:
            await ctx.set_activity("building", _loc(self.locale, "Building the preview bundle…", "Membangun bundle preview…"), files=["index.html"])
            build_step = await ctx.step_start(
                _loc(self.locale, "Build preview", "Membangun preview"),
                "building",
                files=["index.html"],
                summary=_loc(self.locale, "Inlining local CSS and JS…", "Menggabungkan CSS dan JS lokal…"),
            )
            preview_html, size_bytes = build_preview_bundle(self.staging)
            if preview_html is None:
                await ctx.step_update(build_step["id"], status="failed", summary=_loc(self.locale, "Preview build failed.", "Build preview gagal."), error="index.html missing")
                await ctx.fail("build_failed", _loc(self.locale, "Preview build failed: index.html could not be bundled.", "Build preview gagal: index.html tidak dapat dibundel."))
                return
            size_kb = max(1, round(size_bytes / 1024, 1))
            build_summary = _loc(self.locale, f"Preview bundle built ({size_kb} KB).", f"Bundle preview siap ({size_kb} KB).")
            await ctx.step_update(build_step["id"], status="completed", summary=build_summary, files=["index.html"])
            await ctx.log(build_summary, level="success", scope="build", files=["index.html"])

        # 7. Propose the verified changes for approval.
        await self._propose_changes(plan_summary)

    async def run_chat_mode(self) -> None:
        ctx = self.ctx
        limitation = limitation_text(self.locale)
        await ctx.log(limitation, level="warning", scope="mode")
        await ctx.set_activity("reading_files", _loc(self.locale, "Reading project files…", "Membaca file project…"))
        read_step = await ctx.step_start(
            _loc(self.locale, "Read project files", "Membaca file project"),
            "reading_files",
            summary=_loc(self.locale, "Loading files from the workspace…", "Memuat file dari workspace…"),
        )
        await self._load_files()
        file_paths = sorted(self.original.keys())
        read_summary = _loc(self.locale, f"{len(file_paths)} files read from the project.", f"{len(file_paths)} file dibaca dari project.")
        await ctx.step_update(read_step["id"], status="completed", summary=read_summary, files=file_paths[:30])
        self.analysis = analyze_project(self.original, self.locale)
        await self._chat_generate_changeset(limited=True)

    # -- agent tools -----------------------------------------------------
    async def _chat_generate_changeset(self, *, limited: bool) -> None:
        ctx = self.ctx
        ctx.mode = "chat"
        activity_summary = _loc(
            self.locale,
            "Generating file changes in regular coding chat mode…",
            "Membuat usulan perubahan dalam mode chat coding biasa…",
        )
        await ctx.set_activity("editing_code", activity_summary)
        step = await ctx.step_start(
            _loc(self.locale, "Generate changes (coding chat mode)", "Membuat perubahan (mode chat coding)"),
            "editing_code",
            summary=activity_summary,
        )
        system = build_code_system_prompt(self.locale)
        user_prompt = build_code_user_prompt(
            locale=self.locale,
            project_name=self.project.name,
            files=build_context_files(self.original),
            active_path=None,
            prompt=ctx.prompt,
        )
        if limited:
            user_prompt += "\n\nIMPORTANT: Regular coding chat mode (no agent tools). Return ONLY the JSON file changes."
        try:
            text = await self.adapter.complete(self.config, system, [ProviderMessage(role="user", content=user_prompt)], max_tokens=8000)
            parsed = parse_completion_json(text)
            if not isinstance(parsed.get("changes"), list):
                raise ValueError("changes missing")
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001
            await ctx.step_update(step["id"], status="failed", summary=_loc(self.locale, "Model did not return valid file changes.", "Model tidak mengembalikan perubahan file yang valid."), error=type(exc).__name__)
            raise AgentToolError("code_assist_failed", _loc(self.locale, "The model did not return valid file changes. Try again.", "Model tidak mengembalikan perubahan file yang valid. Coba lagi.")) from exc

        explanation = parsed.get("explanation")
        explanation = explanation.strip()[:6000] if isinstance(explanation, str) and explanation.strip() else ""
        files_by_path = {f: c for f, c in self.original.items()}
        changes: list[dict[str, Any]] = []
        for raw in parsed.get("changes") or []:
            if not isinstance(raw, dict):
                continue
            try:
                path = normalize_project_path(str(raw.get("path") or ""))
            except AppError:
                await ctx.log(_loc(self.locale, f"Blocked a path outside the workspace: {raw.get('path')!r}", f"Path di luar workspace diblokir: {raw.get('path')!r}"), level="warning", scope="tool")
                continue
            action = str(raw.get("action") or "").lower()
            existing = files_by_path.get(path)
            if action == "delete":
                if existing is None:
                    continue
                changes.append({"path": path, "action": "delete", "previous_content": existing, "new_content": None})
                continue
            if action not in ("create", "update"):
                continue
            content = raw.get("content")
            if not isinstance(content, str):
                continue
            if len(content) > 500_000:
                content = content[:500_000]
            content = content.replace("\r\n", "\n")
            if existing is not None:
                if existing == content:
                    continue
                changes.append({"path": path, "action": "update", "previous_content": existing, "new_content": content})
            else:
                changes.append({"path": path, "action": "create", "previous_content": None, "new_content": content})
        # Deduplicate by path, keeping the last proposal.
        dedup: dict[str, dict[str, Any]] = {}
        for ch in changes:
            dedup[ch["path"]] = ch
        changes = list(dedup.values())
        if not changes:
            summary = explanation or _loc(self.locale, "No file changes were needed.", "Tidak ada perubahan file yang diperlukan.")
            await ctx.step_update(step["id"], status="completed", summary=summary)
            await ctx.finish_completed(summary)
            return
        cs_id = await self._create_changeset(changes, explanation or _loc(self.locale, "Coding chat proposal", "Usulan chat coding"))
        for ch in changes:
            adds, dels = line_diff_counts(ch["previous_content"], ch["new_content"])
            ctx.upsert_file(ch["path"], ch["action"], adds, dels)
        ctx.requires_approval = any(ch["action"] == "delete" for ch in changes)
        ctx.changeset_id = cs_id
        summary = _loc(self.locale, f"{len(changes)} files ready for review and apply.", f"{len(changes)} file siap direview dan diterapkan.")
        await ctx.step_update(step["id"], status="completed", summary=summary, files=[ch["path"] for ch in changes])
        await ctx.log(summary, level="success", scope="tool", files=[ch["path"] for ch in changes])
        await ctx.finish_waiting_approval(
            summary,
            changeset_id=cs_id,
            requires_approval=ctx.requires_approval,
            files=[ch["path"] for ch in changes],
        )

    async def _execute_operation(self, op: dict[str, str], *, repair: bool, errors: list[str] | None = None) -> dict[str, Any] | None:
        path = op["path"]
        action = op["action"]
        if action == "delete":
            if path not in self.staging:
                return None
            previous = self.staging.pop(path)
            _, deletions = line_diff_counts(previous, None)
            self.touched[path] = {"path": path, "action": "delete", "additions": 0, "deletions": max(1, deletions)}
            self.ctx.requires_approval = True
            step = await self.ctx.step_start(
                _loc(self.locale, f"Waiting for approval: delete {path}", f"Menunggu persetujuan: hapus {path}"),
                "editing_code",
                files=[path],
                summary=_loc(self.locale, "Deleting an existing file requires your approval.", "Penghapusan file yang ada memerlukan persetujuanmu."),
                status="pending",
                requires_approval=True,
            )
            await self.ctx.log(
                _loc(self.locale, f"Deletion of {path} is scheduled and requires user approval.", f"Penghapusan {path} dijadwalkan dan memerlukan persetujuan user."),
                level="warning",
                scope="tool",
                files=[path],
            )
            _ = step
            return None
        return await self._write_file_operation(
            path=path,
            action=action,
            instruction=op.get("instruction") or "",
            repair=repair,
            errors=errors,
        )

    async def _write_file_operation(
        self,
        *,
        path: str,
        action: str,
        instruction: str,
        repair: bool,
        errors: list[str] | None,
    ) -> dict[str, Any] | None:
        ctx = self.ctx
        action = "create" if path not in self.original else "update"
        activity = "creating_files" if action == "create" else "editing_code"
        active_summary = (
            _loc(self.locale, f"Creating {path}…", f"Membuat {path}…")
            if action == "create"
            else _loc(self.locale, f"Editing {path}…", f"Mengedit {path}…")
        )
        await ctx.set_activity(activity, active_summary, files=[path])
        step = await ctx.step_start(
            _loc(self.locale, f"Create {path}", f"Membuat {path}") if action == "create" else _loc(self.locale, f"Edit {path}", f"Mengedit {path}"),
            activity,
            files=[path],
            summary=active_summary,
        )
        system = build_agent_file_system_prompt(self.locale)
        user_prompt = build_agent_file_user_prompt(
            path=path,
            action=action,
            instruction=instruction,
            existing_content=self.staging.get(path),
            repair=repair,
            user_request=ctx.prompt,
            project_name=self.project.name,
            errors=errors,
        )
        raw_text = ""
        try:
            if self.config.has("streaming"):
                buffer = ""
                last_emit = time.monotonic()
                async for delta in self.adapter.stream_chat(
                    self.config, system, [ProviderMessage(role="user", content=user_prompt)], max_tokens=6000
                ):
                    if not delta:
                        continue
                    raw_text += delta
                    buffer += delta
                    now = time.monotonic()
                    if len(buffer) >= 80 or (now - last_emit) >= 0.04:
                        await ctx.emit_delta(path, action, buffer, activity, active_summary)
                        buffer = ""
                        last_emit = now
                if buffer:
                    await ctx.emit_delta(path, action, buffer, activity, active_summary)
            else:
                raw_text = await self.adapter.complete(
                    self.config, system, [ProviderMessage(role="user", content=user_prompt)], max_tokens=6000
                )
                if raw_text:
                    await ctx.emit_delta(path, action, raw_text, activity, active_summary)
        except ProviderError:
            raise
        content = clean_generated_file(raw_text)
        if not content.strip():
            await ctx.step_update(step["id"], status="failed", summary=_loc(self.locale, f"Model returned an empty file for {path}.", f"Model mengembalikan file kosong untuk {path}."), error="empty_file")
            raise AgentToolError("empty_generation", _loc(self.locale, f"The model returned no content for {path}.", f"Model tidak mengembalikan isi untuk {path}."))
        if len(content.encode("utf-8")) > MAX_FILE_BYTES:
            await ctx.step_update(step["id"], status="failed", summary=_loc(self.locale, f"{path} is too large.", f"{path} terlalu besar."), error="file_too_large")
            raise AgentToolError("file_too_large", _loc(self.locale, f"{path} exceeds the maximum file size.", f"{path} melebihi batas ukuran file."))
        previous = self.staging.get(path)
        if action == "update" and previous == content:
            summary = _loc(self.locale, f"No changes were needed for {path}.", f"Tidak ada perubahan yang diperlukan pada {path}.")
            await ctx.step_update(step["id"], status="completed", summary=summary, files=[path])
            await ctx.log(summary, level="info", scope="tool", files=[path])
            return None
        additions, deletions = line_diff_counts(previous, content)
        self.staging[path] = content
        file_info = {"path": path, "action": action, "additions": additions, "deletions": deletions}
        self.touched[path] = file_info
        ctx.upsert_file(path, action, additions, deletions)
        summary = (
            _loc(self.locale, f"{path} created (+{additions} −{deletions}).", f"{path} dibuat (+{additions} −{deletions}).")
            if action == "create"
            else _loc(self.locale, f"{path} updated (+{additions} −{deletions}).", f"{path} diperbarui (+{additions} −{deletions}).")
        )
        await ctx.step_update(step["id"], status="completed", summary=summary, files=[path])
        await ctx.log(summary, level="success", scope="tool", files=[path])
        return file_info

    async def _test_and_repair_loop(self, strategy: str) -> bool:
        ctx = self.ctx
        while True:
            ctx.iterations += 1
            is_python = strategy == "python"
            if is_python:
                test_files = [self.analysis.get("python_entry") or "main.py"]
            else:
                test_files = sorted(p for p in self.staging if p.lower().endswith((".html", ".htm", ".js", ".mjs", ".cjs")))
            await ctx.set_activity(
                "testing",
                _loc(self.locale, f"Running tests (attempt {ctx.iterations}/{ctx.max_iterations})…", f"Menjalankan pengujian (percobaan {ctx.iterations}/{ctx.max_iterations})…"),
                files=test_files,
            )
            test_step = await ctx.step_start(
                _loc(self.locale, "Run tests", "Menjalankan pengujian"),
                "testing",
                files=test_files,
                summary=_loc(self.locale, "Executing real checks…", "Menjalankan pemeriksaan nyata…"),
            )
            outcome = await run_tests(strategy, self.staging, self.analysis, self.locale)
            for entry in outcome.logs:
                await ctx.log(str(entry.get("message") or ""), level=str(entry.get("level") or "info"), scope=str(entry.get("scope") or "test"), files=list(entry.get("files") or []))
            if outcome.ok:
                await ctx.step_update(test_step["id"], status="completed", summary=outcome.summary, files=outcome.files)
                return True
            await ctx.step_update(
                test_step["id"],
                status="failed",
                summary=outcome.summary,
                error=(outcome.errors[0] if outcome.errors else outcome.summary)[:1200],
                files=outcome.files,
            )
            if ctx.iterations >= ctx.max_iterations:
                await ctx.log(
                    _loc(
                        self.locale,
                        f"Stopped after {ctx.iterations} test attempts (iteration limit reached).",
                        f"Dihentikan setelah {ctx.iterations} percobaan pengujian (batas iterasi tercapai).",
                    ),
                    level="error",
                    scope="test",
                )
                await ctx.fail(
                    "tests_failed",
                    _loc(
                        self.locale,
                        f"Tests are still failing after {ctx.iterations} attempts. No changes were proposed.",
                        f"Pengujian masih gagal setelah {ctx.iterations} percobaan. Tidak ada perubahan yang diusulkan.",
                    ),
                    failed_files=outcome.files,
                )
                return False

            # Debugging cycle based on the real test output.
            await ctx.set_activity(
                "debugging",
                _loc(self.locale, "Fixing errors from the test output…", "Memperbaiki error dari hasil pengujian…"),
                files=outcome.files,
            )
            debug_step = await ctx.step_start(
                _loc(self.locale, f"Fix errors (attempt {ctx.iterations})", f"Memperbaiki error (percobaan {ctx.iterations})"),
                "debugging",
                files=outcome.files,
                summary=_loc(self.locale, "Analyzing real errors and preparing a fix…", "Menganalisis error nyata dan menyiapkan perbaikan…"),
            )
            repair_ops, repair_summary = await self._request_repair(outcome, test_files)
            if not repair_ops:
                await ctx.step_update(debug_step["id"], status="failed", summary=_loc(self.locale, "Model could not propose a fix.", "Model tidak dapat mengusulkan perbaikan."), error="repair_failed")
                await ctx.fail(
                    "repair_failed",
                    _loc(self.locale, "Tests failed and the model could not propose a valid fix.", "Pengujian gagal dan model tidak dapat mengusulkan perbaikan yang valid."),
                    failed_files=outcome.files,
                )
                return False
            fixed_files: list[str] = []
            for rop in repair_ops:
                info = await self._write_file_operation(
                    path=rop["path"],
                    action=rop["action"],
                    instruction=rop["instruction"],
                    repair=True,
                    errors=outcome.errors,
                )
                if info:
                    fixed_files.append(info["path"])
                self.previous_operations.append(rop)
            if not fixed_files:
                await ctx.step_update(debug_step["id"], status="failed", summary=_loc(self.locale, "No files were changed by the fix attempt.", "Tidak ada file yang diubah pada percobaan perbaikan."), error="no_changes")
                await ctx.fail(
                    "repair_failed",
                    _loc(self.locale, "The fix attempt produced no file changes. No changes were proposed.", "Percobaan perbaikan tidak menghasilkan perubahan file. Tidak ada perubahan yang diusulkan."),
                    failed_files=outcome.files,
                )
                return False
            summary = repair_summary or _loc(self.locale, "Fix applied to staged files.", "Perbaikan diterapkan ke file staging.")
            await ctx.step_update(debug_step["id"], status="completed", summary=summary, files=fixed_files)
            await ctx.log(summary, level="success", scope="debug", files=fixed_files)

    async def _request_repair(self, outcome: TestOutcome, test_files: list[str]) -> tuple[list[dict[str, str]], str]:
        ctx = self.ctx
        payload_files = build_context_files(self.staging, budget=max(20000, self.settings.code_agent_context_budget // 2), per_file=14000)
        last_error: Exception | None = None
        for attempt in range(2):
            try:
                raw = await self.adapter.complete(
                    self.config,
                    build_agent_repair_system_prompt(self.locale),
                    [
                        ProviderMessage(
                            role="user",
                            content=build_agent_repair_user_prompt(
                                locale=self.locale,
                                user_request=ctx.prompt,
                                errors=outcome.errors,
                                test_output="\n".join(outcome.errors) + ("\n" + outcome.stdout + "\n" + outcome.stderr if (outcome.stdout or outcome.stderr) else ""),
                                files=payload_files,
                                previous_operations=self.previous_operations,
                                max_operations=min(3, self.settings.code_agent_max_operations),
                            ),
                        )
                    ],
                    max_tokens=1800,
                )
                parsed = extract_json_object(raw)
                summary, ops = validate_repair_plan(parsed, set(self.staging.keys()), min(3, self.settings.code_agent_max_operations))
                return ops, summary
            except Exception as exc:  # noqa: BLE001
                last_error = exc
                await ctx.log(
                    _loc(self.locale, f"Repair response was not valid JSON (attempt {attempt + 1}).", f"Respons perbaikan bukan JSON yang valid (percobaan {attempt + 1})."),
                    level="warning",
                    scope="debug",
                )
        _ = last_error, test_files
        return [], ""

    # -- changeset -------------------------------------------------------
    def _compute_changes(self) -> list[dict[str, Any]]:
        changes: list[dict[str, Any]] = []
        for path in sorted(set(self.original.keys()) | set(self.staging.keys())):
            before = self.original.get(path)
            after = self.staging.get(path)
            if before is None and after is not None:
                changes.append({"path": path, "action": "create", "previous_content": None, "new_content": after})
            elif before is not None and after is None:
                changes.append({"path": path, "action": "delete", "previous_content": before, "new_content": None})
            elif before != after and after is not None:
                changes.append({"path": path, "action": "update", "previous_content": before, "new_content": after})
        return changes

    async def _create_changeset(self, changes: list[dict[str, Any]], explanation: str) -> uuid.UUID:
        async with get_sessionmaker()() as db:
            try:
                config_uuid: uuid.UUID | None = uuid.UUID(self.config.id)
            except (ValueError, TypeError):
                config_uuid = None
            changeset = CodeChangeSet(
                project_id=self.project.id,
                user_id=self.ctx.user_id,
                prompt=self.ctx.prompt,
                explanation=explanation[:6000],
                status="proposed",
                model_config_id=config_uuid,
            )
            db.add(changeset)
            await db.flush()
            for ch in changes:
                db.add(
                    CodeChange(
                        changeset_id=changeset.id,
                        path=ch["path"],
                        action=ch["action"],
                        previous_content=ch["previous_content"],
                        new_content=ch["new_content"],
                        status="pending",
                    )
                )
            await db.commit()
            return changeset.id

    async def _propose_changes(self, plan_summary: str) -> None:
        ctx = self.ctx
        changes = self._compute_changes()
        if not changes:
            await ctx.finish_completed(
                _loc(self.locale, "No file changes were needed.", "Tidak ada perubahan file yang diperlukan.")
            )
            return
        cs_id = await self._create_changeset(changes, plan_summary or _loc(self.locale, "Agent proposal", "Usulan agent"))
        touched: list[dict[str, Any]] = []
        for ch in changes:
            adds, dels = line_diff_counts(ch["previous_content"], ch["new_content"])
            touched.append({"path": ch["path"], "action": ch["action"], "additions": adds, "deletions": dels})
        ctx.files = touched
        ctx.changeset_id = cs_id
        ctx.requires_approval = any(ch["action"] == "delete" for ch in changes)
        summary = _loc(
            self.locale,
            f"{len(changes)} files ready for review and apply." + (" Deletions need your approval." if ctx.requires_approval else ""),
            f"{len(changes)} file siap direview dan diterapkan." + (" Penghapusan file memerlukan persetujuanmu." if ctx.requires_approval else ""),
        )
        await ctx.finish_waiting_approval(
            summary,
            changeset_id=cs_id,
            requires_approval=ctx.requires_approval,
            files=[ch["path"] for ch in changes],
        )


class CodeAgentManager:
    def __init__(self) -> None:
        self._tasks: dict[str, asyncio.Task] = {}
        self._cancelling: set[str] = set()

    def start(self, run_id: uuid.UUID) -> None:
        key = str(run_id)
        if key in self._tasks and not self._tasks[key].done():
            return
        task = asyncio.create_task(self._run(run_id), name=f"code-agent-{key}")
        self._tasks[key] = task
        task.add_done_callback(lambda _t, k=key: self._tasks.pop(k, None))

    def cancel(self, run_id: uuid.UUID) -> bool:
        key = str(run_id)
        task = self._tasks.get(key)
        if task is None or task.done():
            return False
        if key in self._cancelling:
            return True
        self._cancelling.add(key)
        task.cancel()
        return True

    def is_running(self, run_id: uuid.UUID) -> bool:
        task = self._tasks.get(str(run_id))
        return bool(task is not None and not task.done())

    async def _run(self, run_id: uuid.UUID) -> None:
        key = str(run_id)
        ctx: AgentRunContext | None = None
        try:
            async with get_sessionmaker()() as db:
                run = await db.get(CodeAgentRun, run_id)
                if run is None:
                    return
                user = await db.get(User, run.user_id)
                project = await db.get(CodeProject, run.project_id)
                if user is None or project is None:
                    return
                locale = user.locale if user.locale in ("id", "en") else "id"
                ctx = AgentRunContext(run, locale)
                config_row: AIConfig | None = None
                if run.model_config_id is not None:
                    config_row = await db.get(AIConfig, run.model_config_id)
            await ctx.emit_queued()
            if config_row is None or config_row.user_id != ctx.user_id:
                await ctx.fail("ai_config_not_found", _loc(locale, "The AI configuration for this task is no longer available.", "Konfigurasi AI untuk tugas ini sudah tidak tersedia."))
                return
            if config_row.user_id != ctx.user_id:
                await ctx.fail("ai_config_not_found", _loc(locale, "The AI configuration for this task is no longer available.", "Konfigurasi AI untuk tugas ini sudah tidak tersedia."))
                return
            config = resolve_config(config_row)
            flow = _AgentFlow(ctx, project, config)
            if ctx.mode == "agent":
                await flow.run_agent_mode()
            else:
                await flow.run_chat_mode()
        except asyncio.CancelledError:
            if ctx is not None:
                try:
                    await ctx.cancel()
                except Exception:  # noqa: BLE001
                    logger.exception("Could not persist cancelled Code Agent run")
            else:
                await _mark_run_cancelled_without_ctx(run_id)
        except AgentToolError as exc:
            if ctx is not None:
                await ctx.fail(exc.code, exc.message)
        except ProviderError as exc:
            if ctx is not None:
                await ctx.fail(exc.code or "provider_error", exc.message)
        except AppError as exc:
            if ctx is not None:
                await ctx.fail(exc.code, exc.message)
        except AgentProtocolError as exc:
            if ctx is not None:
                await ctx.fail("agent_protocol_error", _loc(ctx.locale, "The model did not follow the coding agent protocol.", "Model tidak mengikuti protokol coding agent."))
            _ = exc
        except Exception as exc:  # noqa: BLE001
            logger.exception("Code Agent run failed unexpectedly: %s", type(exc).__name__)
            if ctx is not None:
                await ctx.fail("internal_error", _loc(ctx.locale, "The coding agent could not finish this task.", "Coding agent tidak dapat menyelesaikan tugas ini."))
        finally:
            self._cancelling.discard(key)
            self._tasks.pop(key, None)


async def _mark_run_cancelled_without_ctx(run_id: uuid.UUID) -> None:
    async with get_sessionmaker()() as db:
        run = await db.get(CodeAgentRun, run_id)
        if run is None:
            return
        if run.status in ("completed", "failed", "cancelled", "waiting_approval"):
            return
        run.status = "cancelled"
        run.activity = run.activity or "working"
        run.summary = "Tugas dihentikan oleh user."
        run.error = "cancelled"
        run.finished_at = utcnow()
        run.duration_ms = _ms(run.started_at, run.finished_at)
        await append_agent_event(db, run, kind="status", summary=run.summary, stage_status=None, data={"error": "cancelled"})
        await db.commit()


code_agent_manager = CodeAgentManager()


async def recover_stale_code_agent_runs() -> int:
    """Fail runs left queued/running by a previous server process so SSE never hangs forever."""
    recovered = 0
    try:
        async with get_sessionmaker()() as db:
            runs = list(
                (
                    await db.execute(select(CodeAgentRun).where(CodeAgentRun.status.in_(("queued", "running"))))
                ).scalars().all()
            )
            if not runs:
                return 0
            now = _now()
            now_iso = now.isoformat()
            for run in runs:
                user = await db.get(User, run.user_id)
                locale = user.locale if user is not None and user.locale in ("id", "en") else "en"
                steps = [dict(step) for step in (run.steps or [])]
                for step in steps:
                    if step.get("status") in ("pending", "running"):
                        step["status"] = "skipped"
                        step["summary"] = _loc(locale, "Interrupted because the server restarted.", "Terhenti karena server dimulai ulang.")
                        step["finished_at"] = now_iso
                run.steps = steps
                run.status = "failed"
                run.activity = run.activity or "working"
                run.error = "server_restarted"
                run.summary = _loc(
                    locale,
                    "Task interrupted because the server restarted. Retry to run it again.",
                    "Tugas terhenti karena server dimulai ulang. Coba lagi untuk menjalankannya kembali.",
                )
                run.finished_at = now
                run.duration_ms = _ms(run.started_at, now) if run.started_at else run.duration_ms
                await append_agent_event(
                    db,
                    run,
                    kind="status",
                    summary=run.summary,
                    activity=run.activity,
                    data={"error": "server_restarted"},
                    event_status="failed",
                )
                recovered += 1
            await db.commit()
    except Exception:  # noqa: BLE001
        logger.exception("Could not recover stale Code Agent runs")
    return recovered


def effective_agent_mode(config: ResolvedAIConfig) -> tuple[str, list[str]]:
    missing: list[str] = []
    if "agent_tools" not in config.capabilities:
        missing.append("agent_tools")
    if "code" not in config.capabilities:
        missing.append("code")
    return ("agent" if not missing else "chat"), missing
