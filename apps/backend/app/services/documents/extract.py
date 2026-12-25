from __future__ import annotations

import csv
import io
import logging
import re
from dataclasses import dataclass
from pathlib import PurePath

import docx
import openpyxl
from pypdf import PdfReader

from app.core.config import get_settings
from app.core.errors import AppError

logger = logging.getLogger(__name__)

IMAGE_EXTS = {"png", "jpg", "jpeg", "webp", "gif"}
DOCUMENT_EXTS = {"pdf", "docx", "txt", "csv", "xlsx"}
TEMPLATE_EXTS = DOCUMENT_EXTS | {"md"}

MIME_BY_EXT = {
    "pdf": "application/pdf",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "txt": "text/plain",
    "csv": "text/csv",
    "md": "text/markdown",
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "png": "image/png",
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "webp": "image/webp",
    "gif": "image/gif",
}

PLACEHOLDER_RE = re.compile(
    r"\{\{[^{}\n]{1,80}\}\}|\[\[[^\[\]\n]{1,80}\]\]|<<[^<>\n]{1,80}>>|\{[A-Za-z_][A-Za-z0-9_ ]{0,40}\}|_{3,}"
)


@dataclass
class ExtractedDocument:
    text: str
    format: str


def sanitize_filename(name: str | None) -> str:
    raw = PurePath((name or "file").replace("\\", "/")).name
    raw = re.sub(r"[\x00-\x1f\x7f]", "", raw).strip() or "file"
    return raw[:240]


def ext_of(filename: str) -> str:
    if "." not in filename:
        return ""
    return filename.rsplit(".", 1)[-1].lower()


def mime_for_ext(ext: str) -> str:
    return MIME_BY_EXT.get(ext, "application/octet-stream")


def validate_extension(filename: str, allowed: set[str]) -> str:
    ext = ext_of(filename)
    if ext not in allowed:
        raise AppError(400, "unsupported_file_type", f"Unsupported file type. Allowed: {', '.join(sorted(allowed))}.")
    return ext


def decode_text(data: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "utf-16", "latin-1"):
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, UnicodeError):
            continue
    return data.decode("utf-8", errors="replace")


def _extract_docx_text(data: bytes) -> str:
    try:
        document = docx.Document(io.BytesIO(data))
    except Exception as exc:
        raise AppError(400, "invalid_file", "Could not read DOCX file.") from exc
    chunks: list[str] = []
    for paragraph in document.paragraphs:
        if paragraph.text.strip():
            chunks.append(paragraph.text.strip())
    for table in document.tables:
        for row in table.rows:
            cells = [cell.text.strip().replace("\n", " ") for cell in row.cells]
            if any(cells):
                chunks.append(" | ".join(cells))
    return "\n".join(chunks)


def _extract_pdf_text(data: bytes) -> str:
    try:
        reader = PdfReader(io.BytesIO(data))
        if reader.is_encrypted:
            try:
                if reader.decrypt("") == 0:
                    raise AppError(400, "invalid_file", "Encrypted PDF files are not supported.")
            except AppError:
                raise
            except Exception as exc:
                raise AppError(400, "invalid_file", "Encrypted PDF files are not supported.") from exc
        pages: list[str] = []
        for page in reader.pages:
            try:
                pages.append(page.extract_text() or "")
            except Exception:
                pages.append("")
        return "\n\n".join(p.strip() for p in pages if p.strip())
    except AppError:
        raise
    except Exception as exc:
        raise AppError(400, "invalid_file", "Could not read PDF file.") from exc


def _extract_xlsx_text(data: bytes) -> str:
    try:
        workbook = openpyxl.load_workbook(io.BytesIO(data), read_only=True, data_only=True)
    except Exception as exc:
        raise AppError(400, "invalid_file", "Could not read XLSX file.") from exc
    lines: list[str] = []
    try:
        for sheet in workbook.worksheets:
            lines.append(f"## Sheet: {sheet.title}")
            row_count = 0
            for row in sheet.iter_rows(values_only=True):
                if row_count >= 3000:
                    lines.append("[Sheet truncated after 3000 rows]")
                    break
                values = ["" if cell is None else str(cell).strip() for cell in row[:40]]
                if any(values):
                    lines.append("\t".join(values).rstrip())
                    row_count += 1
    finally:
        try:
            workbook.close()
        except Exception:
            pass
    return "\n".join(lines)


def _extract_csv_text(data: bytes) -> str:
    text = decode_text(data)
    try:
        rows = list(csv.reader(io.StringIO(text)))
    except Exception:
        return text
    lines: list[str] = []
    for index, row in enumerate(rows):
        if index >= 3000:
            lines.append("[CSV truncated after 3000 rows]")
            break
        if any((cell or "").strip() for cell in row):
            lines.append("\t".join((cell or "").strip() for cell in row[:40]).rstrip())
    return "\n".join(lines)


def extract_text(data: bytes, ext: str) -> str:
    settings = get_settings()
    if ext in ("txt", "md"):
        text = decode_text(data)
    elif ext == "csv":
        text = _extract_csv_text(data)
    elif ext == "pdf":
        text = _extract_pdf_text(data)
    elif ext == "docx":
        text = _extract_docx_text(data)
    elif ext == "xlsx":
        text = _extract_xlsx_text(data)
    else:
        raise AppError(400, "unsupported_file_type", "Unsupported document type.")
    text = text.replace("\x00", "").strip()
    if len(text) > settings.max_extracted_chars:
        text = text[: settings.max_extracted_chars] + "\n\n[Content truncated]"
    return text
