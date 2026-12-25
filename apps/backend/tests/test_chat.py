from __future__ import annotations

import io
import json
import time

import docx
import httpx
import openpyxl
from reportlab.pdfgen import canvas as pdf_canvas

from tests.conftest import create_openai_config, login_user, parse_sse
from tests.fake_provider import LAST_REQUEST, REQUESTS, TINY_PNG_B64

import base64


def make_pdf(text: str) -> bytes:
    buffer = io.BytesIO()
    c = pdf_canvas.Canvas(buffer)
    c.drawString(72, 720, text)
    c.save()
    return buffer.getvalue()


def make_docx(text: str) -> bytes:
    document = docx.Document()
    document.add_paragraph(text)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def make_xlsx() -> bytes:
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Nilai"
    ws.append(["Nama", "Skor"])
    ws.append(["Budi", 95])
    ws.append(["Sari", 88])
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


async def upload(client: httpx.AsyncClient, headers: dict, kind: str, name: str, data: bytes, mime: str = "application/octet-stream"):
    return await client.post(
        f"/files?kind={kind}",
        headers=headers,
        files={"file": (name, data, mime)},
    )


async def stream_chat(client: httpx.AsyncClient, headers: dict, chat_id: str, payload: dict) -> tuple[int, list[tuple[str, dict]]]:
    response = await client.post(f"/chats/{chat_id}/messages", headers=headers, json=payload)
    if response.status_code != 200:
        return response.status_code, []
    return 200, parse_sse(response.text)


async def test_chat_stream_persistence_regenerate_memory_and_locale(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)

    created = await client.post("/chats", headers=headers, json={})
    assert created.status_code == 201
    chat = created.json()
    assert chat["title"] == "Percakapan baru"
    chat_id = chat["id"]

    status, events = await stream_chat(
        client,
        headers,
        chat_id,
        {"content": "Jelaskan singkat apa itu AI agent.", "config_id": cfg["id"], "attachment_ids": [], "options": {}},
    )
    assert status == 200
    names = [name for name, _ in events]
    assert names[0] == "generation"
    assert "activity" in names and "delta" in names and names[-1] == "done"
    deltas = "".join(data["text"] for name, data in events if name == "delta")
    done = [data for name, data in events if name == "done"][0]
    assistant = done["message"]
    assert assistant["role"] == "assistant" and assistant["status"] == "complete"
    assert assistant["content"] == deltas
    assert "Jawaban mock" in assistant["content"]
    assert done["chat"]["title"].startswith("Jelaskan singkat")
    system_prompt = LAST_REQUEST["body"]["messages"][0]["content"]
    assert "ClandevAgent" in system_prompt
    assert "Bahasa Indonesia" in system_prompt
    assert LAST_REQUEST["headers"].get("Authorization") == "Bearer test-key"

    detail = (await client.get(f"/chats/{chat_id}", headers=headers)).json()
    assert [m["role"] for m in detail["messages"]] == ["user", "assistant"]
    assert detail["messages"][1]["content"] == assistant["content"]
    listing = (await client.get("/chats", headers=headers)).json()
    assert listing[0]["message_count"] == 2 and listing[0]["last_message"]
    assert listing[0]["title"].startswith("Jelaskan singkat")

    # Regenerate replaces the latest assistant message in place.
    regen = await client.post(
        f"/chats/{chat_id}/regenerate",
        headers=headers,
        json={"message_id": assistant["id"], "config_id": cfg["id"], "options": {}},
    )
    assert regen.status_code == 200, regen.text
    regen_events = parse_sse(regen.text)
    regen_done = [d for n, d in regen_events if n == "done"][0]
    assert regen_done["message"]["id"] == assistant["id"]
    assert regen_done["message"]["status"] == "complete"
    detail = (await client.get(f"/chats/{chat_id}", headers=headers)).json()
    assert len(detail["messages"]) == 2

    # Personalization, memory toggle, and locale change flow into the system prompt.
    await client.patch("/users/me", headers=headers, json={"nickname": "Dita", "ai_nickname": "Nova", "locale": "en"})
    mem = await client.post("/memories", headers=headers, json={"content": "Always answer with a short summary."})
    assert mem.status_code == 201
    status, events = await stream_chat(
        client, headers, chat_id, {"content": "Second question", "config_id": cfg["id"], "attachment_ids": [], "options": {}}
    )
    assert status == 200
    system_prompt = LAST_REQUEST["body"]["messages"][0]["content"]
    assert "English" in system_prompt and "Nova" in system_prompt and "Dita" in system_prompt
    assert "Always answer with a short summary." in system_prompt

    await client.patch("/users/me", headers=headers, json={"memory_enabled": False})
    await stream_chat(client, headers, chat_id, {"content": "Third question", "config_id": cfg["id"], "attachment_ids": [], "options": {}})
    system_prompt = LAST_REQUEST["body"]["messages"][0]["content"]
    assert "Always answer with a short summary." not in system_prompt

    # Rename + delete chat.
    renamed = await client.patch(f"/chats/{chat_id}", headers=headers, json={"title": "Renamed chat"})
    assert renamed.status_code == 200 and renamed.json()["title"] == "Renamed chat"
    assert (await client.delete(f"/chats/{chat_id}", headers=headers)).status_code == 204
    assert (await client.get(f"/chats/{chat_id}", headers=headers)).status_code == 404

    # Empty message rejected.
    empty_chat = (await client.post("/chats", headers=headers, json={})).json()
    empty = await client.post(
        f"/chats/{empty_chat['id']}/messages",
        headers=headers,
        json={"content": "   ", "config_id": cfg["id"], "attachment_ids": [], "options": {}},
    )
    assert empty.status_code == 400 and empty.json()["code"] == "empty_message"


