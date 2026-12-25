from __future__ import annotations

import io
import zipfile

import httpx

from tests.conftest import create_openai_config, login_user


async def test_code_workspace_projects_files_ai_diff_apply_undo_and_export(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)

    assert (await client.get("/code/projects", headers=headers)).json() == []

    created = await client.post(
        "/code/projects",
        headers=headers,
        json={"name": "Landing Page", "description": "Sample web project", "template": "web"},
    )
    assert created.status_code == 201, created.text
    project = created.json()
    assert project["file_count"] == 4
    project_id = project["id"]

    files = (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()
    by_path = {f["path"]: f for f in files}
    assert set(by_path) == {"index.html", "styles.css", "app.js", "README.md"}
    assert by_path["index.html"]["language"] == "html"
    assert by_path["app.js"]["language"] == "javascript"
    assert "styles.css" in by_path["index.html"]["content"]

    # Create, duplicate, invalid path, update, delete.
    new_file = await client.post(
        f"/code/projects/{project_id}/files",
        headers=headers,
        json={"path": "assets/data.json", "content": '{"hello":"world"}\n'},
    )
    assert new_file.status_code == 201, new_file.text
    assert new_file.json()["path"] == "assets/data.json" and new_file.json()["language"] == "json"
    dup = await client.post(
        f"/code/projects/{project_id}/files",
        headers=headers,
        json={"path": "./assets/data.json", "content": "{}"},
    )
    assert dup.status_code == 409 and dup.json()["code"] == "file_exists"
    for bad_path in ("../evil.txt", "/etc/passwd", "a/../../b.txt", ".hidden/file.txt", "bad$name.txt"):
        bad = await client.post(
            f"/code/projects/{project_id}/files", headers=headers, json={"path": bad_path, "content": "x"}
        )
        assert bad.status_code == 400 and bad.json()["code"] == "invalid_path", bad_path

    upd = await client.put(
        f"/code/projects/{project_id}/files/{new_file.json()['id']}",
        headers=headers,
        json={"content": '{"hello":"updated"}\n'},
    )
    assert upd.status_code == 200 and "updated" in upd.json()["content"]

    scratch = await client.post(
        f"/code/projects/{project_id}/files", headers=headers, json={"path": "scratch.txt", "content": "temp"}
    )
    assert scratch.status_code == 201
    deleted = await client.delete(
        f"/code/projects/{project_id}/files/{scratch.json()['id']}", headers=headers
    )
    assert deleted.status_code == 204
    assert (await client.get(f"/code/projects/{project_id}", headers=headers)).json()["file_count"] == 5

    # AI assistant proposes a multi-file change set.
    assist = await client.post(
        f"/code/projects/{project_id}/assist",
        headers=headers,
        json={"prompt": "Tambahkan footer dan catatan proyek", "model_config_id": cfg["id"], "active_path": "index.html"},
    )
    assert assist.status_code == 200, assist.text
    changeset = assist.json()
    assert changeset["status"] == "proposed"
    assert "menambahkan" in changeset["explanation"].lower()
    changes = {c["path"]: c for c in changeset["changes"]}
    assert set(changes) == {"README.md", "index.html", "notes.txt"}
    assert changes["README.md"]["action"] == "delete" and changes["README.md"]["previous_content"]
    assert changes["index.html"]["action"] == "update" and "ai footer" in changes["index.html"]["new_content"]
    assert changes["notes.txt"]["action"] == "create" and changes["notes.txt"]["previous_content"] is None
    assert changes["index.html"]["previous_content"] == by_path["index.html"]["content"]
    # Files are untouched before applying.
    before_apply = {f["path"]: f for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "ai footer" not in before_apply["index.html"]["content"]
    assert "notes.txt" not in before_apply

    listed = (await client.get(f"/code/projects/{project_id}/changesets", headers=headers)).json()
    assert listed and listed[0]["id"] == changeset["id"]

    # Apply.
    # Applying a change set that deletes a file requires explicit user approval.
    needs_approval = await client.post(f"/code/changesets/{changeset['id']}/apply", headers=headers)
    assert needs_approval.status_code == 409
    assert needs_approval.json()["code"] == "approval_required"
    assert "README.md" in needs_approval.json()["detail"]["files"]
    applied = await client.post(
        f"/code/changesets/{changeset['id']}/apply", headers=headers, json={"approve_destructive": True}
    )
    assert applied.status_code == 200, applied.text
    assert applied.json()["status"] == "applied"
    assert all(c["status"] == "applied" for c in applied.json()["changes"])
    after_apply = {f["path"]: f for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert "ai footer" in after_apply["index.html"]["content"]
    assert after_apply["notes.txt"]["content"].startswith("Catatan dari AI")
    assert "README.md" not in after_apply
    # Double apply / undo on non-applied states rejected.
    assert (await client.post(f"/code/changesets/{changeset['id']}/apply", headers=headers)).status_code == 409

    # Undo restores the exact previous state.
    undone = await client.post(f"/code/changesets/{changeset['id']}/undo", headers=headers)
    assert undone.status_code == 200, undone.text
    assert undone.json()["status"] == "undone"
    after_undo = {f["path"]: f for f in (await client.get(f"/code/projects/{project_id}/files", headers=headers)).json()}
    assert set(after_undo) == set(before_apply)
    assert after_undo["index.html"]["content"] == before_apply["index.html"]["content"]
    assert after_undo["README.md"]["content"] == before_apply["README.md"]["content"]
    assert (await client.post(f"/code/changesets/{changeset['id']}/undo", headers=headers)).status_code == 409

    # No-op proposal can be rejected; rejected change sets cannot be applied/undone.
    noop = (
        await client.post(
            f"/code/projects/{project_id}/assist",
            headers=headers,
            json={"prompt": "no-op please", "model_config_id": cfg["id"]},
        )
    ).json()
    assert noop["changes"] == [] and noop["status"] == "proposed"
    rejected = await client.post(f"/code/changesets/{noop['id']}/reject", headers=headers)
    assert rejected.status_code == 200 and rejected.json()["status"] == "rejected"
    assert (await client.post(f"/code/changesets/{noop['id']}/apply", headers=headers)).status_code == 409
    assert (await client.post(f"/code/changesets/{noop['id']}/undo", headers=headers)).status_code == 409

    # Export ZIP mirrors project files.
    exported = await client.post(f"/code/projects/{project_id}/export", headers=headers)
    assert exported.status_code == 200, exported.text
    zip_meta = exported.json()
    assert zip_meta["original_name"] == "Landing Page.zip"
    zip_bytes = (await client.get(zip_meta["content_url"].removeprefix("/api/v1"))).content
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as archive:
        names = set(archive.namelist())
        assert names == set(after_undo)
        assert archive.read("index.html").decode() == after_undo["index.html"]["content"]
        assert archive.testzip() is None

    # Runtime is disabled by default in tests.
    rt = await client.get("/code/runtime", headers=headers)
    assert rt.status_code == 200 and rt.json()["enabled"] is False and rt.json()["languages"] == []
    run = await client.post(f"/code/projects/{project_id}/run", headers=headers, json={"entry_path": "app.js"})
    assert run.status_code == 400 and run.json()["code"] == "code_runtime_disabled"

    # Owner isolation.
    other = await login_user(client, email="other-code@clandev.id", name="Other")
    oh = {"Authorization": f"Bearer {other['access_token']}"}
    assert (await client.get(f"/code/projects/{project_id}", headers=oh)).status_code == 404
    assert (await client.get(f"/code/projects/{project_id}/files", headers=oh)).status_code == 404
    assert (await client.post(f"/code/changesets/{changeset['id']}/apply", headers=oh)).status_code == 404
    assert (await client.post(f"/code/changesets/{changeset['id']}/undo", headers=oh)).status_code == 404

    # Delete project.
    assert (await client.delete(f"/code/projects/{project_id}", headers=headers)).status_code == 204
    assert (await client.get(f"/code/projects/{project_id}", headers=headers)).status_code == 404
    assert (await client.get("/code/projects", headers=headers)).json() == []


async def test_code_starters_and_ai_config_errors(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)

    blank = (await client.post("/code/projects", headers=headers, json={"name": "Blank", "template": "blank"})).json()
    py = (await client.post("/code/projects", headers=headers, json={"name": "Py", "template": "python"})).json()
    blank_files = [f["path"] for f in (await client.get(f"/code/projects/{blank['id']}/files", headers=headers)).json()]
    py_files = [f["path"] for f in (await client.get(f"/code/projects/{py['id']}/files", headers=headers)).json()]
    assert blank_files == ["README.md"]
    assert set(py_files) == {"README.md", "main.py"}

    other = await login_user(client, email="no-config@clandev.id", name="No Config")
    oh = {"Authorization": f"Bearer {other['access_token']}"}
    no_cfg = await client.post(
        f"/code/projects/{blank['id']}/assist",
        headers=oh,
        json={"prompt": "Hello", "model_config_id": cfg["id"]},
    )
    assert no_cfg.status_code == 404
    other_project = (await client.post("/code/projects", headers=oh, json={"name": "Mine", "template": "blank"})).json()
    no_model = await client.post(
        f"/code/projects/{other_project['id']}/assist",
        headers=oh,
        json={"prompt": "Hello", "model_config_id": cfg["id"]},
    )
    assert no_model.status_code == 400 and no_model.json()["code"] == "ai_config_not_found"
