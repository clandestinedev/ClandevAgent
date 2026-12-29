from __future__ import annotations

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

LocaleCode = Literal["id", "en"]
ProviderId = Literal["openai_compatible", "anthropic", "gemini"]
CapabilityId = Literal["streaming", "vision", "web_search", "image_generation", "code", "agent_tools"]


class ORMModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------------------
# Auth & users
# ---------------------------------------------------------------------------


class EmailCodeRequestIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)


class EmailCodeVerifyIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    code: str = Field(min_length=1, max_length=12)


class RegisterRequestIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class RegisterVerifyIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    code: str = Field(min_length=1, max_length=12)


class PasswordLoginIn(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=128)


class EmailCodeRequestOut(BaseModel):
    ok: bool = True
    expires_in: int
    resend_after: int


class RefreshIn(BaseModel):
    refresh_token: str = Field(min_length=10, max_length=500)


class LogoutIn(BaseModel):
    refresh_token: str | None = Field(default=None, max_length=500)


class UserOut(ORMModel):
    id: uuid.UUID
    email: str
    name: str
    avatar_url: str | None
    locale: LocaleCode
    nickname: str | None
    ai_nickname: str | None
    memory_enabled: bool
    created_at: datetime


class AuthOut(BaseModel):
    access_token: str
    refresh_token: str
    token_type: Literal["bearer"] = "bearer"
    expires_in: int
    user: UserOut


