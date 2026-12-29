from __future__ import annotations

import asyncio
import csv
import io
import json
import os
import posixpath
import re
import sys
from html.parser import HTMLParser
from pathlib import Path
from zipfile import BadZipFile, ZipFile
from xml.etree import ElementTree

from pypdf import PdfReader
from pypdf.errors import PdfReadError

from app.core.errors import AppError
from app.services.ai.base import DOCUMENT_EXECUTION

SOURCE_MIME = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "md": "text/markdown", "markdown": "text/markdown", "csv": "text/csv",
    "json": "application/json", "xml": "application/xml", "html": "text/html", "htm": "text/html",
    "js": "text/javascript", "mjs": "text/javascript", "cjs": "text/javascript", "css": "text/css",
    **dict.fromkeys(
        "txt jsx ts tsx py java kt swift c h cpp hpp cs go rs rb php sh sql yaml yml toml".split(),
        "text/plain",
    ),
}
OFFICE = {"docx": "word/document.xml", "xlsx": "xl/workbook.xml", "pptx": "ppt/presentation.xml"}
MAX_CHARS = 240_000
CHUNK_CHARS = 1800
PARSER_SLOTS = asyncio.Semaphore(2)
CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
XML_DOCTYPE = re.compile(r"<!DOCTYPE|<!ENTITY", re.IGNORECASE)

MESSAGES = {
    "document_corrupt": (422, "The document could not be read. Re-export a valid copy."),
    "document_encrypted": (422, "Remove document password protection and try again."),
    "document_processing_limit": (413, "This document exceeds processing limits. Split it into smaller files."),
    "document_parser_failed": (422, "Document extraction failed. Re-export the file and try again."),
    "empty_source_text": (422, "The document has no readable text."),
    "invalid_mime_type": (415, "The file content or type does not match its format."),
    "ocr_unavailable": (422, "Image-only content requires OCR. Upload a searchable or text copy."),
    "unsupported_file_type": (415, "This document format is unsupported."),
    "provider_context_limit": (422, "The model has insufficient context for this document."),
}


def problem(code: str) -> AppError:
    status, message = MESSAGES[code]
    return AppError(status, code, message)


def reject_json_constant(_value: str) -> None:
    raise problem("document_corrupt")


def source_format(name: str, mime: str | None) -> str:
    hint = (mime or "").split(";", 1)[0].strip().lower()
    ext = name.rpartition(".")[2].lower() if "." in name else next(
        (key for key, value in SOURCE_MIME.items() if value == hint), ""
    )
    if ext not in SOURCE_MIME:
        raise problem("unsupported_file_type")
    generic = {"", "application/octet-stream", "application/zip", "application/x-zip-compressed"}
    if hint not in generic and hint != SOURCE_MIME[ext]:
        text_hint = hint.startswith("text/") or hint in {
            "application/json", "application/xml", "application/javascript", "application/x-yaml",
        }
        if not text_hint or ext in OFFICE or ext == "pdf":
            raise problem("invalid_mime_type")
    return ext


