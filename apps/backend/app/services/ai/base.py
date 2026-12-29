from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass, field


DOCUMENT_EXECUTION = {"native": False, "extraction": "server_text", "ocr": False, "maxContextChars": 14000}


@dataclass
class ResolvedAIConfig:
    id: str
    name: str
    provider: str
    base_url: str
    api_key: str
    model_id: str
    capabilities: list[str] = field(default_factory=list)

    def has(self, capability: str) -> bool:
        return capability in self.capabilities


@dataclass
class ImageInput:
    mime_type: str
    data_base64: str


@dataclass
class ProviderMessage:
    role: str  # "user" | "assistant"
    content: str
    images: list[ImageInput] = field(default_factory=list)


@dataclass
class GeneratedImage:
    data: bytes
    mime_type: str = "image/png"


class ProviderAdapter(ABC):
    @abstractmethod
    async def test_connection(self, config: ResolvedAIConfig) -> float:
        """Validate credentials and model; return latency in milliseconds or raise ProviderError."""

    @abstractmethod
    def stream_chat(
        self,
        config: ResolvedAIConfig,
        system: str,
        messages: list[ProviderMessage],
        max_tokens: int = 4096,
    ) -> AsyncIterator[str]:
        """Yield text deltas."""

    @abstractmethod
    async def complete(
        self,
        config: ResolvedAIConfig,
        system: str,
        messages: list[ProviderMessage],
        max_tokens: int = 4096,
    ) -> str:
        """Return the full answer as text."""

    @abstractmethod
    async def generate_image(self, config: ResolvedAIConfig, prompt: str) -> GeneratedImage:
        """Generate an image or raise ProviderError('image_generation_not_supported')."""