class UserUpdateIn(BaseModel):
    locale: LocaleCode | None = None
    nickname: str | None = Field(default=None, max_length=60)
    ai_nickname: str | None = Field(default=None, max_length=60)
    memory_enabled: bool | None = None
    name: str | None = Field(default=None, min_length=1, max_length=200)

    @field_validator("nickname", "ai_nickname")
    @classmethod
    def clean_nickname(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None


# ---------------------------------------------------------------------------
# Custom AI
# ---------------------------------------------------------------------------


class AIConfigCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    provider: ProviderId
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str = Field(min_length=4, max_length=500)
    model_id: str = Field(min_length=1, max_length=200)
    capabilities: list[CapabilityId] = Field(min_length=1)

    @field_validator("name", "base_url", "api_key", "model_id")
    @classmethod
    def strip_fields(cls, value: str) -> str:
        return value.strip()

    @field_validator("capabilities")
    @classmethod
    def unique_caps(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(value))


class AIConfigUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    provider: ProviderId | None = None
    base_url: str | None = Field(default=None, min_length=8, max_length=500)
    api_key: str | None = Field(default=None, max_length=500)
    model_id: str | None = Field(default=None, min_length=1, max_length=200)
    capabilities: list[CapabilityId] | None = Field(default=None, min_length=1)

    @field_validator("name", "base_url", "model_id")
    @classmethod
    def strip_optional(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value

    @field_validator("api_key")
    @classmethod
    def strip_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("capabilities")
    @classmethod
    def unique_caps(cls, value: list[str] | None) -> list[str] | None:
        return list(dict.fromkeys(value)) if value is not None else value


class AIConfigTestIn(BaseModel):
    id: uuid.UUID | None = None
    name: str | None = Field(default=None, max_length=100)
    provider: ProviderId
    base_url: str = Field(min_length=8, max_length=500)
    api_key: str | None = Field(default=None, max_length=500)
    model_id: str = Field(min_length=1, max_length=200)
    capabilities: list[CapabilityId] = Field(default_factory=lambda: ["streaming"])

    @field_validator("base_url", "model_id")
    @classmethod
    def strip_text(cls, value: str) -> str:
        return value.strip()

    @field_validator("api_key")
    @classmethod
    def strip_key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        return value.strip() or None


class AIConfigOut(ORMModel):
    id: uuid.UUID
    name: str
    provider: ProviderId
    base_url: str
    model_id: str
    capabilities: list[str]
    execution: dict[str, Any] | None = None
    has_api_key: bool = True
    is_system: bool = False
    created_at: datetime
    updated_at: datetime


class ConnectionTestOut(BaseModel):
    ok: bool
    message: str = ""
    latency_ms: float | None = None


# ---------------------------------------------------------------------------
# Files & attachments
# ---------------------------------------------------------------------------


class StoredFileOut(BaseModel):
    id: uuid.UUID
    original_name: str
    mime_type: str
    size_bytes: int
    kind: str
    created_at: datetime
    content_url: str | None = None
    document: dict[str, Any] | None = None


class AttachmentRefOut(BaseModel):
    file_id: uuid.UUID
    original_name: str
    mime_type: str
    size_bytes: int
    kind: Literal["image", "document"]
    content_url: str | None = None


class SourceOut(BaseModel):
    title: str
    url: str
    snippet: str | None = None


# ---------------------------------------------------------------------------
# Chat
# ---------------------------------------------------------------------------


class ChatCreateIn(BaseModel):
    title: str | None = Field(default=None, max_length=200)


class ChatRenameIn(BaseModel):
    title: str = Field(min_length=1, max_length=200)


class ChatOptionsIn(BaseModel):
    web_search: bool = False
    generate_image: bool = False


class ChatSendIn(BaseModel):
    content: str = Field(default="", max_length=40000)
    config_id: uuid.UUID
    attachment_ids: list[uuid.UUID] = Field(default_factory=list, max_length=6)
    options: ChatOptionsIn = Field(default_factory=ChatOptionsIn)


class RegenerateIn(BaseModel):
    message_id: uuid.UUID
    config_id: uuid.UUID
    options: ChatOptionsIn = Field(default_factory=ChatOptionsIn)


class ChatOut(BaseModel):
    id: uuid.UUID
    title: str
    model_config_id: uuid.UUID | None
    created_at: datetime
    updated_at: datetime
    last_message: str | None = None
    message_count: int | None = None


class MessageOut(BaseModel):
    id: uuid.UUID
    chat_id: uuid.UUID
    role: Literal["user", "assistant"]
    content: str
    status: Literal["complete", "stopped", "error"]
    model_config_id: uuid.UUID | None
    model_name: str | None
    attachments: list[AttachmentRefOut] = Field(default_factory=list)
    sources: list[SourceOut] = Field(default_factory=list)
    images: list[StoredFileOut] = Field(default_factory=list)
    error_text: str | None = None
    created_at: datetime


class ChatDetailOut(ChatOut):
    messages: list[MessageOut] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Memory
# ---------------------------------------------------------------------------


class MemoryIn(BaseModel):
    content: str = Field(min_length=1, max_length=2000)

    @field_validator("content")
    @classmethod
    def strip_content(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Memory cannot be empty")
        return cleaned


class MemoryOut(ORMModel):
    id: uuid.UUID
    content: str
    created_at: datetime
    updated_at: datetime


# ---------------------------------------------------------------------------
# Custom Doc
# ---------------------------------------------------------------------------


class TemplateBlockOut(BaseModel):
    id: str
    kind: str
    style: str | None = None
    text: str
    placeholder: bool = False


class TemplateStructureOut(BaseModel):
    format: str
    blocks: list[TemplateBlockOut] = Field(default_factory=list)


class DocumentTemplateOut(BaseModel):
    id: uuid.UUID
    name: str
    category: str
    description: str
    file: StoredFileOut
    structure: TemplateStructureOut
    extracted_text_preview: str
    is_favorite: bool
    is_default: bool
    created_at: datetime
    updated_at: datetime


class TemplateUpdateIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=160)
    category: str | None = Field(default=None, max_length=80)
    description: str | None = Field(default=None, max_length=2000)
    is_favorite: bool | None = None
    is_default: bool | None = None

    @field_validator("name", "category", "description")
    @classmethod
    def strip_meta(cls, value: str | None) -> str | None:
        return value.strip() if isinstance(value, str) else value


# ---------------------------------------------------------------------------
# Drop Doc
# ---------------------------------------------------------------------------


class DropDocJobCreateIn(BaseModel):
    source_file_id: uuid.UUID
    template_id: uuid.UUID | None = None
    model_config_id: uuid.UUID


class DropDocSectionIn(BaseModel):
    id: str = Field(min_length=1, max_length=80)
    block_ids: list[str] = Field(default_factory=list, max_length=20)
    label: str = Field(default="", max_length=300)
    content: str = Field(default="", max_length=60000)
    needs_input: bool = False
    note: str = Field(default="", max_length=2000)
    source_excerpt: str | None = Field(default=None, max_length=4000)


class DropDocResultIn(BaseModel):
    sections: list[DropDocSectionIn] = Field(default_factory=list, max_length=500)
    warnings: list[str] = Field(default_factory=list, max_length=50)


class DropDocJobOut(BaseModel):
    id: uuid.UUID
    status: Literal["queued", "reading", "mapping", "ready", "failed", "cancelled"]
    stage: str | None
    progress: int
    error: str | None
    source_file: StoredFileOut
    template_id: uuid.UUID | None
    template_name: str
    model_config_id: uuid.UUID | None
    result: DropDocResultIn | None
    coverage: dict[str, int] | None = None
    references: list[dict[str, str]] = Field(default_factory=list)
    questions: list[dict[str, Any]] = Field(default_factory=list)
    created_at: datetime
    updated_at: datetime


class DropDocExportIn(BaseModel):
    format: Literal["docx", "pdf"]


class DropDocQuestionIn(BaseModel):
    question: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=2000)]


# ---------------------------------------------------------------------------
# Code workspace
# ---------------------------------------------------------------------------


class CodeProjectCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    description: str = Field(default="", max_length=2000)
    template: str = Field(default="blank", min_length=1, max_length=64)

    @field_validator("name")
    @classmethod
    def strip_name(cls, value: str) -> str:
        if not value.strip() or not value.isprintable():
            raise ValueError("Invalid project name")
        return value.strip()


class CodeProjectOut(BaseModel):
    id: uuid.UUID
    name: str
    description: str
    file_count: int = 0
    created_at: datetime
    updated_at: datetime


