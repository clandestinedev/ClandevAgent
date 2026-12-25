from __future__ import annotations

import json
from typing import Any

from app.db.models import User


def language_name(locale: str) -> str:
    return "Bahasa Indonesia" if locale == "id" else "English"


def ai_display_name(user: User) -> str:
    return (user.ai_nickname or "").strip() or "Clandev"


def user_display_name(user: User) -> str:
    return (user.nickname or "").strip() or (user.name or "").strip() or ("kamu" if user.locale == "id" else "there")


def build_system_prompt(
    user: User,
    locale: str,
    memories: list[str] | None = None,
    sources: list[dict[str, Any]] | None = None,
) -> str:
    ai_name = ai_display_name(user)
    user_name = user_display_name(user)
    lang = language_name(locale)
    lines = [
        f"You are {ai_name}, the AI assistant inside ClandevAgent by Clandev (https://clandev.id).",
        "You are precise, calm, practical, and honest. You help with chat, documents, research, and coding.",
        f"Always write your final answer in {lang}, matching the app language selected by the user, unless the user explicitly asks for another language.",
        f"Address the user as {user_name} when it feels natural, without overusing their name.",
        "Use clean Markdown: short paragraphs, bullets where useful, and fenced code blocks with a language tag for code. Never invent facts, sources, APIs, or file contents. If information is missing, say so clearly.",
    ]
    if user.memory_enabled and memories:
        lines.append("\nLong-term memory the user explicitly saved. Use it when relevant, do not repeat it unnecessarily:")
        for item in memories[:50]:
            lines.append(f"- {item}")
    if sources:
        lines.append(
            "\nWeb search results were retrieved for this turn. Use them when relevant and cite them inline as [1], [2], … matching the numbers below. Only cite the sources listed here; if they do not answer the question, say so."
        )
        for index, src in enumerate(sources, start=1):
            snippet = (src.get("snippet") or "").strip()
            lines.append(f"[{index}] {src.get('title')} — {src.get('url')}" + (f"\nSnippet: {snippet}" if snippet else ""))
    return "\n".join(lines)


def derive_chat_title(text: str, attachment_names: list[str] | None = None) -> str:
    import re

    cleaned = re.sub(r"[#*_`>\[\]()]+", " ", text or "")
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if cleaned:
        return (cleaned[:58] + "…") if len(cleaned) > 58 else cleaned
    names = attachment_names or []
    if names:
        first = names[0].rsplit(".", 1)[0]
        return first[:58] or "New conversation"
    return ""


def build_dropdoc_system_prompt(locale: str) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    return (
        "You are a meticulous document mapping engine inside ClandevAgent. "
        "Your job is to move facts from a SOURCE document into the blocks of a TEMPLATE without inventing anything. "
        f"Write labels, notes, and warnings in {lang}. Keep the mapped content in the source document's language. "
        "Return ONLY a single valid JSON object, with no markdown fences and no commentary."
    )


def build_dropdoc_user_prompt(
    *,
    locale: str,
    template_name: str,
    blocks: list[dict[str, Any]],
    writable_ids: list[str],
    source_text: str,
) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    context_blocks = [
        {
            "id": b.get("id"),
            "kind": b.get("kind"),
            "style": b.get("style") or "",
            "text": b.get("text") or "",
            "writable": b.get("id") in writable_ids,
        }
        for b in blocks
    ]
    schema = {
        "sections": [
            {
                "block_ids": ["p3"],
                "label": "Short section label",
                "content": "Mapped content for this block",
                "needs_input": False,
                "note": "",
                "source_excerpt": "Exact short quote from SOURCE if content came from it",
            }
        ],
        "warnings": ["Any unmapped source information or caveats"],
    }
    return f"""TEMPLATE NAME: {template_name}

TEMPLATE BLOCKS (in document order; headings are context, writable blocks are the ones you must map):
{json.dumps(context_blocks, ensure_ascii=False)}

SOURCE DOCUMENT:
<<<SOURCE
{source_text}
SOURCE>>>

Return a JSON object with this exact shape:
{json.dumps(schema, ensure_ascii=False)}

Rules:
1. Produce exactly ONE section for every writable block, in template order. `block_ids` must contain only that block's id.
2. `content` replaces the whole text of that template block:
   - If the block has a placeholder or a label like "Nama: {{{{nama}}}}" or "Nama: ____", keep the label and replace the placeholder with the mapped value, e.g. "Nama: Budi".
   - For a normal paragraph block, write the mapped paragraph(s); use "- " bullets for list blocks. For table_cell blocks write plain text only.
   - If a writable block is static boilerplate that needs no source data, return content "" and needs_input false so the original template text is preserved.
3. Never invent names, numbers, dates, addresses, IDs, or facts. Every fact must be supported by SOURCE. If a writable block requires information that is not in SOURCE, return content "", needs_input true, and a short note explaining what is missing (in {lang}).
4. `label` is a short human-readable label for the block (in {lang}). `note` explains a needs_input or an assumption; otherwise "".
5. `source_excerpt` is a short exact quote from SOURCE when content is derived from it; otherwise "".
6. Use `warnings` for important source content that had no matching template block, or template blocks that could not be mapped. Write warnings in {lang}.
7. Do not wrap the JSON in markdown code fences. Do not add keys outside the schema."""


def build_code_system_prompt(locale: str) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    return (
        "You are ClandevAgent Code, an expert pair programmer working inside a mobile coding workspace. "
        f"Write explanations in {lang}. Return ONLY a single valid JSON object, with no markdown fences and no commentary outside JSON."
    )