async def test_attachments_all_document_types_vision_and_file_access(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)
    chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]

    files = [
        ("rahasia.txt", b"Isi dokumen rahasia: proyek Clandev dimulai tahun 2026.", "text/plain"),
        ("data.csv", b"Nama,Skor\nBudi,95\nSari,88\n", "text/csv"),
        ("nilai.xlsx", make_xlsx(), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        ("laporan.docx", make_docx("Laporan keuangan menunjukkan pertumbuhan 25 persen."), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        ("ringkasan.pdf", make_pdf("Ringkasan PDF: target kuartal berikutnya."), "application/pdf"),
    ]
    uploaded = []
    for name, data, mime in files:
        res = await upload(client, headers, "attachment", name, data, mime)
        assert res.status_code == 201, f"{name}: {res.text}"
        uploaded.append(res.json())
    assert [u["original_name"] for u in uploaded] == [f[0] for f in files]

    status, events = await stream_chat(
        client,
        headers,
        chat_id,
        {
            "content": "Ringkas semua dokumen terlampir.",
            "config_id": cfg["id"],
            "attachment_ids": [u["id"] for u in uploaded],
            "options": {},
        },
    )
    assert status == 200
    reading_events = [d for n, d in events if n == "activity" and d.get("stage") == "reading"]
    assert len(reading_events) == 5
    assert reading_events[-1]["detail"] == {"current": 5, "total": 5}
    last_user_message = LAST_REQUEST["body"]["messages"][-1]
    assert last_user_message["role"] == "user"
    assert isinstance(last_user_message["content"], str)
    content = last_user_message["content"]
    for needle in ("Isi dokumen rahasia", "Budi\t95", "Nilai", "pertumbuhan 25 persen", "Ringkasan PDF", "Nama\tSkor"):
        assert needle in content, f"missing extracted text: {needle}"
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["status"] == "complete"
    assert done["chat"]["title"]
    detail = (await client.get(f"/chats/{chat_id}", headers=headers)).json()
    user_saved = detail["messages"][0]
    assert len(user_saved["attachments"]) == 5
    access_url = user_saved["attachments"][0]["content_url"]
    raw = await client.get(access_url.removeprefix('/api/v1'))
    assert raw.status_code == 200 and raw.content == files[0][1]
    bad = await client.get(f"/files/{uploaded[0]['id']}/content?token=invalid.token.value")
    assert bad.status_code == 401

    # Vision capability gate.
    png = base64.b64decode(TINY_PNG_B64)
    image = (await upload(client, headers, "attachment", "foto.png", png, "image/png")).json()
    no_vision = await create_openai_config(
        client, fake_provider, headers, name="No Vision", model="mock-gpt", capabilities=["streaming"]
    )
    chat2 = (await client.post("/chats", headers=headers, json={})).json()["id"]
    blocked = await client.post(
        f"/chats/{chat2}/messages",
        headers=headers,
        json={"content": "Lihat gambar ini", "config_id": no_vision["id"], "attachment_ids": [image["id"]], "options": {}},
    )
    assert blocked.status_code == 400 and blocked.json()["code"] == "vision_not_supported"

    status, events = await stream_chat(
        client,
        headers,
        chat2,
        {"content": "Lihat gambar ini", "config_id": cfg["id"], "attachment_ids": [image["id"]], "options": {}},
    )
    assert status == 200
    last_user = LAST_REQUEST["body"]["messages"][-1]
    assert isinstance(last_user["content"], list)
    assert last_user["content"][1]["type"] == "image_url"
    assert last_user["content"][1]["image_url"]["url"].startswith("data:image/png;base64,")
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["status"] == "complete"

    # Unsupported uploads are rejected.
    bad_upload = await upload(client, headers, "attachment", "virus.exe", b"MZ", "application/octet-stream")
    assert bad_upload.status_code == 400 and bad_upload.json()["code"] == "unsupported_file_type"


async def test_web_search_sources_and_image_generation(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)
    chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]

    status, events = await stream_chat(
        client,
        headers,
        chat_id,
        {"content": "Cari sumber terbaru tentang AI agent", "config_id": cfg["id"], "attachment_ids": [], "options": {"web_search": True}},
    )
    assert status == 200
    names = [n for n, _ in events]
    assert "sources" in names
    sources = [d["sources"] for n, d in events if n == "sources"][0]
    assert sources[0]["url"] == "https://clandev.id"
    assert any(d.get("stage") == "searching" for n, d in events if n == "activity")
    system_prompt = LAST_REQUEST["body"]["messages"][0]["content"]
    assert "[1] Clandev" in system_prompt and "https://clandev.id" in system_prompt
    assert "cite them inline" in system_prompt
    done = [d for n, d in events if n == "done"][0]
    assert len(done["message"]["sources"]) == 2
    tavily_calls = [r for r in REQUESTS if r["path"] == "/tavily/search"]
    assert tavily_calls and tavily_calls[-1]["body"]["api_key"] == "tvly-test-key"

    # Image generation.
    image_chat = (await client.post("/chats", headers=headers, json={})).json()["id"]
    status, events = await stream_chat(
        client,
        headers,
        image_chat,
        {"content": "Buat gambar kucing ungu futuristik", "config_id": cfg["id"], "attachment_ids": [], "options": {"generate_image": True}},
    )
    assert status == 200
    names = [n for n, _ in events]
    assert "image" in names and names[-1] == "done"
    stages = [d.get("stage") for n, d in events if n == "activity"]
    assert "generating_image" in stages
    done = [d for n, d in events if n == "done"][0]
    assert len(done["message"]["images"]) == 1
    image_url = done["message"]["images"][0]["content_url"]
    fetched = await client.get(image_url.removeprefix('/api/v1'))
    assert fetched.status_code == 200
    assert fetched.content.startswith(b"\x89PNG")
    assert fetched.headers["content-type"].startswith("image/png")

    # Option validation.
    only_stream = await create_openai_config(
        client, fake_provider, headers, name="Stream only", model="mock-gpt", capabilities=["streaming"]
    )
    check_chat = (await client.post("/chats", headers=headers, json={})).json()["id"]
    no_search = await client.post(
        f"/chats/{check_chat}/messages",
        headers=headers,
        json={"content": "cari", "config_id": only_stream["id"], "attachment_ids": [], "options": {"web_search": True}},
    )
    assert no_search.status_code == 400 and no_search.json()["code"] == "web_search_not_supported"
    no_image = await client.post(
        f"/chats/{check_chat}/messages",
        headers=headers,
        json={"content": "gambar", "config_id": only_stream["id"], "attachment_ids": [], "options": {"generate_image": True}},
    )
    assert no_image.status_code == 400 and no_image.json()["code"] == "image_generation_not_supported"
    conflict = await client.post(
        f"/chats/{check_chat}/messages",
        headers=headers,
        json={
            "content": "dua-duanya",
            "config_id": cfg["id"],
            "attachment_ids": [],
            "options": {"web_search": True, "generate_image": True},
        },
    )
    assert conflict.status_code == 400 and conflict.json()["code"] == "conflicting_tools"
    prompt_required = await client.post(
        f"/chats/{check_chat}/messages",
        headers=headers,
        json={"content": "  ", "config_id": cfg["id"], "attachment_ids": [], "options": {"generate_image": True}},
    )
    assert prompt_required.status_code == 400  # empty_message


async def test_non_streaming_and_provider_error_events(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    non_stream = await create_openai_config(
        client, fake_provider, headers, name="No stream", model="mock-gpt", capabilities=["code"]
    )
    chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]
    status, events = await stream_chat(
        client, headers, chat_id, {"content": "Halo non-stream", "config_id": non_stream["id"], "attachment_ids": [], "options": {}}
    )
    assert status == 200
    deltas = [d for n, d in events if n == "delta"]
    assert len(deltas) == 1
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["content"] == deltas[0]["text"]
    assert done["message"]["status"] == "complete"

    bad_cfg = await create_openai_config(
        client, fake_provider, headers, name="Bad key", model="mock-gpt", api_key="bad-key", capabilities=["streaming"]
    )
    chat2 = (await client.post("/chats", headers=headers, json={})).json()["id"]
    status, events = await stream_chat(
        client, headers, chat2, {"content": "Akan gagal", "config_id": bad_cfg["id"], "attachment_ids": [], "options": {}}
    )
    assert status == 200
    names = [n for n, _ in events]
    assert "error" in names and names[-1] == "done"
    error = [d for n, d in events if n == "error"][0]
    assert error["code"] == "provider_auth_error"
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["status"] == "error"
    assert done["message"]["error_text"] == "provider_auth_error"
    assert "bad-key" not in json.dumps(events)
    detail = (await client.get(f"/chats/{chat2}", headers=headers)).json()
    assert detail["messages"][-1]["status"] == "error"


async def test_anthropic_and_gemini_providers_end_to_end(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}

    for provider, base, model, caps in [
        ("anthropic", fake_provider.anthropic_base, "mock-claude", ["streaming", "vision", "code"]),
        ("gemini", fake_provider.gemini_base, "gemini-mock", ["streaming", "vision", "image_generation", "code"]),
    ]:
        created = await client.post(
            "/ai-configs",
            headers=headers,
            json={
                "name": f"{provider} config",
                "provider": provider,
                "base_url": base,
                "api_key": "test-key",
                "model_id": model,
                "capabilities": caps,
            },
        )
        assert created.status_code == 201, created.text
        cfg = created.json()
        tested = await client.post(
            "/ai-configs/test",
            headers=headers,
            json={"id": cfg["id"], "provider": provider, "base_url": base, "model_id": model},
        )
        assert tested.status_code == 200, tested.text
        chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]
        status, events = await stream_chat(
            client, headers, chat_id, {"content": "Halo provider", "config_id": cfg["id"], "attachment_ids": [], "options": {}}
        )
        assert status == 200
        done = [d for n, d in events if n == "done"][0]
        assert done["message"]["status"] == "complete"
        assert "mock" in done["message"]["content"].lower()
        if provider == "anthropic":
            assert "Anthropic mock" in done["message"]["content"]
        else:
            assert "Gemini mock" in done["message"]["content"]

    # Native Gemini image generation.
    gemini_cfg = [c for c in (await client.get("/ai-configs", headers=headers)).json() if c["provider"] == "gemini"][0]
    image_model_cfg = await client.post(
        "/ai-configs",
        headers=headers,
        json={
            "name": "Gemini Image",
            "provider": "gemini",
            "base_url": fake_provider.gemini_base,
            "api_key": "test-key",
            "model_id": "mock-image",
            "capabilities": ["image_generation"],
        },
    )
    assert image_model_cfg.status_code == 201
    assert gemini_cfg["id"]
    chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]
    status, events = await stream_chat(
        client,
        headers,
        chat_id,
        {
            "content": "Buat gambar gunung ungu",
            "config_id": image_model_cfg.json()["id"],
            "attachment_ids": [],
            "options": {"generate_image": True},
        },
    )
    assert status == 200
    done = [d for n, d in events if n == "done"][0]
    assert len(done["message"]["images"]) == 1
    fetched = await client.get(done["message"]["images"][0]["content_url"].removeprefix('/api/v1'))
    assert fetched.content.startswith(b"\x89PNG")


