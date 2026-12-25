from __future__ import annotations

import asyncio
import time

import httpx

from tests.conftest import create_openai_config, login_user, parse_sse


async def _new_web_project(client: httpx.AsyncClient, headers: dict, name: str = "Agent Web") -> str:
    res = await client.post(
        "/code/projects", headers=headers, json={"name": name, "description": "Agent test project", "template": "web"}
    )
    assert res.status_code == 201, res.text
    return res.json()["id"]


async def _start_run(client: httpx.AsyncClient, headers: dict, project_id: str, config_id: str, prompt: str) -> dict:
    res = await client.post(
        f"/code/projects/{project_id}/agent/runs",
        headers=headers,
        json={"prompt": prompt, "model_config_id": config_id},
    )
    assert res.status_code == 201, res.text
    return res.json()


async def _collect_events(client: httpx.AsyncClient, headers: dict, run_id: str, after_seq: int = 0, timeout: float = 40) -> list[tuple[str, dict]]:
    async with client.stream(
        "GET", f"/code/agent/runs/{run_id}/events?after_seq={after_seq}", headers=headers, timeout=timeout
    ) as response:
        assert response.status_code == 200, await response.aread()
        raw = (await response.aread()).decode()
    return parse_sse(raw)


def _activities(events: list[tuple[str, dict]]) -> list[str]:
    return [d["activity"] for name, d in events if name == "activity" and d.get("activity")]


def _statuses(events: list[tuple[str, dict]]) -> list[str]:
    return [d["status"] for name, d in events if name == "activity" and d.get("status")]


def _activity_status_events(events: list[tuple[str, dict]]) -> list[dict]:
    return [d for name, d in events if name == "activity" and d.get("kind") == "status" and d.get("status") == "running"]


