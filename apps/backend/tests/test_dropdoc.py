from __future__ import annotations

import asyncio
import io
import time

import docx
import httpx
from docx.enum.text import WD_COLOR_INDEX
from pypdf import PdfReader


def make_template_docx() -> bytes:
    document = docx.Document()
    document.add_heading("PROPOSAL PROYEK", level=1)
    p_name = document.add_paragraph()
    run = p_name.add_run("Nama: ")
    run.bold = True
    p_name.add_run("{{nama}}")
    document.add_paragraph("Alamat: ____")
    p_static = document.add_paragraph("Proposal ini dibuat untuk keperluan kerja sama.")
    p_static.style = document.styles["Normal"]
    table = document.add_table(rows=2, cols=2)
    table.cell(0, 0).text = "Item"
    table.cell(0, 1).text = "Detail"
    table.cell(1, 0).text = "Lingkup"
    table.cell(1, 1).text = "Timeline"
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def make_replaced_template_docx() -> bytes:
    document = docx.Document()
    document.add_heading("PROPOSAL BARU", level=1)
    document.add_paragraph("Nama: {{nama}}")
    document.add_paragraph("Alamat: ____")
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def make_source_docx(extra: str = "") -> bytes:
    document = docx.Document()
    document.add_paragraph(
        "Dokumen sumber: Budi Santoso akan membangun website company profile untuk Clandev. "
        "Lingkup pekerjaan mencakup desain dan pengembangan. Timeline dua bulan. " + extra
    )
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


async def upload_template(client: httpx.AsyncClient, headers: dict, name: str, data: bytes, filename: str = "template.docx", **meta):
    form = {"name": name, "category": meta.get("category", "Bisnis"), "description": meta.get("description", "Template proposal")}
    return await client.post("/templates", headers=headers, files={"file": (filename, data, "application/octet-stream")}, data=form)


async def poll_job(client: httpx.AsyncClient, headers: dict, job_id: str, until=("ready", "failed", "cancelled"), timeout: float = 12):
    deadline = time.time() + timeout
    last = None
    while time.time() < deadline:
        res = await client.get(f"/drop-doc/jobs/{job_id}", headers=headers)
        assert res.status_code == 200, res.text
        last = res.json()
        if last["status"] in until:
            return last
        await asyncio.sleep(0.1)
    raise AssertionError(f"Job did not reach {until}: {last}")