class ProjectFileCreateIn(BaseModel):
    path: str = Field(min_length=1, max_length=300)
    content: str = Field(default="", max_length=500_000)


class ProjectFileUpdateIn(BaseModel):
    content: str = Field(max_length=500_000)
    expected_revision: datetime | None = None
    path: str | None = Field(default=None, min_length=1, max_length=300)


class ProjectFileOut(ORMModel):
    id: uuid.UUID
    path: str
    content: str
    language: str
    updated_at: datetime


class CodeAssistIn(BaseModel):
    prompt: str = Field(min_length=1, max_length=4000)
    model_config_id: uuid.UUID
    active_path: str | None = Field(default=None, max_length=300)

    @field_validator("prompt")
    @classmethod
    def strip_prompt(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Prompt cannot be empty")
        return cleaned


class CodeChangeOut(ORMModel):
    id: uuid.UUID
    path: str
    action: Literal["create", "update", "delete"]
    previous_content: str | None
    new_content: str | None
    status: Literal["pending", "applied", "rejected", "reverted"]


class CodeChangeSetOut(ORMModel):
    id: uuid.UUID
    project_id: uuid.UUID
    prompt: str
    explanation: str
    status: Literal["proposed", "applied", "rejected", "undone"]
    model_config_id: uuid.UUID | None
    changes: list[CodeChangeOut] = Field(default_factory=list)
    created_at: datetime
    applied_at: datetime | None = None
    undone_at: datetime | None = None
    requires_approval: bool = False
    agent_run_id: uuid.UUID | None = None


class ChangeSetApplyIn(BaseModel):
    # Explicit approval is mandatory when a change set deletes existing files.
    approve_destructive: bool = False


# ---------------------------------------------------------------------------
# Code agent activity system
# ---------------------------------------------------------------------------

AgentRunMode = Literal["agent", "chat"]
AgentRunStatus = Literal["queued", "running", "waiting_approval", "completed", "failed", "cancelled"]
AgentStepStatus = Literal["pending", "running", "completed", "failed", "skipped"]
AgentActivityCode = Literal[
    "thinking",
    "working",
    "planning",
    "reading_files",
    "analyzing_code",
    "creating_files",
    "editing_code",
    "searching",
    "installing_dependencies",
    "building",
    "testing",
    "debugging",
    "updating_preview",
]


class CodeAgentRunCreateIn(BaseModel):
    max_iterations: int | None = Field(default=None, ge=1, le=5)
    prompt: str = Field(min_length=1, max_length=4000)
    model_config_id: uuid.UUID

    @field_validator("prompt")
    @classmethod
    def strip_prompt(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Prompt cannot be empty")
        return cleaned


class CodeAgentStepOut(BaseModel):
    id: str
    title: str
    activity: str = "working"
    status: AgentStepStatus = "pending"
    files: list[str] = Field(default_factory=list)
    summary: str = ""
    error: str | None = None
    requires_approval: bool = False
    started_at: str | None = None
    finished_at: str | None = None


class CodeAgentFileOut(BaseModel):
    path: str
    action: Literal["create", "update", "delete"]
    additions: int = 0
    deletions: int = 0


class CodeAgentLogOut(BaseModel):
    ts: str
    level: Literal["info", "success", "warning", "error"] = "info"
    scope: str = "agent"
    message: str
    files: list[str] = Field(default_factory=list)


class CodeAgentRunOut(BaseModel):
    id: uuid.UUID
    project_id: uuid.UUID
    model_config_id: uuid.UUID | None
    retry_of: uuid.UUID | None = None
    mode: AgentRunMode
    prompt: str
    status: AgentRunStatus
    activity: AgentActivityCode | None = None
    summary: str = ""
    steps: list[CodeAgentStepOut] = Field(default_factory=list)
    logs: list[CodeAgentLogOut] = Field(default_factory=list)
    files: list[CodeAgentFileOut] = Field(default_factory=list)
    iterations: int = 0
    max_iterations: int = 3
    changeset_id: uuid.UUID | None = None
    requires_approval: bool = False
    error: str | None = None
    duration_ms: int | None = None
    last_event_seq: int = 0
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    updated_at: datetime


class CodeAgentEventOut(BaseModel):
    run_id: uuid.UUID
    task_id: str
    seq: int
    kind: str
    type: str
    timestamp: datetime
    status: AgentRunStatus | None = None
    activity: str | None = None
    stage_status: str | None = None
    summary: str = ""
    files: list[str] = Field(default_factory=list)
    data: dict[str, Any] = Field(default_factory=dict)


class CodeRunIn(BaseModel):
    entry_path: str = Field(min_length=1, max_length=300)


class RuntimeConfigOut(BaseModel):
    enabled: bool
    languages: list[str] = Field(default_factory=list)
    image: str | None = None


class RuntimeResultOut(BaseModel):
    ok: bool
    exit_code: int | None
    stdout: str
    stderr: str
    timed_out: bool
    duration_ms: int


class MessagePayload(BaseModel):
    messages: list[dict[str, Any]] = Field(default_factory=list)
