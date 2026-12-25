from __future__ import annotations

import io
import os
from typing import Any
from xml.sax.saxutils import escape

import docx
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_COLOR_INDEX
from docx.shared import Pt, RGBColor
from docx.table import Table, _Cell
from docx.text.paragraph import Paragraph
from reportlab.lib import colors as rl_colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Paragraph as RLParagraph, SimpleDocTemplate, Spacer, Table as RLTable, TableStyle

from app.core.errors import AppError

from .extract import (
    PLACEHOLDER_RE,
    decode_text,
    ext_of,
    extract_text,
    mime_for_ext,
    sanitize_filename,
    validate_extension,
)

TEMPLATE_FORMAT_BY_EXT = {
    "docx": "docx",
    "pdf": "pdf",
    "txt": "text",
    "md": "text",
    "csv": "sheet",
    "xlsx": "sheet",
}


def _has_placeholder(text: str) -> bool:
    return bool(PLACEHOLDER_RE.search(text or ""))


def _is_heading_style(style_name: str | None) -> bool:
    style = (style_name or "").strip().lower()
    return style in {"title", "subtitle"} or style.startswith("heading")


def _is_list(text: str, style_name: str | None = None) -> bool:
    style = (style_name or "").lower()
    if "list" in style:
        return True
    stripped = text.lstrip()
    return bool(
        stripped.startswith(("- ", "* ", "+ ", "• ")) or (stripped[:3].rstrip(".)").isdigit() and len(stripped) > 3)
    )


def _plain_block(block_id: str, text: str, kind_override: str | None = None, style: str | None = None) -> dict[str, Any]:
    placeholder = _has_placeholder(text)
    if kind_override:
        kind = kind_override
    elif placeholder:
        kind = "placeholder"
    elif _is_heading_style(style):
        kind = "heading"
    elif _is_list(text, style):
        kind = "list"
    else:
        kind = "paragraph"
    return {
        "id": block_id,
        "kind": kind,
        "style": style,
        "text": text[:5000],
        "placeholder": placeholder,
    }


def parse_docx_blocks(document: docx.Document) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    paragraph_counter = 0
    table_counter = 0
    for child in document.element.body.iterchildren():
        tag = child.tag.split("}")[-1] if isinstance(child.tag, str) else ""
        if tag == "p":
            paragraph = Paragraph(child, document)
            text = paragraph.text.strip()
            if not text:
                continue
            style_name = paragraph.style.name if paragraph.style is not None else ""
            blocks.append(_plain_block(f"p{paragraph_counter}", text, style=style_name))
            paragraph_counter += 1
        elif tag == "tbl":
            table = Table(child, document)
            for r_idx, row in enumerate(table.rows):
                for c_idx, cell in enumerate(row.cells):
                    text = "\n".join(p.text.strip() for p in cell.paragraphs if p.text.strip()).strip()
                    if not text:
                        continue
                    block = _plain_block(f"t{table_counter}:r{r_idx}:c{c_idx}", text, style="Table Cell")
                    block["kind"] = "table_cell"
                    blocks.append(block)
            table_counter += 1
        if len(blocks) >= 600:
            break
    return blocks


def parse_text_blocks(text: str) -> list[dict[str, Any]]:
    blocks: list[dict[str, Any]] = []
    for index, raw_line in enumerate(text.splitlines()):
        line = raw_line.strip()
        if not line:
            continue
        if len(blocks) >= 600:
            break
        if line.startswith("## Sheet:"):
            blocks.append(
                {"id": f"l{index}", "kind": "heading", "style": "Sheet", "text": line[3:].strip(), "placeholder": False}
            )
            continue
        heading = None
        style = None
        if line.startswith("#"):
            hashes = len(line) - len(line.lstrip("#"))
            if 1 <= hashes <= 6 and len(line) > hashes and line[hashes] == " ":
                heading = line[hashes:].strip()
                style = f"Heading {hashes}"
        if heading is not None:
            blocks.append(
                {
                    "id": f"l{index}",
                    "kind": "heading",
                    "style": style,
                    "text": heading[:5000],
                    "placeholder": _has_placeholder(heading),
                }
            )
        else:
            blocks.append(_plain_block(f"l{index}", line))
    return blocks


