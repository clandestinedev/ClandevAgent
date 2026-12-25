from __future__ import annotations

import subprocess

import httpx

from tests.conftest import create_openai_config, login_user


async def test_health_and_auth_required(client: httpx.AsyncClient):
    health = await client.get("/health")
    assert health.status_code == 200 and health.json()["status"] == "ok"
    for path in ("/chats", "/ai-configs", "/memories", "/templates", "/drop-doc/jobs", "/code/projects", "/auth/me"):
        response = await client.get(path)
        assert response.status_code == 401, f"{path} should require auth"
        assert response.json()["code"] in ("unauthorized", "session_invalid")


async def test_session_rotation_and_logout(client: httpx.AsyncClient):
    session = await login_user(client, email="user@clandev.id", name="Test User")
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    me = await client.get("/auth/me", headers=headers)
    assert me.status_code == 200
    assert me.json()["email"] == "user@clandev.id"
    assert me.json()["locale"] == "id"

    refreshed = await client.post("/auth/refresh", json={"refresh_token": session["refresh_token"]})
    assert refreshed.status_code == 200, refreshed.text
    new_tokens = refreshed.json()
    assert new_tokens["refresh_token"] != session["refresh_token"]
    assert new_tokens["access_token"] != session["access_token"]

    old = await client.post("/auth/refresh", json={"refresh_token": session["refresh_token"]})
    assert old.status_code == 401

    new_headers = {"Authorization": f"Bearer {new_tokens['access_token']}"}
    out = await client.post("/auth/logout", headers=new_headers, json={"refresh_token": new_tokens["refresh_token"]})
    assert out.status_code == 204
    after = await client.get("/auth/me", headers=new_headers)
    assert after.status_code == 401
    reuse = await client.post("/auth/refresh", json={"refresh_token": new_tokens["refresh_token"]})
    assert reuse.status_code == 401


async def test_user_profile_updates_and_isolation(client: httpx.AsyncClient, fake_provider):
    a = await login_user(client, email="a@clandev.id", name="User A")
    b = await login_user(client, email="b@clandev.id", name="User B")
    ha = {"Authorization": f"Bearer {a['access_token']}"}
    hb = {"Authorization": f"Bearer {b['access_token']}"}

    updated = await client.patch(
        "/users/me",
        headers=ha,
        json={"locale": "en", "nickname": "Dita", "ai_nickname": "Nova", "memory_enabled": False},
    )
    assert updated.status_code == 200, updated.text
    body = updated.json()
    assert body["locale"] == "en" and body["nickname"] == "Dita" and body["ai_nickname"] == "Nova"
    assert body["memory_enabled"] is False

    # User A creates private resources.
    cfg = await create_openai_config(client, fake_provider, ha)
    mem = await client.post("/memories", headers=ha, json={"content": "Prefer concise answers."})
    assert mem.status_code == 201
    chat = await client.post("/chats", headers=ha, json={})
    assert chat.status_code == 201
    chat_id = chat.json()["id"]

    # User B cannot read, update, or list any of them (only their own built-in free model exists).
    b_configs = (await client.get("/ai-configs", headers=hb)).json()
    assert all(c["is_system"] for c in b_configs)
    assert cfg["id"] not in {c["id"] for c in b_configs}
    assert (await client.get(f"/ai-configs/{cfg['id']}", headers=hb)).status_code == 404
    assert (await client.delete(f"/ai-configs/{cfg['id']}", headers=hb)).status_code == 404
    assert (await client.get(f"/chats/{chat_id}", headers=hb)).status_code == 404
    assert (await client.patch(f"/chats/{chat_id}", headers=hb, json={"title": "Hijack"})).status_code == 404
    assert (await client.delete(f"/chats/{chat_id}", headers=hb)).status_code == 404
    assert (await client.get("/memories", headers=hb)).json() == []
    assert (await client.get("/code/projects", headers=hb)).json() == []
    assert (await client.get("/drop-doc/jobs", headers=hb)).json() == []