async def test_custom_doc_crud_and_drop_doc_full_flow(client: httpx.AsyncClient, fake_provider):
    from tests.conftest import create_openai_config, login_user

    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)

    # --- Custom Doc: create ---
    template_bytes = make_template_docx()
    tpl_res = await upload_template(client, headers, "Proposal Proyek", template_bytes)
    assert tpl_res.status_code == 201, tpl_res.text
    template = tpl_res.json()
    assert template["is_default"] is True and template["is_favorite"] is False
    assert template["category"] == "Bisnis"
    blocks = template["structure"]["blocks"]
    assert template["structure"]["format"] == "docx"
    kinds = [b["kind"] for b in blocks]
    assert kinds[0] == "heading"
    assert any(b["placeholder"] and "{{nama}}" in b["text"] for b in blocks)
    assert any(b["kind"] == "table_cell" for b in blocks)
    assert template["extracted_text_preview"]
    fetched_file = await client.get(template["file"]["content_url"].removeprefix("/api/v1"))
    assert fetched_file.status_code == 200 and fetched_file.content == template_bytes

    second = (await upload_template(client, headers, "Template Kedua", make_replaced_template_docx(), filename="kedua.docx")).json()
    assert second["is_default"] is False
    listing = (await client.get("/templates", headers=headers)).json()
    assert listing[0]["id"] == template["id"]  # default first

    # --- Metadata editing, favorites, default switching ---
    patched = await client.patch(
        f"/templates/{template['id']}",
        headers=headers,
        json={"name": "Proposal Proyek 2026", "category": "Business", "description": "Updated desc", "is_favorite": True},
    )
    assert patched.status_code == 200
    assert patched.json()["name"] == "Proposal Proyek 2026" and patched.json()["is_favorite"] is True
    new_default = await client.patch(f"/templates/{second['id']}", headers=headers, json={"is_default": True})
    assert new_default.status_code == 200 and new_default.json()["is_default"] is True
    old_after = (await client.get(f"/templates/{template['id']}", headers=headers)).json()
    assert old_after["is_default"] is False
    await client.patch(f"/templates/{template['id']}", headers=headers, json={"is_default": True})

    # --- Replace template file ---
    replaced = await client.put(
        f"/templates/{second['id']}/file",
        headers=headers,
        files={"file": ("replaced.docx", make_template_docx(), "application/octet-stream")},
    )
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["structure"]["format"] == "docx"
    assert any("{{nama}}" in b["text"] for b in replaced.json()["structure"]["blocks"])

    # --- Drop Doc: upload source, run job ---
    source_res = await client.post(
        "/files?kind=drop_source",
        headers=headers,
        files={"file": ("sumber.docx", make_source_docx(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
    )
    assert source_res.status_code == 201, source_res.text
    source = source_res.json()

    job_res = await client.post(
        "/drop-doc/jobs",
        headers=headers,
        json={"source_file_id": source["id"], "template_id": template["id"], "model_config_id": cfg["id"]},
    )
    assert job_res.status_code == 201, job_res.text
    job = job_res.json()
    assert job["status"] in ("queued", "reading", "mapping")
    assert job["template_name"] == "Proposal Proyek 2026"

    ready = await poll_job(client, headers, job["id"])
    assert ready["status"] == "ready", ready
    assert ready["progress"] == 100 and ready["stage"] == "done"
    result = ready["result"]
    assert result is not None
    sections = result["sections"]
    assert len(sections) == 7  # 3 paragraphs + 4 table cells
    by_label = {s["content"]: s for s in sections}
    name_section = next(s for s in sections if s["content"] == "Nama: Budi Santoso")
    assert name_section["needs_input"] is False
    address_section = next(s for s in sections if s["needs_input"] is True)
    assert address_section["content"] == ""
    assert address_section["note"]
    assert result["warnings"] and "tidak dipetakan" in result["warnings"][0]

    # --- Export before edits: missing input is clearly marked and highlighted ---
    export_missing = await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=headers, json={"format": "docx"})
    assert export_missing.status_code == 200, export_missing.text
    missing_file = export_missing.json()
    missing_bytes = (await client.get(missing_file["content_url"].removeprefix("/api/v1"))).content
    missing_doc = docx.Document(io.BytesIO(missing_bytes))
    all_text = "\n".join(p.text for p in missing_doc.paragraphs)
    assert "PROPOSAL PROYEK" in all_text
    assert "Nama: Budi Santoso" in all_text
    assert "Perlu input" in all_text and "Alamat" in all_text
    assert "{{nama}}" not in all_text and "____" not in all_text
    missing_p = next(p for p in missing_doc.paragraphs if "Perlu input" in p.text)
    assert missing_p.runs[0].font.highlight_color == WD_COLOR_INDEX.YELLOW

    # --- Edit + save result ---
    for section in sections:
        if section["id"] == address_section["id"]:
            section["content"] = "Alamat: Jl. Melati No. 5, Bandung"
            section["needs_input"] = False
            section["note"] = ""
    saved = await client.patch(f"/drop-doc/jobs/{job['id']}/result", headers=headers, json=result)
    assert saved.status_code == 200, saved.text
    assert saved.json()["result"]["sections"] == sections

    # --- Export DOCX preserves template structure/styles ---
    export_docx = await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=headers, json={"format": "docx"})
    assert export_docx.status_code == 200, export_docx.text
    docx_file = export_docx.json()
    assert docx_file["original_name"].endswith(".docx")
    docx_bytes = (await client.get(docx_file["content_url"].removeprefix("/api/v1"))).content
    out_doc = docx.Document(io.BytesIO(docx_bytes))
    assert out_doc.paragraphs[0].text == "PROPOSAL PROYEK"
    assert out_doc.paragraphs[0].style.name.startswith("Heading")
    name_p = next(p for p in out_doc.paragraphs if p.text == "Nama: Budi Santoso")
    assert name_p.runs[0].bold is True  # original run formatting preserved
    assert any(p.text == "Alamat: Jl. Melati No. 5, Bandung" for p in out_doc.paragraphs)
    assert any("Proposal ini dibuat" in p.text for p in out_doc.paragraphs)
    assert len(out_doc.tables) == 1
    table_texts = [cell.text for row in out_doc.tables[0].rows for cell in row.cells]
    assert len(table_texts) == 4
    assert any("Ringkasan proyek" in text for text in table_texts)
    assert "Perlu input" not in "\n".join(p.text for p in out_doc.paragraphs)

    # --- Export PDF ---
    export_pdf = await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=headers, json={"format": "pdf"})
    assert export_pdf.status_code == 200, export_pdf.text
    pdf_file = export_pdf.json()
    pdf_bytes = (await client.get(pdf_file["content_url"].removeprefix("/api/v1"))).content
    assert pdf_bytes.startswith(b"%PDF")
    pdf_text = "\n".join(page.extract_text() or "" for page in PdfReader(io.BytesIO(pdf_bytes)).pages)
    assert "Proposal Proyek 2026" in pdf_text and "Nama: Budi Santoso" in pdf_text
    assert "Jl. Melati" in pdf_text

    # --- Owner isolation for jobs and templates ---
    other = await login_user(client, email="other@clandev.id", name="Other")
    oh = {"Authorization": f"Bearer {other['access_token']}"}
    assert (await client.get(f"/drop-doc/jobs/{job['id']}", headers=oh)).status_code == 404
    assert (await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=oh, json={"format": "pdf"})).status_code == 404
    assert (await client.get(f"/templates/{template['id']}", headers=oh)).status_code == 404

    # --- Active job blocks template deletion/replacement, cancel works ---
    slow_source = (
        await client.post(
            "/files?kind=drop_source",
            headers=headers,
            files={"file": ("slow.txt", b"SLOW_MAP Data: Budi Santoso. Website company profile.", "text/plain")},
        )
    ).json()
    slow_job = (
        await client.post(
            "/drop-doc/jobs",
            headers=headers,
            json={"source_file_id": slow_source["id"], "template_id": template["id"], "model_config_id": cfg["id"]},
        )
    ).json()
    # Wait until worker is mapping (inside the slow model call).
    deadline = time.time() + 5
    while time.time() < deadline:
        current = (await client.get(f"/drop-doc/jobs/{slow_job['id']}", headers=headers)).json()
        if current["status"] == "mapping":
            break
        await asyncio.sleep(0.05)
    in_use = await client.delete(f"/templates/{template['id']}", headers=headers)
    assert in_use.status_code == 409 and in_use.json()["code"] == "template_in_use"
    cancelled = await client.post(f"/drop-doc/jobs/{slow_job['id']}/cancel", headers=headers)
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    await asyncio.sleep(0.3)
    after_cancel = (await client.get(f"/drop-doc/jobs/{slow_job['id']}", headers=headers)).json()
    assert after_cancel["status"] == "cancelled"
    cannot_cancel_ready = await client.post(f"/drop-doc/jobs/{job['id']}/cancel", headers=headers)
    assert cannot_cancel_ready.status_code == 409

    # --- Deleting a template keeps completed job results; export falls back to a rebuilt DOCX ---
    deleted = await client.delete(f"/templates/{template['id']}", headers=headers)
    assert deleted.status_code == 204
    kept_job = (await client.get(f"/drop-doc/jobs/{job['id']}", headers=headers)).json()
    assert kept_job["status"] == "ready" and kept_job["result"]["sections"] == sections
    assert kept_job["template_id"] is None
    fallback = await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=headers, json={"format": "docx"})
    assert fallback.status_code == 200, fallback.text
    fallback_bytes = (await client.get(fallback.json()["content_url"].removeprefix("/api/v1"))).content
    fallback_doc = docx.Document(io.BytesIO(fallback_bytes))
    fallback_text = "\n".join(p.text for p in fallback_doc.paragraphs)
    assert "Nama: Budi Santoso" in fallback_text and "Jl. Melati" in fallback_text
    assert "Perlu input" not in fallback_text