async def test_stop_generation_returns_partial_and_marks_stopped(client: httpx.AsyncClient, fake_provider):
    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)
    chat_id = (await client.post("/chats", headers=headers, json={})).json()["id"]

    events: list[tuple[str, dict]] = []
    gen_id: str | None = None
    stopped = False
    buffer = ""
    started = time.perf_counter()
    async with client.stream(
        "POST",
        f"/chats/{chat_id}/messages",
        headers=headers,
        json={"content": "SLOW_STREAM tulis jawaban panjang", "config_id": cfg["id"], "attachment_ids": [], "options": {}},
        timeout=30,
    ) as response:
        assert response.status_code == 200
        async for line in response.aiter_lines():
            buffer += line + "\n"
            if line.strip() == "":
                parsed = parse_sse(buffer)
                buffer = ""
                for name, data in parsed:
                    events.append((name, data))
                    if name == "generation":
                        gen_id = data["id"]
                    if name == "delta" and gen_id and not stopped:
                        stop_resp = await client.post(f"/generations/{gen_id}/stop", headers=headers)
                        assert stop_resp.status_code == 200
                        assert stop_resp.json()["ok"] is True
                        stopped = True
                if any(name == "done" for name, _ in parsed):
                    break
    elapsed = time.perf_counter() - started
    assert stopped and gen_id
    assert elapsed < 2.5, f"stop should interrupt the slow stream, took {elapsed:.2f}s"
    done = [d for n, d in events if n == "done"][0]
    assert done["message"]["status"] == "stopped"
    assert done["message"]["content"].startswith("chunk0")
    assert len(done["message"]["content"]) < len(" ".join(f"chunk{i}" for i in range(40)))

    detail = (await client.get(f"/chats/{chat_id}", headers=headers)).json()
    assistant = detail["messages"][-1]
    assert assistant["role"] == "assistant" and assistant["status"] == "stopped"
    assert assistant["content"].startswith("chunk0")

    # Stopping a finished generation is a harmless no-op.
    again = await client.post(f"/generations/{gen_id}/stop", headers=headers)
    assert again.status_code == 200 and again.json()["ok"] is False
