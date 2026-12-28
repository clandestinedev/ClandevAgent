from __future__ import annotations

import asyncio
import hashlib
import json
import re
import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Query, Response, status
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.responses import StreamingResponse

from app.api.deps import get_current_user
from app.api.serializers import agent_event_out, agent_run_out, changeset_out, file_out
from app.core.config import get_settings
from app.core.errors import AppError, ProviderError, conflict, not_found
from app.db.models import (
    AIConfig,
    CodeAgentEvent,
    CodeAgentRun,
    CodeChange,
    CodeChangeSet,
    CodeProject,
    ProjectFile,
    StoredFile,
    User,
    utcnow,
)
from app.db.session import get_db, get_sessionmaker
from app.schemas import (
    ChangeSetApplyIn,
    CodeAgentRunCreateIn,
    CodeAgentRunOut,
    CodeAssistIn,
    CodeChangeSetOut,
    CodeProjectCreateIn,
    CodeProjectOut,
    CodeRunIn,
    ProjectFileCreateIn,
    ProjectFileOut,
    ProjectFileUpdateIn,
    RuntimeConfigOut,
    RuntimeResultOut,
    StoredFileOut,
)
from app.services.ai.base import ProviderMessage
from app.services.ai.factory import get_adapter, resolve_config
from app.services.code_agent import (
    append_agent_event,
    code_agent_manager,
    effective_agent_mode,
)
from app.services.code_agent_tools import SSE_CLOSING_STATUSES, build_preview_bundle, line_diff_counts, loc
from app.services.code_service import (
    TEMPLATES,
    build_zip,
    detect_language,
    normalize_project_path,
    parse_completion_json,
    run_project_in_sandbox,
    starter_files,
)
from app.services.prompts import build_code_system_prompt, build_code_user_prompt
from app.services.storage import get_storage

router = APIRouter(prefix="/code", tags=["code"])

MAX_PROMPT_TOTAL_CHARS = 90_000
MAX_PROMPT_FILE_CHARS = 25_000


def _locale(user: User) -> str:
    return user.locale if user.locale in ("id", "en") else "id"


