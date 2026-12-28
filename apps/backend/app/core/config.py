from __future__ import annotations

import base64
import hashlib
from functools import lru_cache
from typing import Literal

from cryptography.fernet import Fernet
from pydantic import AliasChoices, Field
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_JWT_SECRET = "dev-only-insecure-secret-change-me"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    app_name: str = "ClandevAgent API"
    app_env: Literal["development", "test", "production"] = "development"
    api_prefix: str = "/api/v1"
    database_url: str = "postgresql+asyncpg://clandev:clandev_dev_pw@127.0.0.1:55432/clandevagent"

    jwt_secret: str = DEV_JWT_SECRET
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 30
    refresh_token_expire_days: int = 30

    # Fernet key (urlsafe base64, 32 bytes). If empty in non-production, a key is derived from jwt_secret.
    encryption_key: str = Field(default="", validation_alias=AliasChoices("APP_ENCRYPTION_KEY", "encryption_key"))

    # Login with Gmail: one-time codes are delivered through Resend.
    resend_api_key: str = ""
    resend_api_url: str = "https://api.resend.com/emails"
    email_from: str = "noreply@clandev.id"
    email_from_name: str = "ClandevAgent"
    # Empty allows any valid email address; configure comma-separated domains to restrict.
    email_allowed_domains: str = ""
    email_code_ttl_minutes: int = 10
    email_code_resend_seconds: int = 60
    email_code_max_attempts: int = 5

    # Built-in free model: provisioned server-side for every signed-in user.
    # The API key stays on the server (never returned by the API, never committed).
    default_ai_enabled: bool = True
    default_ai_name: str = "Clandev Free"
    default_ai_provider: Literal["openai_compatible", "anthropic", "gemini"] = "openai_compatible"
    default_ai_base_url: str = "https://api.tokenrouter.com/v1"
    default_ai_api_key: str = ""
    default_ai_model_id: str = "deepseek/deepseek-v4.1-flash-1214-free"
    default_ai_capabilities: str = "streaming,code,agent_tools"

    cors_origins: str = (
        "http://localhost:8081,http://127.0.0.1:8081,http://localhost:8082,http://127.0.0.1:8082,"
        "http://localhost:19006,http://127.0.0.1:19006,http://localhost:3000,http://127.0.0.1:3000"
    )

    storage_backend: Literal["local", "s3"] = "local"
    storage_local_dir: str = "./storage_data"
    s3_endpoint_url: str = ""
    s3_access_key: str = ""
    s3_secret_key: str = ""
    s3_bucket: str = "clandevagent"
    s3_region: str = "us-east-1"

    max_upload_bytes: int = 20 * 1024 * 1024
    max_extracted_chars: int = 200_000
    max_chat_document_chars: int = 120_000
    max_history_document_chars: int = 20_000

    allow_private_ai_endpoints: bool = False
    tavily_api_key: str = ""
    tavily_api_url: str = "https://api.tavily.com/search"

    code_runner_enabled: bool = False
    code_runner_language: Literal["python", "javascript"] = "python"
    code_runner_image: str = "python:3.12-alpine"
    code_runner_timeout_seconds: int = 10
    code_runner_memory: str = "128m"
    code_runner_cpus: str = "0.5"

    # Code agent (event-driven coding agent). Limits keep the debug loop bounded.
    code_agent_max_iterations: int = 3
    code_agent_max_operations: int = 6
    code_agent_context_budget: int = 90_000
    code_agent_file_context_chars: int = 24_000

    file_access_token_minutes: int = 60

    @property
    def email_allowed_domain_list(self) -> list[str]:
        return [item.strip().lower() for item in self.email_allowed_domains.split(",") if item.strip()]

    @property
    def resend_configured(self) -> bool:
        return bool(self.resend_api_key.strip() and "@" in self.email_from.strip())

    @property
    def default_ai_capability_list(self) -> list[str]:
        allowed = ("streaming", "vision", "web_search", "image_generation", "code", "agent_tools")
        items = [item.strip() for item in self.default_ai_capabilities.split(",") if item.strip()]
        caps = [item for item in dict.fromkeys(items) if item in allowed]
        return caps or ["streaming"]

    @property
    def default_ai_configured(self) -> bool:
        return bool(
            self.default_ai_enabled
            and self.default_ai_api_key.strip()
            and self.default_ai_base_url.strip()
            and self.default_ai_model_id.strip()
        )

    @property
    def cors_origin_list(self) -> list[str]:
        return [item.strip() for item in self.cors_origins.split(",") if item.strip()]

    @property
    def resolved_encryption_key(self) -> str:
        if self.encryption_key:
            return self.encryption_key
        digest = hashlib.sha256(self.jwt_secret.encode("utf-8")).digest()
        return base64.urlsafe_b64encode(digest).decode("ascii")

    def validate_runtime_safety(self) -> None:
        if self.app_env != "production":
            return
        problems: list[str] = []
        if self.jwt_secret == DEV_JWT_SECRET or len(self.jwt_secret) < 32:
            problems.append("JWT_SECRET must be a strong random value in production")
        if not self.encryption_key:
            problems.append("APP_ENCRYPTION_KEY must be set in production")
        else:
            try:
                Fernet(self.encryption_key)
            except (ValueError, TypeError):
                problems.append("APP_ENCRYPTION_KEY must be a valid Fernet key")
        if not self.resend_configured:
            problems.append("RESEND_API_KEY and EMAIL_FROM must be set in production (Gmail OTP login uses Resend)")
        if self.allow_private_ai_endpoints:
            problems.append("ALLOW_PRIVATE_AI_ENDPOINTS must be false in production")
        if self.default_ai_enabled and not self.default_ai_configured:
            problems.append("DEFAULT_AI_API_KEY, DEFAULT_AI_BASE_URL, and DEFAULT_AI_MODEL_ID must be set when DEFAULT_AI_ENABLED is true")
        if problems:
            raise RuntimeError("Unsafe production configuration: " + "; ".join(problems))


@lru_cache
def get_settings() -> Settings:
    return Settings()