async def test_ai_config_crud_encryption_and_connection(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}

    cfg = await create_openai_config(client, fake_provider, headers)
    serialized = str(cfg)
    assert "api_key" not in cfg or "api_key_encrypted" not in serialized
    assert "api_key_encrypted" not in serialized
    assert "test-key" not in serialized
    assert cfg["has_api_key"] is True
    assert cfg["base_url"] == fake_provider.openai_base

    # The stored credential is encrypted at rest.
    row = subprocess.run(
        ["psql", "-h", "127.0.0.1", "-p", "55432", "-U", "clandev", "-d", "clandevagent_test", "-Atc", "select api_key_encrypted from ai_configs"],
        env={"PGPASSWORD": "clandev_dev_pw", "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert row != "test-key"
    assert row.startswith("gAAAA")

    ok = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={
            "name": "test",
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "api_key": "test-key",
            "model_id": "mock-gpt",
        },
    )
    assert ok.status_code == 200, ok.text
    assert ok.json()["ok"] is True
    assert ok.json()["latency_ms"] is not None

    # Existing stored key can be tested without re-entering it.
    ok_existing = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={
            "id": cfg["id"],
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "model_id": "mock-gpt",
        },
    )
    assert ok_existing.status_code == 200

    # A bad key yields a stable, localized error code.
    bad = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "api_key": "wrong-key",
            "model_id": "mock-gpt",
        },
    )
    assert bad.status_code == 400
    assert bad.json()["code"] == "provider_auth_error"
    assert "wrong-key" not in bad.text

    # Update metadata without re-entering the key; encryption is retained.
    upd = await client.patch(
        f"/ai-configs/{cfg['id']}",
        headers=headers,
        json={"name": "Renamed", "model_id": "mock-gpt", "capabilities": ["streaming", "code"]},
    )
    assert upd.status_code == 200
    assert upd.json()["name"] == "Renamed"
    assert upd.json()["capabilities"] == ["streaming", "code"]
    assert upd.json()["has_api_key"] is True

    ok_after = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={
            "id": cfg["id"],
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "model_id": "mock-gpt",
        },
    )
    assert ok_after.status_code == 200

    # Replacing the key with a bad one is reflected in the connection test.
    upd_key = await client.patch(f"/ai-configs/{cfg['id']}", headers=headers, json={"api_key": "bad-key"})
    assert upd_key.status_code == 200
    failed = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={
            "id": cfg["id"],
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "model_id": "mock-gpt",
        },
    )
    assert failed.status_code == 400 and failed.json()["code"] == "provider_auth_error"

    # Missing key on create/test is rejected.
    missing = await client.post(
        "/ai-configs/test",
        headers=headers,
        json={"provider": "openai_compatible", "base_url": fake_provider.openai_base, "model_id": "mock-gpt"},
    )
    assert missing.status_code == 400 and missing.json()["code"] == "missing_api_key"

    delete = await client.delete(f"/ai-configs/{cfg['id']}", headers=headers)
    assert delete.status_code == 204
    assert (await client.get(f"/ai-configs/{cfg['id']}", headers=headers)).status_code == 404
    remaining = (await client.get("/ai-configs", headers=headers)).json()
    assert [c for c in remaining if not c["is_system"]] == []
    assert len([c for c in remaining if c["is_system"]]) == 1