def build_code_user_prompt(
    *,
    locale: str,
    project_name: str,
    files: list[dict[str, str]],
    active_path: str | None,
    prompt: str,
) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    schema = {
        "explanation": "Short summary of what changed and why",
        "changes": [
            {
                "path": "relative/path.ext",
                "action": "create | update | delete",
                "content": "complete new file content (omit for delete)",
            }
        ],
    }
    return f"""PROJECT: {project_name}
ACTIVE FILE: {active_path or "(none)"}

PROJECT FILES:
{json.dumps(files, ensure_ascii=False)}

USER REQUEST:
{prompt}

Return a JSON object with this exact shape:
{json.dumps(schema, ensure_ascii=False)}

Rules:
1. Include ONLY files that must be created, updated, or deleted. For create/update, `content` must be the COMPLETE new file content, never a partial snippet, diff, or placeholder like "...".
2. Preserve existing behavior and style unless the request asks to change it. Use existing paths when updating files. Do not delete unrelated files.
3. This workspace previews static web projects directly: for web work keep index.html, styles.css and app.js working together without a build step or external npm packages unless the user explicitly asks for a different setup. Inline scripts or CDN links are fine when needed.
4. For Python projects use only the standard library unless the project already uses something else.
5. Write `explanation` in {lang}. If the request is only a question and no file edits are needed, return `"changes": []`.
6. `path` must be a relative path inside the project. Never use absolute paths or `..`.
7. Do not wrap the JSON in markdown fences. Do not add keys outside the schema."""


# ---------------------------------------------------------------------------
# Code agent (event-driven coding agent)
# ---------------------------------------------------------------------------


def build_agent_plan_system_prompt(locale: str) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    return (
        "You are ClandevAgent Code Planner, the planning tool of a coding agent inside a mobile workspace. "
        "You never see or reveal hidden reasoning; you only return a concise, safe work plan. "
        f"Write the summary and step instructions in {lang}. "
        "Return ONLY one valid JSON object with no markdown fences and no commentary."
    )


def build_agent_plan_user_prompt(
    *,
    locale: str,
    project_name: str,
    user_request: str,
    analysis: dict[str, Any],
    files: list[dict[str, str]],
    max_operations: int,
) -> str:
    payload = {
        "project_name": project_name,
        "user_request": user_request,
        "analysis": analysis,
        "files": files,
        "max_operations": max_operations,
        "locale": locale,
    }
    schema = {
        "summary": "One short sentence describing what the plan will do",
        "operations": [
            {
                "path": "relative/path.ext",
                "action": "create | update | delete",
                "instruction": "Clear instruction for the file writer model. Not needed for delete.",
            }
        ],
    }
    return (
        "AGENT_PLAN_REQUEST\n"
        + json.dumps(payload, ensure_ascii=False)
        + "\n\nReturn JSON with this exact shape:\n"
        + json.dumps(schema, ensure_ascii=False)
        + f"\n\nRules: at most {max_operations} operations. Use only relative paths inside the project. "
        "Prefer small focused edits. Use action 'delete' only when the user explicitly asks to remove a file; deletions need user approval. "
        "For static web projects keep index.html, styles.css and app.js working together without a build step. "
        "If the request needs no file changes, return an empty operations list. Do not wrap JSON in markdown fences."
    )


def build_agent_file_system_prompt(locale: str) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    return (
        "You are ClandevAgent Code File Writer. You write the COMPLETE content of one file. "
        "Output ONLY the raw file content with no markdown fences, no JSON, and no explanation before or after. "
        f"Keep comments concise and in {lang} when helpful. Never invent APIs that do not exist in the project context."
    )


def build_agent_file_user_prompt(
    *,
    path: str,
    action: str,
    instruction: str,
    existing_content: str | None,
    repair: bool,
    user_request: str,
    project_name: str,
    errors: list[str] | None = None,
) -> str:
    payload = {
        "path": path,
        "action": action,
        "instruction": instruction,
        "existing_content": existing_content or "",
        "repair": repair,
        "user_request": user_request,
        "project_name": project_name,
        "errors": errors or [],
    }
    return (
        "AGENT_FILE_REQUEST\n"
        + json.dumps(payload, ensure_ascii=False)
        + "\n\nWrite the complete new content for this file now. Output raw file content only."
    )


def build_agent_repair_system_prompt(locale: str) -> str:
    lang = "Bahasa Indonesia" if locale == "id" else "English"
    return (
        "You are ClandevAgent Code Debugger. You receive real tool output (test/build errors) from the coding workspace. "
        f"Decide the minimal operations that fix the errors. Write the summary in {lang}. "
        "Return ONLY one valid JSON object with no markdown fences and no commentary."
    )


def build_agent_repair_user_prompt(
    *,
    locale: str,
    user_request: str,
    errors: list[str],
    test_output: str,
    files: list[dict[str, str]],
    previous_operations: list[dict[str, Any]],
    max_operations: int,
) -> str:
    payload = {
        "user_request": user_request,
        "errors": errors,
        "test_output": test_output[:8000],
        "files": files,
        "previous_operations": previous_operations,
        "max_operations": max_operations,
        "locale": locale,
    }
    schema = {
        "summary": "Short explanation of the fix",
        "operations": [{"path": "relative/path.ext", "action": "update | create", "instruction": "What to fix"}],
    }
    return (
        "AGENT_REPAIR_REQUEST\n"
        + json.dumps(payload, ensure_ascii=False)
        + "\n\nReturn JSON with this exact shape:\n"
        + json.dumps(schema, ensure_ascii=False)
        + "\n\nRules: only create/update files inside the project; never use absolute paths or '..'. "
        "Fix the root cause of the reported errors. Do not wrap JSON in markdown fences."
    )