def build_template_structure(filename: str, data: bytes) -> tuple[dict[str, Any], str]:
    ext = validate_extension(filename, {"docx", "pdf", "txt", "md", "csv", "xlsx"})
    extracted_text = extract_text(data, ext)
    fmt = TEMPLATE_FORMAT_BY_EXT[ext]
    if ext == "docx":
        try:
            document = docx.Document(io.BytesIO(data))
        except Exception as exc:
            raise AppError(400, "invalid_file", "Could not read DOCX template.") from exc
        blocks = parse_docx_blocks(document)
    else:
        blocks = parse_text_blocks(extracted_text)
    return {"format": fmt, "blocks": blocks}, extracted_text


def writable_blocks(structure: dict[str, Any] | None) -> list[dict[str, Any]]:
    blocks = (structure or {}).get("blocks") or []
    out: list[dict[str, Any]] = []
    for block in blocks:
        if not isinstance(block, dict):
            continue
        kind = block.get("kind")
        if kind == "heading":
            continue
        out.append(block)
    return out


# ---------------------------------------------------------------------------
# DOCX preserving writer
# ---------------------------------------------------------------------------


def _iter_docx_targets(document: docx.Document) -> dict[str, Paragraph | _Cell]:
    targets: dict[str, Paragraph | _Cell] = {}
    paragraph_counter = 0
    table_counter = 0
    for child in document.element.body.iterchildren():
        tag = child.tag.split("}")[-1] if isinstance(child.tag, str) else ""
        if tag == "p":
            paragraph = Paragraph(child, document)
            if paragraph.text.strip():
                targets[f"p{paragraph_counter}"] = paragraph
                paragraph_counter += 1
        elif tag == "tbl":
            table = Table(child, document)
            for r_idx, row in enumerate(table.rows):
                for c_idx, cell in enumerate(row.cells):
                    text = "\n".join(p.text.strip() for p in cell.paragraphs if p.text.strip()).strip()
                    if text:
                        targets[f"t{table_counter}:r{r_idx}:c{c_idx}"] = cell
            table_counter += 1
    return targets


def _set_paragraph_text(paragraph: Paragraph, text: str, highlight: bool) -> None:
    runs = paragraph.runs
    if runs:
        first = runs[0]
        for extra in runs[1:]:
            extra._element.getparent().remove(extra._element)
    else:
        first = paragraph.add_run()
    first.text = ""
    lines = text.split("\n")
    for index, line in enumerate(lines):
        if index > 0:
            first.add_break()
        first.add_text(line)
    first.font.highlight_color = WD_COLOR_INDEX.YELLOW if highlight else None


def _fill_cell(cell: _Cell, text: str, highlight: bool) -> None:
    paragraphs = cell.paragraphs
    first = paragraphs[0] if paragraphs else cell.add_paragraph()
    for extra in paragraphs[1:]:
        extra._element.getparent().remove(extra._element)
    _set_paragraph_text(first, text, highlight)


def missing_placeholder(locale: str, label: str) -> str:
    clean = (label or "").strip()[:80] or ("Bagian" if locale == "id" else "Section")
    if locale == "id":
        return f"[Perlu input: {clean}]"
    return f"[Needs input: {clean}]"


def _section_content(section: dict[str, Any], locale: str) -> tuple[str, bool]:
    content = str(section.get("content") or "").strip("\n")
    needs = bool(section.get("needs_input"))
    label = str(section.get("label") or "")
    if not content.strip():
        if needs:
            return missing_placeholder(locale, label), True
        return "", False
    return content, needs