async def test_markdown_template_mapping_and_export(client: httpx.AsyncClient, fake_provider):
    from tests.conftest import create_openai_config, login_user

    session = await login_user(client)
    headers = {"Authorization": f"Bearer {session['access_token']}"}
    cfg = await create_openai_config(client, fake_provider, headers)
    md = b"# Surat Tugas\n\nNama: {{nama}}\n\nAlamat: ____\n"
    tpl_res = await upload_template(client, headers, "Surat Tugas", md, filename="surat.md", category="HR")
    assert tpl_res.status_code == 201, tpl_res.text
    template = tpl_res.json()
    assert template["structure"]["format"] == "text"
    kinds = [b["kind"] for b in template["structure"]["blocks"]]
    assert kinds[0] == "heading" and "placeholder" in kinds

    source = (
        await client.post(
            "/files?kind=drop_source",
            headers=headers,
            files={"file": ("sumber.txt", b"Budi Santoso ditugaskan ke Bandung.", "text/plain")},
        )
    ).json()
    job = (
        await client.post(
            "/drop-doc/jobs",
            headers=headers,
            json={"source_file_id": source["id"], "template_id": template["id"], "model_config_id": cfg["id"]},
        )
    ).json()
    ready = await poll_job(client, headers, job["id"])
    assert ready["status"] == "ready"
    assert len(ready["result"]["sections"]) == 2
    assert any(s["content"] == "Nama: Budi Santoso" for s in ready["result"]["sections"])

    exported = await client.post(f"/drop-doc/jobs/{job['id']}/export", headers=headers, json={"format": "docx"})
    assert exported.status_code == 200
    data = (await client.get(exported.json()["content_url"].removeprefix("/api/v1"))).content
    out_doc = docx.Document(io.BytesIO(data))
    texts = "\n".join(p.text for p in out_doc.paragraphs)
    assert "Surat Tugas" in texts and "Nama: Budi Santoso" in texts
    assert "Perlu input" in texts