async def _project_out(db: AsyncSession, project: CodeProject) -> CodeProjectOut:
    count = (
        await db.execute(select(func.count(ProjectFile.id)).where(ProjectFile.project_id == project.id))
    ).scalar_one()
    return CodeProjectOut(
        id=project.id,
        name=project.name,
        description=project.description,
        file_count=int(count),
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


async def _get_owned_project(db: AsyncSession, user: User, project_id: uuid.UUID) -> CodeProject:
    project = (
        await db.execute(select(CodeProject).where(CodeProject.id == project_id, CodeProject.user_id == user.id))
    ).scalar_one_or_none()
    if project is None:
        raise not_found("project_not_found", "Project not found.")
    return project


async def _project_files(db: AsyncSession, project: CodeProject) -> list[ProjectFile]:
    return list(
        (
            await db.execute(
                select(ProjectFile).where(ProjectFile.project_id == project.id).order_by(ProjectFile.path.asc())
            )
        ).scalars().all()
    )


async def _get_changeset_bundle(
    db: AsyncSession, user: User, changeset_id: uuid.UUID
) -> tuple[CodeChangeSet, CodeProject, list[CodeChange]]:
    changeset = (
        await db.execute(
            select(CodeChangeSet).where(CodeChangeSet.id == changeset_id, CodeChangeSet.user_id == user.id).with_for_update()
        )
    ).scalar_one_or_none()
    if changeset is None:
        raise not_found("changeset_not_found", "Change set not found.")
    project = await _get_owned_project(db, user, changeset.project_id)
    changes = list(
        (
            await db.execute(
                select(CodeChange).where(CodeChange.changeset_id == changeset.id).order_by(CodeChange.path.asc())
            )
        ).scalars().all()
    )
    return changeset, project, changes


async def _changeset_payload(
    db: AsyncSession,
    changeset: CodeChangeSet,
    changes: list[CodeChange],
    *,
    agent_run_id: uuid.UUID | None = None,
) -> dict:
    if agent_run_id is None:
        agent_run_id = (
            await db.execute(
                select(CodeAgentRun.id).where(CodeAgentRun.changeset_id == changeset.id).order_by(CodeAgentRun.created_at.desc()).limit(1)
            )
        ).scalar_one_or_none()
    return changeset_out(changeset, changes, agent_run_id=agent_run_id)


async def _finalize_agent_runs(
    db: AsyncSession,
    user: User,
    changeset: CodeChangeSet,
    project: CodeProject,
    changes: list[CodeChange],
    *,
    action: str,
) -> None:
    """Reflect apply/reject/undo decisions in linked Code Agent runs and append events."""
    runs = list(
        (
            await db.execute(
                select(CodeAgentRun)
                .where(CodeAgentRun.changeset_id == changeset.id, CodeAgentRun.user_id == user.id)
                .order_by(CodeAgentRun.created_at.asc())
            )
        ).scalars().all()
    )
    if not runs:
        return
    now = utcnow()
    now_iso = now.isoformat()
    lang = _locale(user)
    paths = [c.path for c in changes]

    def _duration(run: CodeAgentRun) -> int | None:
        if run.started_at is None:
            return run.duration_ms
        try:
            return max(0, int((now - run.started_at).total_seconds() * 1000))
        except Exception:
            return run.duration_ms

    project_files_rows = list(
        (await db.execute(select(ProjectFile).where(ProjectFile.project_id == project.id))).scalars().all()
    )
    staging = {row.path: row.content for row in project_files_rows}
    has_preview = "index.html" in staging
    preview_html, preview_size = build_preview_bundle(staging) if has_preview else (None, 0)

    for run in runs:
        if action == "apply":
            if run.status != "waiting_approval":
                continue
            steps = [dict(step) for step in (run.steps or [])]
            for step in steps:
                if step.get("status") == "pending" and step.get("requires_approval"):
                    step["status"] = "completed"
                    step["summary"] = loc(lang, "Deleted after user approval.", "Dihapus setelah persetujuan user.")
                    step["finished_at"] = now_iso
            run.steps = steps
            if has_preview and preview_html is not None:
                run.activity = "updating_preview"
                await append_agent_event(
                    db,
                    run,
                    kind="status",
                    summary=loc(lang, "Applying changes and updating the live preview…", "Menerapkan perubahan dan memperbarui live preview…"),
                    activity="updating_preview",
                    stage_status="running",
                    files=paths,
                    event_status="running",
                    data={"changeset_id": str(changeset.id)},
                )
                run.logs = list(run.logs or []) + [
                    {
                        "ts": now_iso,
                        "level": "success",
                        "scope": "preview",
                        "message": loc(
                            lang,
                            f"Live preview bundle updated ({max(1, round(preview_size / 1024, 1))} KB); local CSS/JS inlined.",
                            f"Bundle live preview diperbarui ({max(1, round(preview_size / 1024, 1))} KB); CSS/JS lokal digabung.",
                        ),
                        "files": ["index.html"],
                    }
                ]
                run.summary = loc(lang, f"{len(changes)} files applied and live preview updated.", f"{len(changes)} file diterapkan dan live preview diperbarui.")
                run.status = "completed"
                run.error = None
                run.finished_at = now
                run.duration_ms = _duration(run)
                await append_agent_event(
                    db,
                    run,
                    kind="status",
                    summary=run.summary,
                    activity="updating_preview",
                    stage_status="completed",
                    files=paths,
                    event_status="completed",
                    data={"changeset_id": str(changeset.id), "preview_updated": True},
                )
            else:
                run.summary = loc(lang, f"{len(changes)} files applied.", f"{len(changes)} file diterapkan.")
                run.status = "completed"
                run.error = None
                run.finished_at = now
                run.duration_ms = _duration(run)
                await append_agent_event(
                    db,
                    run,
                    kind="status",
                    summary=run.summary,
                    activity=run.activity,
                    stage_status="completed",
                    files=paths,
                    event_status="completed",
                    data={"changeset_id": str(changeset.id), "preview_updated": False},
                )
        elif action == "reject":
            if run.status != "waiting_approval":
                continue
            steps = [dict(step) for step in (run.steps or [])]
            for step in steps:
                if step.get("status") == "pending":
                    step["status"] = "skipped"
                    step["summary"] = loc(lang, "Rejected by user.", "Ditolak oleh user.")
                    step["finished_at"] = now_iso
            run.steps = steps
            run.status = "completed"
            run.error = None
            run.finished_at = now
            run.duration_ms = _duration(run)
            run.summary = loc(lang, "Changes rejected by user. No files were modified.", "Perubahan ditolak oleh user. Tidak ada file yang diubah.")
            await append_agent_event(
                db,
                run,
                kind="status",
                summary=run.summary,
                activity=run.activity,
                stage_status="completed",
                files=paths,
                event_status="completed",
                data={"changeset_id": str(changeset.id), "rejected": True},
            )
        elif action == "undo":
            if run.status != "completed":
                continue
            run.summary = loc(lang, "Changes undone by user; workspace restored.", "Perubahan dibatalkan oleh user; workspace dikembalikan.")
            if has_preview and preview_html is not None:
                run.activity = "updating_preview"
                run.summary = loc(lang, "Changes undone and live preview restored.", "Perubahan dibatalkan dan live preview dikembalikan.")
            await append_agent_event(
                db,
                run,
                kind="status",
                summary=run.summary,
                activity=run.activity,
                stage_status="completed",
                files=paths,
                event_status="completed",
                data={"changeset_id": str(changeset.id), "undone": True, "preview_updated": bool(has_preview and preview_html)},
            )


@router.get("/templates")
async def list_project_templates(user: User = Depends(get_current_user)) -> list[dict]:
    return [
        {**{k: v for k, v in item.items() if k != "files"}, "paths": ["README.md", *item["files"]]}
        for item in TEMPLATES
    ]


@router.get("/projects", response_model=list[CodeProjectOut])
async def list_projects(
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[CodeProjectOut]:
    projects = (
        await db.execute(
            select(CodeProject).where(CodeProject.user_id == user.id).order_by(CodeProject.updated_at.desc())
        )
    ).scalars().all()
    counts_rows = (
        await db.execute(
            select(ProjectFile.project_id, func.count(ProjectFile.id))
            .where(ProjectFile.user_id == user.id)
            .group_by(ProjectFile.project_id)
        )
    ).all()
    counts = {row[0]: int(row[1]) for row in counts_rows}
    return [
        CodeProjectOut(
            id=p.id,
            name=p.name,
            description=p.description,
            file_count=counts.get(p.id, 0),
            created_at=p.created_at,
            updated_at=p.updated_at,
        )
        for p in projects
    ]


@router.post("/projects", response_model=CodeProjectOut, status_code=status.HTTP_201_CREATED)
async def create_project(
    body: CodeProjectCreateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeProjectOut:
    project = CodeProject(user_id=user.id, name=body.name[:160], description=body.description.strip()[:2000])
    db.add(project)
    await db.flush()
    files = []
    for path, content in starter_files(body.name, body.description.strip(), body.template):
        path = normalize_project_path(path)
        files.append(ProjectFile(project_id=project.id, user_id=user.id, path=path, content=content, language=detect_language(path)))
    db.add_all(files)
    await db.commit()
    await db.refresh(project)
    return await _project_out(db, project)


@router.get("/projects/{project_id}", response_model=CodeProjectOut)
async def get_project(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeProjectOut:
    project = await _get_owned_project(db, user, project_id)
    return await _project_out(db, project)


@router.delete("/projects/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    project = await _get_owned_project(db, user, project_id)
    await db.delete(project)
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.get("/projects/{project_id}/files", response_model=list[ProjectFileOut])
async def list_files(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[ProjectFileOut]:
    project = await _get_owned_project(db, user, project_id)
    files = await _project_files(db, project)
    return [ProjectFileOut.model_validate(f) for f in files]


@router.post("/projects/{project_id}/files", response_model=ProjectFileOut, status_code=status.HTTP_201_CREATED)
async def create_file(
    project_id: uuid.UUID,
    body: ProjectFileCreateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ProjectFileOut:
    project = await _get_owned_project(db, user, project_id)
    path = normalize_project_path(body.path)
    existing = (
        await db.execute(select(ProjectFile).where(ProjectFile.project_id == project.id, ProjectFile.path == path))
    ).scalar_one_or_none()
    if existing is not None:
        raise conflict("file_exists", "A file with that path already exists.")
    content = body.content
    if not content:
        defaults = {
            "html": "<!doctype html>\n<html lang=\"en\">\n  <head>\n    <meta charset=\"utf-8\" />\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\" />\n    <title>New page</title>\n  </head>\n  <body>\n    <h1>Hello, world.</h1>\n  </body>\n</html>\n",
            "css": ":root {\n  color-scheme: dark;\n}\n",
            "javascript": "// New script\n",
            "python": "# New Python file\n",
            "markdown": "# New document\n",
        }
        content = defaults.get(detect_language(path), "")
    file = ProjectFile(
        project_id=project.id,
        user_id=user.id,
        path=path,
        content=content,
        language=detect_language(path),
    )
    project.updated_at = utcnow()
    db.add(file)
    await db.commit()
    await db.refresh(file)
    return ProjectFileOut.model_validate(file)


@router.put("/projects/{project_id}/files/{file_id}", response_model=ProjectFileOut)
async def update_file(
    project_id: uuid.UUID,
    file_id: uuid.UUID,
    body: ProjectFileUpdateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> ProjectFileOut:
    project = await _get_owned_project(db, user, project_id)
    file = (
        await db.execute(
            select(ProjectFile).with_for_update().where(
                ProjectFile.id == file_id, ProjectFile.project_id == project.id, ProjectFile.user_id == user.id
            )
        )
    ).scalar_one_or_none()
    if file is None:
        raise not_found("file_not_found", "File not found.")
    if body.expected_revision and file.updated_at != body.expected_revision:
        raise conflict("stale_file", "This file changed elsewhere.")
    if body.path is not None:
        path = normalize_project_path(body.path)
        if any(f.id != file.id and f.path == path for f in await _project_files(db, project)):
            raise conflict("file_exists", "Choose another path.")
        file.path = path
    file.content = body.content
    file.language = detect_language(file.path)
    file.updated_at = utcnow()
    project.updated_at = utcnow()
    await db.commit()
    await db.refresh(file)
    return ProjectFileOut.model_validate(file)


@router.delete("/projects/{project_id}/files/{file_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_file(
    project_id: uuid.UUID,
    file_id: uuid.UUID,
    expected_revision: datetime | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> Response:
    project = await _get_owned_project(db, user, project_id)
    file = (
        await db.execute(
            select(ProjectFile).with_for_update().where(
                ProjectFile.id == file_id, ProjectFile.project_id == project.id, ProjectFile.user_id == user.id
            )
        )
    ).scalar_one_or_none()
    if file is None:
        raise not_found("file_not_found", "File not found.")
    if expected_revision and file.updated_at != expected_revision:
        raise conflict("stale_file", "This file changed elsewhere.")
    await db.delete(file)
    project.updated_at = utcnow()
    await db.commit()
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/projects/{project_id}/assist", response_model=CodeChangeSetOut)
async def assist_project(
    project_id: uuid.UUID,
    body: CodeAssistIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeChangeSetOut:
    project = await _get_owned_project(db, user, project_id)
    config_row = (
        await db.execute(select(AIConfig).where(AIConfig.id == body.model_config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config_row is None:
        raise AppError(400, "ai_config_not_found", "Choose an AI model for the assistant first.")
    config = resolve_config(config_row)
    files = await _project_files(db, project)

    context_files: list[dict[str, str]] = []
    total = 0
    for file in files:
        content = file.content
        if len(content) > MAX_PROMPT_FILE_CHARS:
            content = content[:MAX_PROMPT_FILE_CHARS] + "\n…[file truncated for context]"
        if total + len(content) > MAX_PROMPT_TOTAL_CHARS:
            context_files.append({"path": file.path, "content": "[omitted: context limit reached]"})
            continue
        total += len(content)
        context_files.append({"path": file.path, "content": content})

    active_path = None
    if body.active_path:
        try:
            active_path = normalize_project_path(body.active_path)
        except AppError:
            active_path = None
    system = build_code_system_prompt(_locale(user))
    user_prompt = build_code_user_prompt(
        locale=_locale(user),
        project_name=project.name,
        files=context_files,
        active_path=active_path,
        prompt=body.prompt.strip(),
    )
    adapter = get_adapter(config.provider)
    parsed: dict | None = None
    last_error: Exception | None = None
    for attempt in range(2):
        try:
            text = await adapter.complete(
                config,
                system,
                [
                    ProviderMessage(
                        role="user",
                        content=user_prompt + ("\n\nIMPORTANT: Return ONLY valid JSON matching the schema." if attempt else ""),
                    )
                ],
                max_tokens=8000,
            )
            parsed = parse_completion_json(text)
            if isinstance(parsed.get("changes"), list):
                break
            parsed = None
            last_error = ValueError("changes missing")
        except ProviderError:
            raise
        except Exception as exc:  # noqa: BLE001
            last_error = exc
            parsed = None
    if parsed is None:
        raise AppError(502, "code_assist_failed", "The assistant did not return valid file changes. Try again.")

    explanation = parsed.get("explanation")
    explanation = str(explanation).strip()[:6000] if isinstance(explanation, str) else ""
    files_by_path = {f.path: f for f in files}
    proposed: dict[str, dict] = {}
    for raw in parsed.get("changes") or []:
        if not isinstance(raw, dict):
            continue
        try:
            path = normalize_project_path(str(raw.get("path") or ""))
        except AppError:
            continue
        action = str(raw.get("action") or "").lower()
        existing = files_by_path.get(path)
        if action == "delete":
            if existing is None:
                continue
            proposed[path] = {
                "path": path,
                "action": "delete",
                "previous_content": existing.content,
                "new_content": None,
            }
            continue
        if action not in ("create", "update"):
            continue
        content = raw.get("content")
        if not isinstance(content, str):
            continue
        if len(content) > 500_000:
            content = content[:500_000]
        if existing is not None:
            if existing.content == content:
                continue
            proposed[path] = {
                "path": path,
                "action": "update",
                "previous_content": existing.content,
                "new_content": content,
            }
        else:
            proposed[path] = {
                "path": path,
                "action": "create",
                "previous_content": None,
                "new_content": content,
            }

    changeset = CodeChangeSet(
        project_id=project.id,
        user_id=user.id,
        prompt=body.prompt.strip(),
        explanation=explanation,
        status="proposed",
        model_config_id=config_row.id,
    )
    db.add(changeset)
    await db.flush()
    changes: list[CodeChange] = []
    for path in sorted(proposed.keys()):
        item = proposed[path]
        change = CodeChange(
            changeset_id=changeset.id,
            path=item["path"],
            action=item["action"],
            previous_content=item["previous_content"],
            new_content=item["new_content"],
            status="pending",
        )
        db.add(change)
        changes.append(change)
    await db.commit()
    await db.refresh(changeset)
    for change in changes:
        await db.refresh(change)
    return CodeChangeSetOut(**await _changeset_payload(db, changeset, changes))


@router.get("/projects/{project_id}/changesets", response_model=list[CodeChangeSetOut])
async def list_changesets(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[CodeChangeSetOut]:
    project = await _get_owned_project(db, user, project_id)
    changesets = (
        await db.execute(
            select(CodeChangeSet)
            .where(CodeChangeSet.project_id == project.id, CodeChangeSet.user_id == user.id)
            .order_by(CodeChangeSet.created_at.desc())
            .limit(20)
        )
    ).scalars().all()
    out: list[CodeChangeSetOut] = []
    for changeset in changesets:
        changes = list(
            (
                await db.execute(
                    select(CodeChange).where(CodeChange.changeset_id == changeset.id).order_by(CodeChange.path.asc())
                )
            ).scalars().all()
        )
        out.append(CodeChangeSetOut(**await _changeset_payload(db, changeset, changes)))
    return out


@router.post("/changesets/{changeset_id}/apply", response_model=CodeChangeSetOut)
async def apply_changeset(
    changeset_id: uuid.UUID,
    body: ChangeSetApplyIn | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeChangeSetOut:
    changeset, project, changes = await _get_changeset_bundle(db, user, changeset_id)
    if changeset.status != "proposed":
        raise conflict("invalid_changeset_state", "This change set has already been handled.")
    destructive = [c.path for c in changes if c.action == "delete"]
    approved = bool(body and body.approve_destructive)
    if destructive and not approved:
        raise AppError(
            409,
            "approval_required",
            "User approval is required before deleting files.",
            detail={"files": destructive},
        )
    now = utcnow()
    for change in changes:
        existing = (
            await db.execute(
                select(ProjectFile).with_for_update().where(ProjectFile.project_id == project.id, ProjectFile.path == change.path)
            )
        ).scalar_one_or_none()
        if (existing.content if existing else None) != change.previous_content:
            raise conflict("invalid_changeset_state", "The file has changed since review.")
        if change.action == "delete":
            if existing is not None:
                await db.delete(existing)
            change.status = "applied"
            continue
        if existing is None:
            db.add(
                ProjectFile(
                    project_id=project.id,
                    user_id=user.id,
                    path=change.path,
                    content=change.new_content or "",
                    language=detect_language(change.path),
                )
            )
        else:
            existing.content = change.new_content or ""
            existing.language = detect_language(existing.path)
            existing.updated_at = now
        change.status = "applied"
    changeset.status = "applied"
    changeset.applied_at = now
    project.updated_at = now
    await db.flush()
    await _finalize_agent_runs(db, user, changeset, project, changes, action="apply")
    await db.commit()
    await db.refresh(changeset)
    for change in changes:
        await db.refresh(change)
    return CodeChangeSetOut(**await _changeset_payload(db, changeset, changes))


@router.post("/changesets/{changeset_id}/reject", response_model=CodeChangeSetOut)
async def reject_changeset(
    changeset_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeChangeSetOut:
    changeset, project, changes = await _get_changeset_bundle(db, user, changeset_id)
    if changeset.status != "proposed":
        raise conflict("invalid_changeset_state", "This change set has already been handled.")
    changeset.status = "rejected"
    for change in changes:
        change.status = "rejected"
    await _finalize_agent_runs(db, user, changeset, project, changes, action="reject")
    await db.commit()
    await db.refresh(changeset)
    for change in changes:
        await db.refresh(change)
    return CodeChangeSetOut(**await _changeset_payload(db, changeset, changes))


@router.post("/changesets/{changeset_id}/undo", response_model=CodeChangeSetOut)
async def undo_changeset(
    changeset_id: uuid.UUID,
    body: dict[str, uuid.UUID] | None = None,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeChangeSetOut:
    changeset, project, changes = await _get_changeset_bundle(db, user, changeset_id)
    if changeset.status != "applied":
        raise conflict("invalid_changeset_state", "Only applied change sets can be undone.")
    target = (body or {}).get("change_id")
    selected = [c for c in changes if c.status == "applied" and (not target or c.id == target)]
    if not selected:
        raise conflict("invalid_changeset_state", "No applied changes selected.")
    now = utcnow()
    for change in selected:
        existing = (
            await db.execute(
                select(ProjectFile).with_for_update().where(ProjectFile.project_id == project.id, ProjectFile.path == change.path)
            )
        ).scalar_one_or_none()
        if (existing.content if existing else None) != change.new_content:
            raise conflict("invalid_changeset_state", "The file has changed since application.")
        if change.previous_content is None:
            if existing is not None:
                await db.delete(existing)
        elif existing is None:
            db.add(
                ProjectFile(
                    project_id=project.id,
                    user_id=user.id,
                    path=change.path,
                    content=change.previous_content,
                    language=detect_language(change.path),
                )
            )
        else:
            existing.content = change.previous_content
            existing.language = detect_language(existing.path)
            existing.updated_at = now
        change.status = "reverted"
    changeset.status = "applied" if any(c.status == "applied" for c in changes) else "undone"
    changeset.undone_at = now
    project.updated_at = now
    await db.flush()
    await _finalize_agent_runs(db, user, changeset, project, changes, action="undo")
    await db.commit()
    await db.refresh(changeset)
    for change in changes:
        await db.refresh(change)
    return CodeChangeSetOut(**await _changeset_payload(db, changeset, changes))


# ---------------------------------------------------------------------------
# Code Agent activity system (event-driven)
# ---------------------------------------------------------------------------


async def _get_owned_agent_run(db: AsyncSession, user: User, run_id: uuid.UUID) -> CodeAgentRun:
    run = (
        await db.execute(select(CodeAgentRun).where(CodeAgentRun.id == run_id, CodeAgentRun.user_id == user.id))
    ).scalar_one_or_none()
    if run is None:
        raise not_found("agent_run_not_found", "Code agent task not found.")
    return run


def _agent_run_out(run: CodeAgentRun) -> CodeAgentRunOut:
    return CodeAgentRunOut(**agent_run_out(run))


async def _fresh_run_out(run_id: uuid.UUID) -> CodeAgentRunOut | None:
    async with get_sessionmaker()() as session:
        fresh = await session.get(CodeAgentRun, run_id)
        return _agent_run_out(fresh) if fresh is not None else None


def _sse_activity(payload: dict) -> str:
    return "event: activity\n" + "data: " + json.dumps(payload, ensure_ascii=False, default=str) + "\n\n"


@router.post("/projects/{project_id}/agent/runs", response_model=CodeAgentRunOut, status_code=status.HTTP_201_CREATED)
async def create_agent_run(
    project_id: uuid.UUID,
    body: CodeAgentRunCreateIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeAgentRunOut:
    project = await _get_owned_project(db, user, project_id)
    config_row = (
        await db.execute(select(AIConfig).where(AIConfig.id == body.model_config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config_row is None:
        raise AppError(400, "ai_config_not_found", "Choose an AI model for the agent first.")
    resolved = resolve_config(config_row)
    mode, _missing = effective_agent_mode(resolved)
    lang = _locale(user)
    settings = get_settings()
    run = CodeAgentRun(
        project_id=project.id,
        user_id=user.id,
        model_config_id=config_row.id,
        mode=mode,
        prompt=body.prompt.strip(),
        status="queued",
        activity=None,
        summary=loc(lang, "Queued for the coding agent.", "Masuk antrean coding agent."),
        steps=[],
        logs=[],
        files=[],
        iterations=0,
        max_iterations=body.max_iterations or settings.code_agent_max_iterations,
        last_event_seq=0,
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)
    code_agent_manager.start(run.id)
    return _agent_run_out(run)


@router.get("/projects/{project_id}/agent/runs", response_model=list[CodeAgentRunOut])
async def list_agent_runs(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> list[CodeAgentRunOut]:
    project = await _get_owned_project(db, user, project_id)
    runs = list(
        (
            await db.execute(
                select(CodeAgentRun)
                .where(CodeAgentRun.project_id == project.id, CodeAgentRun.user_id == user.id)
                .order_by(CodeAgentRun.created_at.desc())
                .limit(20)
            )
        ).scalars().all()
    )
    return [_agent_run_out(run) for run in runs]


@router.get("/agent/runs/{run_id}", response_model=CodeAgentRunOut)
async def get_agent_run(
    run_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeAgentRunOut:
    run = await _get_owned_agent_run(db, user, run_id)
    return _agent_run_out(run)


@router.get("/agent/runs/{run_id}/events")
async def stream_agent_run_events(
    run_id: uuid.UUID,
    after_seq: int = Query(default=0, ge=0),
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    await _get_owned_agent_run(db, user, run_id)

    async def event_stream():
        last = max(0, after_seq)
        while True:
            async with get_sessionmaker()() as session:
                rows = list(
                    (
                        await session.execute(
                            select(CodeAgentEvent)
                            .where(CodeAgentEvent.run_id == run_id, CodeAgentEvent.seq > last)
                            .order_by(CodeAgentEvent.seq.asc())
                            .limit(200)
                        )
                    ).scalars().all()
                )
                state = await session.get(CodeAgentRun, run_id)
            if rows:
                for ev in rows:
                    last = ev.seq
                    yield _sse_activity(jsonable_encoder(agent_event_out(ev, task_id=run_id)))
                continue
            if state is None:
                break
            if state.status in SSE_CLOSING_STATUSES and last >= int(state.last_event_seq or 0):
                end_payload = {
                    "run_id": str(run_id),
                    "task_id": str(run_id),
                    "status": state.status,
                    "last_seq": int(state.last_event_seq or 0),
                    "timestamp": datetime.now(timezone.utc).isoformat(),
                }
                yield "event: end\ndata: " + json.dumps(end_payload, ensure_ascii=False) + "\n\n"
                break
            await asyncio.sleep(0.1)

    return StreamingResponse(
        event_stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "Connection": "keep-alive"},
    )


@router.post("/agent/runs/{run_id}/cancel", response_model=CodeAgentRunOut)
async def cancel_agent_run(
    run_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeAgentRunOut:
    run = await _get_owned_agent_run(db, user, run_id)
    lang = _locale(user)
    if run.status in ("queued", "running"):
        had_worker = code_agent_manager.cancel(run_id)
        status_now = run.status
        if had_worker:
            for _ in range(40):
                await asyncio.sleep(0.05)
                async with get_sessionmaker()() as session:
                    fresh = await session.get(CodeAgentRun, run_id)
                    status_now = fresh.status if fresh is not None else "cancelled"
                if status_now in ("cancelled", "failed", "completed", "waiting_approval"):
                    break
        if status_now in ("queued", "running"):
            # No live worker (e.g. server restarted) → finalize cancellation directly.
            now = utcnow()
            now_iso = now.isoformat()
            steps = [dict(step) for step in (run.steps or [])]
            for step in steps:
                if step.get("status") in ("pending", "running"):
                    step["status"] = "skipped"
                    step["summary"] = loc(lang, "Stopped by user.", "Dihentikan oleh user.")
                    step["finished_at"] = now_iso
            run.steps = steps
            run.status = "cancelled"
            run.activity = run.activity or "working"
            run.error = "cancelled"
            run.summary = loc(lang, "Task stopped by user.", "Tugas dihentikan oleh user.")
            run.finished_at = now
            run.duration_ms = max(0, int((now - run.started_at).total_seconds() * 1000)) if run.started_at else run.duration_ms
            await append_agent_event(db, run, kind="status", summary=run.summary, activity=run.activity, data={"error": "cancelled"}, event_status="cancelled")
            await db.commit()
        fresh_out = await _fresh_run_out(run_id)
        if fresh_out is not None:
            return fresh_out
        raise not_found("agent_run_not_found", "Code agent task not found.")
    if run.status == "waiting_approval":
        now = utcnow()
        now_iso = now.isoformat()
        if run.changeset_id is not None:
            changeset = await db.get(CodeChangeSet, run.changeset_id)
            if changeset is not None and changeset.status == "proposed":
                changeset.status = "rejected"
                changes = list((await db.execute(select(CodeChange).where(CodeChange.changeset_id == changeset.id))).scalars().all())
                for change in changes:
                    change.status = "rejected"
        steps = [dict(step) for step in (run.steps or [])]
        for step in steps:
            if step.get("status") == "pending":
                step["status"] = "skipped"
                step["summary"] = loc(lang, "Stopped by user.", "Dihentikan oleh user.")
                step["finished_at"] = now_iso
        run.steps = steps
        run.status = "cancelled"
        run.error = "cancelled"
        run.summary = loc(lang, "Task stopped by user. Proposed changes were rejected.", "Tugas dihentikan oleh user. Usulan perubahan ditolak.")
        run.finished_at = now
        run.duration_ms = max(0, int((now - run.started_at).total_seconds() * 1000)) if run.started_at else run.duration_ms
        await append_agent_event(db, run, kind="status", summary=run.summary, activity=run.activity, data={"error": "cancelled"}, event_status="cancelled")
        await db.commit()
        await db.refresh(run)
        return _agent_run_out(run)
    raise conflict("run_not_cancellable", "This task is no longer running.")


@router.post("/agent/runs/{run_id}/retry", response_model=CodeAgentRunOut, status_code=status.HTTP_201_CREATED)
async def retry_agent_run(
    run_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> CodeAgentRunOut:
    original = await _get_owned_agent_run(db, user, run_id)
    if original.status not in ("failed", "cancelled"):
        raise conflict("run_not_retryable", "Only failed or cancelled tasks can be retried.")
    project = await _get_owned_project(db, user, original.project_id)
    if original.model_config_id is None:
        raise AppError(400, "ai_config_not_found", "The AI configuration for this task is no longer available.")
    config_row = (
        await db.execute(select(AIConfig).where(AIConfig.id == original.model_config_id, AIConfig.user_id == user.id))
    ).scalar_one_or_none()
    if config_row is None:
        raise AppError(400, "ai_config_not_found", "The AI configuration for this task is no longer available.")
    resolved = resolve_config(config_row)
    mode, _missing = effective_agent_mode(resolved)
    lang = _locale(user)
    settings = get_settings()
    run = CodeAgentRun(
        project_id=project.id,
        user_id=user.id,
        model_config_id=config_row.id,
        retry_of=original.id,
        mode=mode,
        prompt=original.prompt,
        status="queued",
        activity=None,
        summary=loc(lang, "Queued for retry.", "Masuk antrean untuk dicoba ulang."),
        steps=[],
        logs=[],
        files=[],
        iterations=0,
        max_iterations=settings.code_agent_max_iterations,
        last_event_seq=0,
    )
    db.add(run)
    await db.commit()
    await db.refresh(run)
    code_agent_manager.start(run.id)
    return _agent_run_out(run)


@router.post("/projects/{project_id}/export", response_model=StoredFileOut)
async def export_project(
    project_id: uuid.UUID,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> StoredFileOut:
    project = await _get_owned_project(db, user, project_id)
    files = await _project_files(db, project)
    data = build_zip([(f.path, f.content) for f in files])
    safe_name = re.sub(r"[^\w.\- ]+", "_", project.name).strip() or "project"
    filename = f"{safe_name[:80]}.zip"
    key = f"users/{user.id}/project-zip/{uuid.uuid4().hex}.zip"
    await get_storage().save(key, data, "application/zip")
    stored = StoredFile(
        user_id=user.id,
        kind="project_zip",
        original_name=filename,
        mime_type="application/zip",
        size_bytes=len(data),
        storage_key=key,
        sha256=hashlib.sha256(data).hexdigest(),
        extracted_text=None,
    )
    db.add(stored)
    await db.commit()
    await db.refresh(stored)
    return StoredFileOut(**file_out(stored))


@router.get("/runtime", response_model=RuntimeConfigOut)
async def runtime_config(user: User = Depends(get_current_user)) -> RuntimeConfigOut:
    settings = get_settings()
    return RuntimeConfigOut(
        enabled=settings.code_runner_enabled,
        languages=[settings.code_runner_language] if settings.code_runner_enabled else [],
        image=settings.code_runner_image if settings.code_runner_enabled else None,
    )


@router.post("/projects/{project_id}/run", response_model=RuntimeResultOut)
async def run_project(
    project_id: uuid.UUID,
    body: CodeRunIn,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
) -> RuntimeResultOut:
    project = await _get_owned_project(db, user, project_id)
    files = await _project_files(db, project)
    result = await run_project_in_sandbox(body.entry_path, [(f.path, f.content) for f in files])
    return RuntimeResultOut(**result)