def fill_docx_template(template_bytes: bytes, sections: list[dict[str, Any]], locale: str) -> bytes:
    try:
        document = docx.Document(io.BytesIO(template_bytes))
    except Exception as exc:
        raise AppError(400, "invalid_file", "Could not open the DOCX template.") from exc
    targets = _iter_docx_targets(document)
    for section in sections:
        block_ids = section.get("block_ids") or []
        if not block_ids:
            continue
        target = targets.get(str(block_ids[0]))
        if target is None:
            continue
        text, highlight = _section_content(section, locale)
        if not text:
            continue
        if isinstance(target, Paragraph):
            _set_paragraph_text(target, text, highlight)
        else:
            _fill_cell(target, text, highlight)
    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


def build_docx_from_sections(template_name: str, sections: list[dict[str, Any]], locale: str) -> bytes:
    document = docx.Document()
    styles = document.styles
    normal = styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    heading0 = styles["Title"]
    heading0.font.color.rgb = RGBColor(0x1F, 0x14, 0x3D)
    document.add_paragraph(template_name or ("Dokumen" if locale == "id" else "Document"), style="Title")
    wrote_any = False
    for section in sections:
        text, highlight = _section_content(section, locale)
        if not text:
            continue
        wrote_any = True
        label = str(section.get("label") or "").strip()
        if label:
            label_para = document.add_paragraph()
            label_run = label_para.add_run(label)
            label_run.bold = True
            label_run.font.size = Pt(12)
            label_run.font.color.rgb = RGBColor(0x5B, 0x21, 0xB6)
            label_para.paragraph_format.space_before = Pt(12)
            label_para.paragraph_format.space_after = Pt(3)
            label_para.paragraph_format.keep_with_next = True
        lines = text.split("\n")
        for line in lines:
            paragraph = document.add_paragraph()
            paragraph.paragraph_format.space_after = Pt(4)
            run = paragraph.add_run(line)
            if highlight:
                run.font.highlight_color = WD_COLOR_INDEX.YELLOW
    if not wrote_any:
        document.add_paragraph(
            "Belum ada isi yang dipetakan dari dokumen sumber."
            if locale == "id"
            else "No content has been mapped from the source document yet."
        )
    output = io.BytesIO()
    document.save(output)
    return output.getvalue()


def export_docx(
    *,
    template_name: str,
    template_bytes: bytes | None,
    sections: list[dict[str, Any]],
    locale: str,
) -> bytes:
    if template_bytes is not None:
        try:
            return fill_docx_template(template_bytes, sections, locale)
        except AppError:
            raise
        except Exception as exc:
            raise AppError(500, "export_failed", "Could not build the DOCX export.") from exc
    try:
        return build_docx_from_sections(template_name, sections, locale)
    except Exception as exc:
        raise AppError(500, "export_failed", "Could not build the DOCX export.") from exc


# ---------------------------------------------------------------------------
# PDF writer
# ---------------------------------------------------------------------------

_PDF_FONT: tuple[str, str] | None = None


def _ensure_pdf_fonts() -> tuple[str, str]:
    global _PDF_FONT
    if _PDF_FONT is not None:
        return _PDF_FONT
    regular_candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
    ]
    bold_candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
        "/Library/Fonts/Arial Unicode.ttf",
    ]
    regular = next((p for p in regular_candidates if os.path.isfile(p)), None)
    bold = next((p for p in bold_candidates if os.path.isfile(p)), None)
    if regular:
        try:
            pdfmetrics.registerFont(TTFont("ClandevSans", regular))
            if bold:
                pdfmetrics.registerFont(TTFont("ClandevSans-Bold", bold))
            else:
                pdfmetrics.registerFont(TTFont("ClandevSans-Bold", regular))
            _PDF_FONT = ("ClandevSans", "ClandevSans-Bold")
            return _PDF_FONT
        except Exception:
            pass
    _PDF_FONT = ("Helvetica", "Helvetica-Bold")
    return _PDF_FONT