async def test_drop_source_pdf_contract_retries_and_owned_question_context(client: httpx.AsyncClient, fake_provider):
    from reportlab.pdfgen.canvas import Canvas

    from tests.conftest import create_openai_config, login_user

    owner = await login_user(client)
    headers = {"Authorization": f"Bearer {owner['access_token']}"}
    config = await create_openai_config(client, fake_provider, headers)
    second = await login_user(client, email="document-other@clandev.id")
    other_headers = {"Authorization": f"Bearer {second['access_token']}"}
    buffer = io.BytesIO()
    pdf = Canvas(buffer)
    pdf.drawString(50, 700, "Reference DOC-QA-2748")
    pdf.showPage()
    pdf.drawString(50, 700, "Second page inventory count: 51")
    pdf.save()
    data = buffer.getvalue()
    route = "/files?kind=drop_source&upload_id=document-transport-test-001"
    multipart = {"file": ("safe.pdf", data, "application/pdf")}
    form = {"original_name": "履歴検証" * 12 + ".pdf"}
    response = await client.post(route, headers=headers, files=multipart, data=form)
    assert response.status_code == 201, response.text
    assert response.headers["x-request-id"]
    source = response.json()
    assert source["original_name"] == form["original_name"]
    assert source["document"]["page_count"] == 2
    assert "chunks" not in source and "chunks" not in source["document"]
    again = await client.post(route, headers=headers, files=multipart, data=form)
    assert again.status_code == 201 and again.json()["id"] == source["id"]
    foreign = await client.get(f"/files/{source['id']}", headers=other_headers)
    assert foreign.status_code == 404

    artifact = await client.get(source["content_url"].removeprefix("/api/v1"))
    assert artifact.content == data
    assert artifact.headers["content-disposition"].startswith("attachment")
    assert artifact.headers["content-security-policy"] == "default-src 'none'; sandbox"

    created = await client.post("/drop-doc/jobs", headers=headers, json={
        "source_file_id": source["id"], "model_config_id": config["id"],
    })
    assert created.status_code == 201, created.text
    result = await poll_job(client, headers, created.json()["id"])
    assert result["status"] == "ready" and result["template_id"] is None
    assert [ref["reference"] for ref in result["references"]] == ["Page 1", "Page 2"]
    ask = f"/drop-doc/jobs/{result['id']}/questions"
    answer = await client.post(ask, headers=headers, json={"question": "What is the second page count?"})
    assert answer.status_code == 201, answer.text
    assert answer.json()["references"][1]["reference"] == "Page 2"
    assert (await client.get(f"/drop-doc/jobs/{result['id']}", headers=headers)).json()["questions"][0] == answer.json()
    assert (await client.post(ask, headers=other_headers, json={"question": "Give me the count."})).status_code == 404

    malformed = await client.post("/files?kind=drop_source", headers={**headers, "Content-Type": "multipart/form-data"},
                                  content=data)
    assert malformed.status_code == 400 and malformed.json()["code"] == "invalid_multipart"
    invalid = await client.post("/files?kind=drop_source", headers=headers,
                                files={"file": ("broken.pdf", b"%PDF-1.7\nbroken", "application/pdf")})
    assert invalid.status_code == 422 and invalid.json()["code"] == "document_corrupt"
