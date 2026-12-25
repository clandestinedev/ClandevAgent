from __future__ import annotations

from app.core.security import decrypt_secret
from app.db.models import AIConfig

from .anthropic import AnthropicAdapter
from .base import ProviderAdapter, ResolvedAIConfig
from .gemini import GeminiAdapter
from .openai_compatible import OpenAICompatibleAdapter

_ADAPTERS: dict[str, ProviderAdapter] = {
    "openai_compatible": OpenAICompatibleAdapter(),
    "anthropic": AnthropicAdapter(),
    "gemini": GeminiAdapter(),
}


def get_adapter(provider: str) -> ProviderAdapter:
    adapter = _ADAPTERS.get(provider)
    if adapter is None:
        raise ValueError(f"Unsupported provider: {provider}")
    return adapter


def resolve_config(config: AIConfig) -> ResolvedAIConfig:
    return ResolvedAIConfig(
        id=str(config.id),
        name=config.name,
        provider=config.provider,
        base_url=config.base_url,
        api_key=decrypt_secret(config.api_key_encrypted),
        model_id=config.model_id,
        capabilities=list(config.capabilities or []),
    )