def decoded(data: bytes) -> str:
    try:
        text = data.decode("utf-16" if data.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig")
    except UnicodeError as exc:
        raise problem("invalid_mime_type") from exc
    if CONTROL.search(text):
        raise problem("invalid_mime_type")
    return text


def xml(data: bytes) -> ElementTree.Element:
    text = decoded(data)
    if XML_DOCTYPE.search(text):
        raise problem("document_corrupt")
    return ElementTree.fromstring(text)


def local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def elements(node: ElementTree.Element, tag: str):
    return (item for item in node.iter() if local(item.tag) == tag)


def children(node: ElementTree.Element, tag: str):
    return (item for item in node if local(item.tag) == tag)


def content(node: ElementTree.Element, tag: str = "t") -> str:
    return "".join(child.text or "" for child in elements(node, tag))


def relationships(archive: ZipFile, relfile: str, folder: str, target_folder: str) -> dict[str, str]:
    root = xml(archive.read(relfile))
    paths = {}
    for child in elements(root, "Relationship"):
        if child.get("TargetMode") == "External":
            continue
        target = child.get("Target", "")
        if ".." in target.split("/") or "\\" in target:
            raise problem("document_corrupt")
        path = target[1:] if target.startswith("/") else posixpath.join(folder, target)
        if path.startswith(target_folder + "/"):
            paths[child.attrib["Id"]] = path
    return paths


def related_id(node: ElementTree.Element) -> str:
    return next((value for key, value in node.attrib.items() if key.startswith("{") and local(key) == "id"), "")


def open_office(data: bytes, ext: str, add) -> dict:
    if data.startswith(b"\xd0\xcf\x11\xe0"):
        raise problem("document_encrypted")
    if not data.startswith(b"PK\x03\x04"):
        raise problem("invalid_mime_type")
    with ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 2000 or sum(item.file_size for item in entries) > 32 * 1024 * 1024:
            raise problem("document_processing_limit")
        names = set()
        for entry in entries:
            name = entry.orig_filename
            if (not name or name in names or name.startswith("/") or re.search(r"[\\:\x00-\x1f]", name)
                    or any(part in {".", ".."} for part in name.split("/"))):
                raise problem("document_corrupt")
            if entry.flag_bits & 1:
                raise problem("document_encrypted")
            if entry.compress_type not in {0, 8}:
                raise problem("document_corrupt")
            if re.search(r"(?:^|/)(?:vbaProject\.bin|activeX/|embeddings/)", name, re.IGNORECASE):
                raise problem("unsupported_file_type")
            if name.endswith((".xml", ".rels")) and entry.file_size > 6 * 1024 * 1024:
                raise problem("document_processing_limit")
            names.add(name)
        if "[Content_Types].xml" not in names:
            raise problem("document_corrupt")
        if OFFICE[ext] not in names:
            raise problem("invalid_mime_type")
        xml(archive.read("[Content_Types].xml"))
        document = xml(archive.read(OFFICE[ext]))
        details = {"has_images": any(re.match(r"^(word|xl|ppt)/media/", name) for name in names)}
        if ext == "docx":
            body = next(elements(document, "body"))
            paragraph = table = 0
            heading = ""
            for item in body:
                if local(item.tag) == "p":
                    paragraph += 1
                    value = content(item)
                    style = next(elements(item, "pStyle"), None)
                    if style is not None and any(re.match(r"heading|title", v, re.I) for v in style.attrib.values()):
                        heading = value.strip()[:90]
                    add(f"Paragraph {paragraph}" + (f" · {heading}" if heading else ""), value)
                if local(item.tag) == "tbl":
                    table += 1
                    for index, row in enumerate(children(item, "tr"), 1):
                        add(f"Table {table} row {index}", " | ".join(content(cell) for cell in children(row, "tc")))
        elif ext == "xlsx":
            rels = relationships(archive, "xl/_rels/workbook.xml.rels", "xl", "xl/worksheets")
            shared = ([content(item) for item in elements(xml(archive.read("xl/sharedStrings.xml")), "si")]
                      if "xl/sharedStrings.xml" in names else [])
            sheets = list(elements(document, "sheet"))
            if len(sheets) > 160:
                raise problem("document_processing_limit")
            for sheet in sheets:
                sheet_name = sheet.attrib["name"]
                root = xml(archive.read(rels[related_id(sheet)]))
                for index, row in enumerate(elements(root, "row"), 1):
                    values = []
                    for cell in children(row, "c"):
                        address = cell.get("r", "")
                        column = 0
                        for letter in re.match(r"[A-Z]*", address)[0]:
                            column = column * 26 + ord(letter) - 64
                        if column > 1024:
                            raise problem("document_processing_limit")
                        kind = cell.get("t")
                        value = next((item.text or "" for item in children(cell, "v")), "")
                        if kind == "s":
                            if not value.isdecimal() or int(value) >= len(shared):
                                raise problem("document_corrupt")
                            value = shared[int(value)]
                        elif kind == "inlineStr":
                            value = content(cell)
                        elif kind == "b":
                            value = "TRUE" if value == "1" else "FALSE"
                        if value:
                            values.append(f"{address}={value}")
                    add(f"Sheet {sheet_name}, row {row.get('r', index)}", " | ".join(values))
            details["sheet_count"] = len(sheets)
        else:
            rels = relationships(archive, "ppt/_rels/presentation.xml.rels", "ppt", "ppt/slides")
            slides = list(elements(document, "sldId"))
            if len(slides) > 200:
                raise problem("document_processing_limit")
            for index, slide in enumerate(slides, 1):
                root = xml(archive.read(rels[related_id(slide)]))
                add(f"Slide {index}", "\n".join(content(p) for p in elements(root, "p")))
            details["slide_count"] = len(slides)
    return details


def page_images(resources, depth: int = 0) -> bool:
    if resources is None or depth > 6:
        return False
    xobjects = resources.get_object().get("/XObject")
    if xobjects is None:
        return False
    for item in xobjects.get_object().values():
        obj = item.get_object()
        if obj.get("/Subtype") == "/Image" or page_images(obj.get("/Resources"), depth + 1):
            return True
    return False


def pdf_text(data: bytes, add) -> dict:
    if not data.startswith(b"%PDF-"):
        raise problem("invalid_mime_type")
    reader = PdfReader(io.BytesIO(data), strict=True)
    if reader.is_encrypted:
        raise problem("document_encrypted")
    count = len(reader.pages)
    if count > 200:
        raise problem("document_processing_limit")
    empty = 0
    has_images = False
    for index, page in enumerate(reader.pages, 1):
        text = page.extract_text() or ""
        if not text.strip():
            empty += 1
        has_images = has_images or page_images(page.get("/Resources"))
        add(f"Page {index}", text)
    return {"page_count": count, "empty_pages": empty, "has_images": has_images}


class DocumentHTML(HTMLParser):
    ignored = {"head", "script", "style", "template"}
    blocks = {"h1", "h2", "h3", "h4", "h5", "h6", "p", "tr", "li", "br", "pre", "section", "div"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skipped: list[str] = []
        self.parts: list[str] = []

    def handle_starttag(self, tag, _attrs):
        if tag in self.ignored:
            self.skipped.append(tag)
        elif not self.skipped and tag in self.blocks:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if self.skipped and tag == self.skipped[-1]:
            self.skipped.pop()
        elif not self.skipped and tag in self.blocks:
            self.parts.append("\n")
        elif not self.skipped and tag in {"td", "th"}:
            self.parts.append(" | ")

    def handle_data(self, data):
        if not self.skipped:
            self.parts.append(data)


def extract_source(data: bytes, ext: str) -> dict:
    chunks = []
    length = 0

    def add(reference: str, value: str) -> None:
        nonlocal length
        text = CONTROL.sub("", value).strip()
        if not text.replace("|", "").strip():
            return
        length += len(text)
        if length > MAX_CHARS:
            raise problem("document_processing_limit")
        while text:
            part = text[:CHUNK_CHARS]
            boundary = max(part.rfind(" "), part.rfind("\n"))
            size = boundary if len(text) > CHUNK_CHARS and boundary > CHUNK_CHARS // 2 else len(part)
            chunks.append({"reference": reference, "text": text[:size]})
            if len(chunks) > 6000:
                raise problem("document_processing_limit")
            text = text[size:].lstrip()

    metadata = {}
    try:
        if ext == "pdf":
            metadata = pdf_text(data, add)
        elif ext in OFFICE:
            metadata = open_office(data, ext, add)
        else:
            if len(data) > MAX_CHARS * 4:
                raise problem("document_processing_limit")
            text = decoded(data)
            if ext == "csv":
                for index, row in enumerate(csv.reader(io.StringIO(text), strict=True), 1):
                    if len(row) > 1024:
                        raise problem("document_processing_limit")
                    add(f"CSV record {index}", " | ".join(row))
            else:
                if ext == "json":
                    json.loads(text, parse_constant=reject_json_constant)
                if ext == "xml":
                    xml(data)
                if ext in {"html", "htm"}:
                    parser = DocumentHTML()
                    parser.feed(text)
                    parser.close()
                    text = "".join(parser.parts)
                batch: list[str] = []
                size, start = 0, 1
                for index, line in enumerate(text.splitlines(), 1):
                    if batch and size + len(line) > CHUNK_CHARS:
                        add(f"Lines {start}–{index - 1}", "\n".join(batch))
                        batch, size, start = [], 0, index
                    batch.append(line)
                    size += len(line) + 1
                if batch:
                    add(f"Lines {start}–{start + len(batch) - 1}", "\n".join(batch))
    except (PdfReadError, BadZipFile, csv.Error, ElementTree.ParseError, KeyError, StopIteration, ValueError) as exc:
        raise problem("document_corrupt") from exc
    except (MemoryError, RecursionError) as exc:
        raise problem("document_processing_limit") from exc
    if not chunks:
        raise problem("ocr_unavailable" if metadata.get("has_images") else "empty_source_text")
    return {"document": {"format": ext, "chunk_count": len(chunks), "extracted_chars": length, **metadata},
            "chunks": chunks}


def document_context(source, query: str, context_window: int | None = None) -> dict:
    saved = (source.document_data or {}).get("chunks")
    if not saved:
        saved = [{"reference": "Document", "text": source.extracted_text or ""}]
    chunks = []
    for chunk in saved:
        for index in range(0, len(chunk["text"]), CHUNK_CHARS):
            chunks.append({"id": f"D{len(chunks) + 1}", "reference": chunk["reference"],
                           "text": chunk["text"][index:index + CHUNK_CHARS]})
    words = set(re.findall(r"[\w-]{3,}", query.casefold()))
    ranked = sorted(enumerate(chunks), key=lambda pair: -sum(
        word in (pair[1]["reference"] + " " + pair[1]["text"]).casefold() for word in words
    ))
    selected = []
    limit = DOCUMENT_EXECUTION["maxContextChars"]
    remaining = min(limit, context_window or limit)
    for index, chunk in ranked:
        cost = len(json.dumps(chunk, ensure_ascii=False)) + 1
        if cost <= remaining:
            selected.append((index, chunk))
            remaining -= cost
    if not selected:
        raise problem("provider_context_limit")
    sources = [chunk for _, chunk in sorted(selected)]
    return {"sources": sources, "references": [{"id": item["id"], "reference": item["reference"]} for item in sources],
            "coverage": {"selected": len(sources), "total": len(chunks)}}


async def parse_source(data: bytes, ext: str) -> dict:
    async with PARSER_SLOTS:
        process = await asyncio.create_subprocess_exec(
            sys.executable, "-m", "app.services.documents.source", ext,
            cwd=Path(__file__).resolve().parents[3], env={"PATH": os.defpath, "PYTHONUTF8": "1"},
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            output, _ = await asyncio.wait_for(process.communicate(data), 24)
        except (TimeoutError, asyncio.CancelledError) as exc:
            if process.returncode is None:
                process.kill()
            await process.wait()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise problem("document_processing_limit") from exc
    if process.returncode != 0:
        raise problem("document_parser_failed")
    result = json.loads(output)
    if "code" in result:
        raise problem(result["code"])
    return result


if __name__ == "__main__":
    if sys.platform == "linux":
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (384 * 1024 * 1024, 384 * 1024 * 1024))
        resource.setrlimit(resource.RLIMIT_CPU, (18, 19))
    try:
        print(json.dumps(extract_source(sys.stdin.buffer.read(20 * 1024 * 1024 + 1), sys.argv[1])))
    except AppError as error:
        print(json.dumps({"code": error.code}))
    except Exception:
        print('{"code":"document_parser_failed"}')