async def test_ai_config_rejects_basic_bad_input(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    bad_url = await client.post(
        "/ai-configs",
        headers=headers,
        json={
            "name": "Bad",
            "provider": "openai_compatible",
            "base_url": "ftp://example.com/v1",
            "api_key": "test-key",
            "model_id": "mock-gpt",
            "capabilities": ["streaming"],
        },
    )
    assert bad_url.status_code == 400 and bad_url.json()["code"] == "invalid_base_url"
    no_caps = await client.post(
        "/ai-configs",
        headers=headers,
        json={
            "name": "No caps",
            "provider": "openai_compatible",
            "base_url": fake_provider.openai_base,
            "api_key": "test-key",
            "model_id": "mock-gpt",
            "capabilities": [],
        },
    )
    assert no_caps.status_code == 422
    assert "test-key" not in bad_url.text + no_caps.text


async def test_dev_login_endpoint_removed(client: httpx.AsyncClient):
    response = await client.post("/auth/dev", json={"email": "user@clandev.id", "name": "Test User"})
    assert response.status_code in (404, 405)
    for path in ("/auth/dev", "/auth/developer"):
        assert (await client.post(path, json={})).status_code in (404, 405)


async def test_builtin_free_model_for_every_user_is_encrypted_locked_and_usable(
    client: httpx.AsyncClient, fake_provider
):
    from tests.conftest import parse_sse
    from tests.fake_provider import LAST_REQUEST

    session = await login_user(client, email="free@clandev.id", name="Free User")
    headers = {"Authorization": f"Bearer {session['access_token']}"}

    configs = (await client.get("/ai-configs", headers=headers)).json()
    assert len(configs) == 1
    default = configs[0]
    assert default["is_system"] is True
    assert default["name"] == "Clandev Free"
    assert default["provider"] == "openai_compatible"
    assert default["base_url"] == fake_provider.openai_base
    assert default["model_id"] == "deepseek/deepseek-v4.1-flash-1214-free"
    assert default["capabilities"] == ["streaming", "code", "agent_tools"]
    assert default["has_api_key"] is True
    assert "test-key" not in str(configs)
    assert "api_key_encrypted" not in str(configs)

    # Listed once, never duplicated on subsequent calls.
    again = (await client.get("/ai-configs", headers=headers)).json()
    assert [c["id"] for c in again] == [default["id"]]

    # Stored ciphertext is Fernet-encrypted, not plaintext.
    stored = subprocess.run(
        [
            "psql", "-h", "127.0.0.1", "-p", "55432", "-U", "clandev", "-d", "clandevagent_test", "-Atc",
            f"select api_key_encrypted from ai_configs where id = '{default['id']}'",
        ],
        env={"PGPASSWORD": "clandev_dev_pw", "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()
    assert stored != "test-key" and stored.startswith("gAAAA")

    # The built-in model cannot be edited or deleted by the user.
    locked = await client.patch(f"/ai-configs/{default['id']}", headers=headers, json={"name": "Mine"})
    assert locked.status_code == 403 and locked.json()["code"] == "system_config_locked"
    assert (await client.delete(f"/ai-configs/{default['id']}", headers=headers)).status_code == 403
    assert (await client.get(f"/ai-configs/{default['id']}", headers=headers)).json()["name"] == "Clandev Free"

    # The built-in model works immediately for chat (SSE streaming through the real adapter).
    chat = (await client.post("/chats", headers=headers, json={})).json()
    response = await client.post(
        f"/chats/{chat['id']}/messages",
        headers=headers,
        json={"content": "Halo model gratis", "config_id": default["id"], "attachment_ids": [], "options": {}},
    )
    assert response.status_code == 200, response.text
    events = parse_sse(response.text)
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["status"] == "complete"
    assert done["message"]["model_name"] == "Clandev Free"
    assert done["message"]["model_config_id"] == default["id"]
    assert "mock" in done["message"]["content"].lower()
    assert LAST_REQUEST["headers"].get("Authorization") == "Bearer test-key"
    assert "deepseek/deepseek-v4.1-flash-1214-free" == LAST_REQUEST["body"]["model"]

    # Custom configs are listed after the built-in free model.
    cfg = await create_openai_config(client, fake_provider, headers, name="My Own")
    listed = (await client.get("/ai-configs", headers=headers)).json()
    assert [c["id"] for c in listed] == [default["id"], cfg["id"]]
    assert listed[0]["is_system"] is True and listed[1]["is_system"] is False

    # Every user gets their own built-in config row.
    other = await login_user(client, email="free2@clandev.id", name="Other Free")
    oh = {"Authorization": f"Bearer {other['access_token']}"}
    other_configs = (await client.get("/ai-configs", headers=oh)).json()
    assert len(other_configs) == 1 and other_configs[0]["is_system"] is True
    assert other_configs[0]["id"] != default["id"]