async def test_code_agent_full_event_stream_apply_and_preview_update(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)
    project_id = await _new_web_project(client, headers)

    created = await _start_run(client, headers, project_id, cfg["id"], "Tambahkan footer dan catatan proyek")
    assert created["mode"] == "agent" and created["status"] in ("queued", "running")
    run_id = created["id"]

    events = await _collect_events(client, headers, run_id)
    activity_events = [d for name, d in events if name == "activity"]
    assert activity_events and events[-1][0] == "end"
    assert events[-1][1]["status"] == "waiting_approval"
    # Every event carries task id, timestamp, kind, summary, and files.
    for ev in activity_events:
        assert ev["task_id"] == run_id and ev["run_id"] == run_id
        assert ev["timestamp"] and ev["kind"] and isinstance(ev["summary"], str) and isinstance(ev["files"], list)
    kinds = {ev["kind"] for ev in activity_events}
    assert {"status", "step", "delta", "log"} <= kinds

    acts = _activities(events)
    for required in ("thinking", "reading_files", "analyzing_code", "planning", "editing_code", "creating_files", "testing", "building"):
        assert required in acts, f"missing activity {required}: {acts}"
    for absent in ("debugging", "searching", "installing_dependencies"):
        assert absent not in acts, f"unexpected activity {absent}"
    assert _statuses(events)[0] == "queued"
    assert "waiting_approval" in _statuses(events)

    # Real streamed code deltas exist for both generated files (provider supports streaming).
    deltas: dict[str, str] = {}
    for ev in activity_events:
        if ev["kind"] == "delta":
            path = ev["data"]["path"]
            deltas[path] = deltas.get(path, "") + ev["data"]["delta"]
    assert "index.html" in deltas and 'data-agent="clandev"' in deltas["index.html"]
    assert "notes.txt" in deltas and "Catatan proyek" in deltas["notes.txt"]

    run = (await client.get(f"/code/agent/runs/{run_id}", headers=headers)).json()
    assert run["status"] == "waiting_approval"
    assert run["iterations"] == 1 and run["max_iterations"] == 3
    assert run["changeset_id"]
    assert run["requires_approval"] is False
    assert run["duration_ms"] is not None and run["duration_ms"] >= 0
    assert [f["path"] for f in run["files"]] == ["index.html", "notes.txt"]
    actions = {f["path"]: f["action"] for f in run["files"]}
    assert actions == {"index.html": "update", "notes.txt": "create"}
    assert all(step["status"] == "completed" for step in run["steps"])
    log_text = "\n".join(entry["message"] for entry in run["logs"])
    assert "node --check app.js: OK" in log_text
    assert "check local references" in log_text or "referensi lokal" in log_text
    assert "node --check" in log_text

    # Changeset linked to the run.
    changesets = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()
    assert len(changesets) == 1
    cs = changesets[0]
    assert cs["agent_run_id"] == run_id and cs["requires_approval"] is False
    by_path = {c["path"]: c for c in cs["changes"]}
    assert set(by_path) == {"index.html", "notes.txt"}
    assert "data-agent" in by_path["index.html"]["new_content"]

    # No destructive changes → apply without approval succeeds.
    applied = await client.post(f"/code/changesets/{cs['id']}/apply", headers=headers)
    assert applied.status_code == 200, applied.text
    assert applied.json()["status"] == "applied"

    files = {f["path"]: f["content"] for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "data-agent" in files["index.html"]
    assert "notes.txt" in files
    preview = await client.post(
        f"/code/agent/runs/{run_id}/cancel", headers=headers
    )  # completed → not cancellable
    assert preview.status_code == 409

    run_after = (await client.get(f"/code/agent/runs/{run_id}", headers=headers)).json()
    assert run_after["status"] == "completed"
    assert any(f["path"] == "index.html" for f in run_after["files"])
    assert any(
        "live preview" in entry["message"].lower() and ("updated" in entry["message"].lower() or "diperbarui" in entry["message"].lower())
        for entry in run_after["logs"]
    )
    all_events = await _collect_events(client, headers, run_id)
    after_acts = _activities(all_events)
    assert "updating_preview" in after_acts
    preview_events = [d for n, d in all_events if n == "activity" and d.get("activity") == "updating_preview"]
    assert any(ev["stage_status"] == "completed" and ev["status"] == "completed" for ev in preview_events)


async def test_code_agent_chat_fallback_limitation_and_destructive_approval(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    chat_cfg = await create_openai_config(
        client, fake_provider, headers, name="Chat Only", capabilities=["streaming", "code"]
    )
    project_id = await _new_web_project(client, headers, "Fallback Web")
    created = await _start_run(client, headers, project_id, chat_cfg["id"], "Tambahkan footer dan catatan")
    assert created["mode"] == "chat"
    events = await _collect_events(client, headers, created["id"])
    run = (await client.get(f"/code/agent/runs/{created['id']}", headers=headers)).json()
    assert run["mode"] == "chat" and run["status"] == "waiting_approval"
    acts = set(_activities(events))
    assert "planning" not in acts and "testing" not in acts and "building" not in acts and "debugging" not in acts
    assert "reading_files" in acts and "editing_code" in acts
    logs = "\n".join(entry["message"] for entry in run["logs"])
    assert "Mode chat coding biasa" in logs and "Agent tools" in logs
    cs = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()[0]
    assert cs["agent_run_id"] == run["id"] and cs["requires_approval"] is True

    # Destructive change (README.md delete) requires explicit approval.
    blocked = await client.post(f"/code/changesets/{cs['id']}/apply", headers=headers)
    assert blocked.status_code == 409 and blocked.json()["code"] == "approval_required"
    assert "README.md" in blocked.json()["detail"]["files"]
    files_before = {f["path"] for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "README.md" in files_before
    applied = await client.post(f"/code/changesets/{cs['id']}/apply", headers=headers, json={"approve_destructive": True})
    assert applied.status_code == 200
    files_after = {f["path"] for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "README.md" not in files_after and "notes.txt" in files_after
    run_done = (await client.get(f"/code/agent/runs/{run['id']}", headers=headers)).json()
    assert run_done["status"] == "completed"

    # Other users cannot read events, cancel, retry, or apply.
    other = await login_user(client, email="agent-other@clandev.id", name="Other")
    oh = {"Authorization": f"Bearer {other['access_token']}"}
    assert (await client.get(f"/code/agent/runs/{run['id']}", headers=oh)).status_code == 404
    assert (await client.post(f"/code/agent/runs/{run['id']}/cancel", headers=oh)).status_code == 404
    assert (await client.post(f"/code/agent/runs/{run['id']}/retry", headers=oh)).status_code == 404
    async with client.stream("GET", f"/code/agent/runs/{run['id']}/events", headers=oh) as resp:
        assert resp.status_code == 404


async def test_code_agent_debug_loop_fixes_real_test_failure(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers, name="Agent Debug")
    project_id = await _new_web_project(client, headers, "Debug Web")
    created = await _start_run(client, headers, project_id, cfg["id"], "perbaiki error BROKEN_ONCE pada app.js")
    events = await _collect_events(client, headers, created["id"])
    run = (await client.get(f"/code/agent/runs/{created['id']}", headers=headers)).json()
    assert run["status"] == "waiting_approval", run
    assert run["iterations"] == 2
    acts = _activities(events)
    status_acts = [ev.get("activity") for ev in _activity_status_events(events)]
    assert status_acts.count("testing") == 2 and "debugging" in status_acts and "editing_code" in status_acts and "building" in status_acts
    # One failed test step followed by a completed one, debug step completed.
    test_steps = [s for s in run["steps"] if s["activity"] == "testing"]
    assert len(test_steps) == 2
    assert [s["status"] for s in test_steps] == ["failed", "completed"]
    debug_steps = [s for s in run["steps"] if s["activity"] == "debugging"]
    assert len(debug_steps) == 1 and debug_steps[0]["status"] == "completed"
    log_text = "\n".join(entry["message"] for entry in run["logs"])
    assert "node --check app.js: FAILED" in log_text
    assert "SyntaxError" in log_text
    assert "node --check app.js: OK" in log_text
    assert run["changeset_id"]
    cs = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()[0]
    assert cs["requires_approval"] is False
    app_js_change = next(c for c in cs["changes"] if c["path"] == "app.js")
    assert "fixed by ClandevAgent agent" in app_js_change["new_content"]
    assert "const broken = ;" not in app_js_change["new_content"]
    # Final testing and debugging events must reflect real step outcomes.
    step_events = [d["data"]["step"] for n, d in events if n == "activity" and d["kind"] == "step" and "step" in d["data"]]
    assert any(s["activity"] == "testing" and s["status"] == "failed" for s in step_events)
    assert any(s["activity"] == "debugging" and s["status"] == "completed" for s in step_events)


async def test_code_agent_iteration_limit_failure_retry_and_cancel(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers, name="Agent Loop")
    project_id = await _new_web_project(client, headers, "Failing Web")
    created = await _start_run(client, headers, project_id, cfg["id"], "fail_test_forever kerjakan project ini")
    events = await _collect_events(client, headers, created["id"])
    run = (await client.get(f"/code/agent/runs/{created['id']}", headers=headers)).json()
    assert run["status"] == "failed" and run["error"] == "tests_failed"
    assert run["iterations"] == run["max_iterations"] == 3
    assert run["changeset_id"] is None
    assert (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json() == []
    acts = _activities(events)
    status_acts = [ev.get("activity") for ev in _activity_status_events(events)]
    assert status_acts.count("testing") == 3 and status_acts.count("debugging") == 2
    assert not any(a in ("building", "updating_preview") for a in acts)
    assert events[-1][1]["status"] == "failed"
    test_steps = [s for s in run["steps"] if s["activity"] == "testing"]
    assert [s["status"] for s in test_steps] == ["failed", "failed", "failed"]
    assert "3 percobaan" in run["summary"].lower() or "3 attempts" in run["summary"].lower()

    # Retry failed run creates a new linked run.
    retried = await client.post(f"/code/agent/runs/{created['id']}/retry", headers=headers)
    assert retried.status_code == 201, retried.text
    retry_run = retried.json()
    assert retry_run["id"] != created["id"] and retry_run["retry_of"] == created["id"]
    retry_events = await _collect_events(client, headers, retry_run["id"])
    assert retry_events[-1][1]["status"] == "failed"
    # Completed/failed runs cannot be cancelled.
    assert (await client.post(f"/code/agent/runs/{retry_run['id']}/cancel", headers=headers)).status_code == 409
    # Cancel a slow running task via SSE + cancel endpoint.
    slow_project = await _new_web_project(client, headers, "Slow Web")
    slow = await _start_run(client, headers, slow_project, cfg["id"], "SLOW_AGENT susun rencana migrasi")
    stream_task = asyncio.create_task(_collect_events(client, headers, slow["id"]))
    deadline = time.time() + 8
    while time.time() < deadline:
        state = (await client.get(f"/code/agent/runs/{slow['id']}", headers=headers)).json()
        if state["status"] == "running" and state.get("activity") == "planning":
            break
        await asyncio.sleep(0.05)
    else:
        raise AssertionError("slow run never reached planning")
    cancelled = await client.post(f"/code/agent/runs/{slow['id']}/cancel", headers=headers)
    assert cancelled.status_code == 200, cancelled.text
    assert cancelled.json()["status"] == "cancelled"
    slow_events = await asyncio.wait_for(stream_task, timeout=10)
    assert slow_events[-1][0] == "end" and slow_events[-1][1]["status"] == "cancelled"
    final_state = (await client.get(f"/code/agent/runs/{slow['id']}", headers=headers)).json()
    assert final_state["status"] == "cancelled" and final_state["error"] == "cancelled"
    assert final_state["changeset_id"] is None
    assert any(e["kind"] == "status" and e["status"] == "cancelled" for n, e in slow_events if n == "activity")
    assert (await client.post(f"/code/agent/runs/{slow['id']}/cancel", headers=headers)).status_code == 409
    # Retry the cancelled run, then cancel the new run too so no worker lingers.
    retry_slow = await client.post(f"/code/agent/runs/{slow['id']}/retry", headers=headers)
    assert retry_slow.status_code == 201 and retry_slow.json()["retry_of"] == slow["id"]
    await asyncio.sleep(0.4)
    cancelled_retry = await client.post(f"/code/agent/runs/{retry_slow.json()['id']}/cancel", headers=headers)
    assert cancelled_retry.status_code == 200


async def test_code_agent_destructive_approval_reject_and_undo(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)

    # Reject path.
    project_reject = await _new_web_project(client, headers, "Reject Web")
    run1 = await _start_run(client, headers, project_reject, cfg["id"], "hapus README.md dari project ini")
    events1 = await _collect_events(client, headers, run1["id"])
    detail1 = (await client.get(f"/code/agent/runs/{run1['id']}", headers=headers)).json()
    assert detail1["status"] == "waiting_approval" and detail1["requires_approval"] is True
    assert "debugging" not in _activities(events1) and "building" in _activities(events1)
    pending = [s for s in detail1["steps"] if s["status"] == "pending"]
    assert len(pending) == 1 and pending[0]["requires_approval"] is True and pending[0]["files"] == ["README.md"]
    cs1 = (await client.get(f"/code/projects/{project_reject}/changesets", headers=headers)).json()[0]
    assert cs1["requires_approval"] is True and {c["path"]: c["action"] for c in cs1["changes"]}["README.md"] == "delete"
    rejected = await client.post(f"/code/changesets/{cs1['id']}/reject", headers=headers)
    assert rejected.status_code == 200 and rejected.json()["status"] == "rejected"
    after_reject = (await client.get(f"/code/agent/runs/{run1['id']}", headers=headers)).json()
    assert after_reject["status"] == "completed"
    assert "ditolak" in after_reject["summary"].lower()
    assert any(s["status"] == "skipped" for s in after_reject["steps"] if s["activity"] == "editing_code")
    names = {f["path"] for f in (await client.get(f"/code/projects/{project_reject}/files", headers=headers)).json()}
    assert "README.md" in names and "index.html" in names

    # Approve + apply + undo path.
    project_apply = await _new_web_project(client, headers, "Approve Web")
    run2 = await _start_run(client, headers, project_apply, cfg["id"], "hapus README.md dari project ini")
    await _collect_events(client, headers, run2["id"])
    cs2 = (await client.get(f"/code/projects/{project_apply}/changesets", headers=headers)).json()[0]
    blocked = await client.post(f"/code/changesets/{cs2['id']}/apply", headers=headers)
    assert blocked.status_code == 409 and blocked.json()["code"] == "approval_required"
    applied = await client.post(f"/code/changesets/{cs2['id']}/apply", headers=headers, json={"approve_destructive": True})
    assert applied.status_code == 200 and applied.json()["status"] == "applied"
    names_after = {f["path"] for f in (await client.get(f"/code/projects/{project_apply}/files", headers=headers)).json()}
    assert "README.md" not in names_after
    done = (await client.get(f"/code/agent/runs/{run2['id']}", headers=headers)).json()
    assert done["status"] == "completed" and done["changeset_id"] == cs2["id"]
    assert any(s["status"] == "completed" and "Dihapus" in (s["summary"] or "") for s in done["steps"] if s["requires_approval"])
    all_events = await _collect_events(client, headers, run2["id"])
    assert any(d.get("status") == "completed" and d.get("activity") == "updating_preview" for n, d in all_events if n == "activity")
    undone = await client.post(f"/code/changesets/{cs2['id']}/undo", headers=headers)
    assert undone.status_code == 200 and undone.json()["status"] == "undone"
    restored = {f["path"] for f in (await client.get(f"/code/projects/{project_apply}/files", headers=headers)).json()}
    assert "README.md" in restored
    after_undo = (await client.get(f"/code/agent/runs/{run2['id']}", headers=headers)).json()
    assert "dibatalkan" in after_undo["summary"].lower()
    undo_events = await _collect_events(client, headers, run2["id"])
    assert any(d.get("data", {}).get("undone") for n, d in undo_events if n == "activity" and d.get("kind") == "status")


async def test_code_agent_works_with_anthropic_and_gemini_configs(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    for provider, base, model, caps, expect_streaming in [
        ("anthropic", fake_provider.anthropic_base, "mock-claude", ["streaming", "vision", "code", "agent_tools"], True),
        ("gemini", fake_provider.gemini_base, "gemini-mock", ["vision", "code", "agent_tools"], False),
    ]:
        created_cfg = await client.post(
            "/ai-configs",
            headers=headers,
            json={
                "name": f"Agent {provider}",
                "provider": provider,
                "base_url": base,
                "api_key": "test-key",
                "model_id": model,
                "capabilities": caps,
            },
        )
        assert created_cfg.status_code == 201, created_cfg.text
        cfg = created_cfg.json()
        project_id = await _new_web_project(client, headers, f"Agent {provider} Web")
        run = await _start_run(client, headers, project_id, cfg["id"], "Tambahkan footer dan catatan proyek")
        assert run["mode"] == "agent"
        events = await _collect_events(client, headers, run["id"])
        final = (await client.get(f"/code/agent/runs/{run['id']}", headers=headers)).json()
        assert final["status"] == "waiting_approval", final
        assert "testing" in _activities(events) and "building" in _activities(events)
        delta_events = [d for n, d in events if n == "activity" and d.get("kind") == "delta"]
        assert delta_events, f"no delta events for {provider}"
        notes_deltas = [d["data"]["delta"] for d in delta_events if d["data"].get("path") == "notes.txt"]
        assert notes_deltas and "Catatan proyek" in "".join(notes_deltas)
        # Non-streaming provider delivers one full payload per file instead of token chunks.
        if not expect_streaming:
            assert all(len(v) >= 1 for v in notes_deltas)
        assert final["changeset_id"]
        cs = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()[0]
        assert cs["status"] == "proposed" and cs["requires_approval"] is False


async def test_code_agent_invalid_plan_protocol_falls_back_to_chat(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers, name="Agent Invalid Plan")
    project_id = await _new_web_project(client, headers, "Invalid Plan Web")
    created = await _start_run(client, headers, project_id, cfg["id"], "invalid_plan tambahkan catatan proyek")
    assert created["mode"] == "agent"
    events = await _collect_events(client, headers, created["id"])
    run = (await client.get(f"/code/agent/runs/{created['id']}", headers=headers)).json()
    assert run["mode"] == "chat"
    assert run["status"] == "waiting_approval"
    status_acts = [ev.get("activity") for ev in _activity_status_events(events)]
    assert "planning" in status_acts and "editing_code" in status_acts
    assert not any(a in ("testing", "building", "debugging") for a in status_acts)
    plan_steps = [s for s in run["steps"] if s["activity"] == "planning"]
    assert plan_steps and plan_steps[0]["status"] == "skipped"
    logs = "\n".join(entry["message"] for entry in run["logs"])
    assert "Mode chat coding biasa" in logs and "Agent tools" in logs
    assert run["changeset_id"] is not None


async def test_code_agent_cancel_waiting_approval_rejects_changeset(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers, name="Agent Cancel Approval")
    project_id = await _new_web_project(client, headers, "Cancel Approval Web")
    run = await _start_run(client, headers, project_id, cfg["id"], "hapus README.md dari project ini")
    await _collect_events(client, headers, run["id"])
    waiting = (await client.get(f"/code/agent/runs/{run['id']}", headers=headers)).json()
    assert waiting["status"] == "waiting_approval"
    assert any(s["status"] == "pending" for s in waiting["steps"])
    cs = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()[0]
    cancelled = await client.post(f"/code/agent/runs/{run['id']}/cancel", headers=headers)
    assert cancelled.status_code == 200, cancelled.text
    body = cancelled.json()
    assert body["status"] == "cancelled" and body["error"] == "cancelled"
    assert "ditolak" in body["summary"].lower()
    assert not any(s["status"] == "pending" for s in body["steps"])
    assert all(s["status"] == "skipped" for s in body["steps"] if s.get("requires_approval"))
    cs_after = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()[0]
    assert cs_after["status"] == "rejected" and all(c["status"] == "rejected" for c in cs_after["changes"])
    names = {f["path"] for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "README.md" in names
    final_events = await _collect_events(client, headers, run["id"])
    assert final_events[-1][1]["status"] == "cancelled"


async def test_code_agent_recovery_marks_stale_running_runs_failed(client: httpx.AsyncClient, fake_provider):
    import os
    import subprocess
    import sys

    from tests.conftest import BACKEND_DIR

    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers, name="Agent Recovery")
    project_id = await _new_web_project(client, headers, "Recovery Web")
    run = await _start_run(client, headers, project_id, cfg["id"], "no-op tidak perlu perubahan")
    await _collect_events(client, headers, run["id"])
    done = (await client.get(f"/code/agent/runs/{run['id']}", headers=headers)).json()
    assert done["status"] == "completed"
    # Simulate a run orphaned by a server crash/restart (status running, no live worker).
    env = {**os.environ, "PGPASSWORD": "clandev_dev_pw"}
    subprocess.run(
        [
            "psql", "-h", "127.0.0.1", "-p", "55432", "-U", "clandev", "-d", "clandevagent_test", "-v", "ON_ERROR_STOP=1",
            "-c", f"UPDATE code_agent_runs SET status='running', error=NULL, finished_at=NULL, summary='orphaned', activity='planning' WHERE id='{run['id']}';",
        ],
        env=env, check=True, capture_output=True,
    )
    proc = subprocess.run(
        [
            sys.executable, "-c",
            "import asyncio; from app.services.code_agent import recover_stale_code_agent_runs; print(asyncio.run(recover_stale_code_agent_runs()))",
        ],
        cwd=str(BACKEND_DIR), env=os.environ.copy(), check=True, capture_output=True, text=True,
    )
    assert int(proc.stdout.strip().splitlines()[-1]) >= 1
    recovered = (await client.get(f"/code/agent/runs/{run['id']}", headers=headers)).json()
    assert recovered["status"] == "failed" and recovered["error"] == "server_restarted"
    assert "server" in recovered["summary"].lower() and recovered["finished_at"] is not None
    events = await _collect_events(client, headers, run["id"], timeout=10)
    assert events[-1][0] == "end" and events[-1][1]["status"] == "failed"
    assert any(e.get("data", {}).get("error") == "server_restarted" for n, e in events if n == "activity")