def export_pdf(*, template_name: str, sections: list[dict[str, Any]], locale: str) -> bytes:
    regular, bold = _ensure_pdf_fonts()
    buffer = io.BytesIO()
    doc = SimpleDocTemplate(
        buffer,
        pagesize=A4,
        leftMargin=20 * mm,
        rightMargin=20 * mm,
        topMargin=18 * mm,
        bottomMargin=18 * mm,
        title=template_name or "ClandevAgent document",
        author="ClandevAgent",
    )
    base = getSampleStyleSheet()
    title_style = ParagraphStyle(
        "ClandevTitle",
        parent=base["Title"],
        fontName=bold,
        fontSize=20,
        leading=26,
        textColor=rl_colors.HexColor("#1F143D"),
        alignment=TA_LEFT,
        spaceAfter=10,
    )
    label_style = ParagraphStyle(
        "ClandevLabel",
        parent=base["Heading2"],
        fontName=bold,
        fontSize=11.5,
        leading=16,
        textColor=rl_colors.HexColor("#5B21B6"),
        spaceBefore=11,
        spaceAfter=4,
    )
    body_style = ParagraphStyle(
        "ClandevBody",
        parent=base["BodyText"],
        fontName=regular,
        fontSize=10.2,
        leading=15.5,
        textColor=rl_colors.HexColor("#17141F"),
        spaceAfter=5,
    )
    placeholder_style = ParagraphStyle(
        "ClandevMissing",
        parent=body_style,
        fontName=bold,
        textColor=rl_colors.HexColor("#92400E"),
    )

    story: list[Any] = [RLParagraph(escape(template_name or ("Dokumen" if locale == "id" else "Document")), title_style)]
    wrote_any = False
    for section in sections:
        text, highlight = _section_content(section, locale)
        if not text:
            continue
        wrote_any = True
        label = str(section.get("label") or "").strip()
        if label:
            story.append(RLParagraph(escape(label), label_style))
        if highlight:
            inner = RLParagraph(escape(text).replace("\n", "<br/>"), placeholder_style)
            box = RLTable([[inner]], colWidths=[doc.width])
            box.setStyle(
                TableStyle(
                    [
                        ("BACKGROUND", (0, 0), (-1, -1), rl_colors.HexColor("#FEF3C7")),
                        ("BOX", (0, 0), (-1, -1), 0.6, rl_colors.HexColor("#F59E0B")),
                        ("LEFTPADDING", (0, 0), (-1, -1), 9),
                        ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                        ("TOPPADDING", (0, 0), (-1, -1), 7),
                        ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                    ]
                )
            )
            story.append(box)
            story.append(Spacer(1, 6))
        else:
            for line in text.split("\n"):
                stripped = line.strip()
                if not stripped:
                    story.append(Spacer(1, 4))
                    continue
                if stripped.startswith(("- ", "• ", "* ")):
                    story.append(RLParagraph("• " + escape(stripped[2:]), ParagraphStyle("bullet", parent=body_style, leftIndent=12)))
                else:
                    story.append(RLParagraph(escape(stripped), body_style))
    if not wrote_any:
        story.append(
            RLParagraph(
                "Belum ada isi yang dipetakan dari dokumen sumber."
                if locale == "id"
                else "No content has been mapped from the source document yet.",
                body_style,
            )
        )

    def _footer(canvas, document):
        canvas.saveState()
        canvas.setFont(regular, 8)
        canvas.setFillColor(rl_colors.HexColor("#6B7280"))
        canvas.drawString(20 * mm, 10 * mm, "ClandevAgent · clandev.id")
        canvas.drawRightString(A4[0] - 20 * mm, 10 * mm, str(document.page))
        canvas.restoreState()

    try:
        doc.build(story, onFirstPage=_footer, onLaterPages=_footer)
    except Exception as exc:
        raise AppError(500, "export_failed", "Could not build the PDF export.") from exc
    return buffer.getvalue()
