from __future__ import annotations

import json
import time
from collections.abc import AsyncIterator

from app.core.errors import ProviderError

from .base import GeneratedImage, ProviderAdapter, ProviderMessage, ResolvedAIConfig
from .http import (
    error_from_response,
    iter_sse_data,
    map_transport_error,
    new_client,
    provider_message_from_body,
)

PROVIDER_LABEL = "Anthropic"
ANTHROPIC_VERSION = "2023-06-01"


def _root(config: ResolvedAIConfig) -> str:
    base = config.base_url.rstrip("/")
    if base.endswith("/messages"):
        base = base[: -len("/messages")]
    return base.rstrip("/")


def _headers(config: ResolvedAIConfig, stream: bool = False) -> dict[str, str]:
    headers = {
        "x-api-key": config.api_key,
        "anthropic-version": ANTHROPIC_VERSION,
        "Content-Type": "application/json",
    }
    if stream:
        headers["Accept"] = "text/event-stream"
    return headers


def _to_anthropic_messages(messages: list[ProviderMessage]) -> list[dict]:
    out: list[dict] = []
    for msg in messages:
        blocks: list[dict] = []
        for image in msg.images:
            blocks.append(
                {
                    "type": "image",
                    "source": {"type": "base64", "media_type": image.mime_type, "data": image.data_base64},
                }
            )
        if msg.content:
            blocks.append({"type": "text", "text": msg.content})
        if not blocks:
            blocks.append({"type": "text", "text": "(empty)"})
        out.append({"role": "user" if msg.role == "user" else "assistant", "content": blocks})
    return out


class AnthropicAdapter(ProviderAdapter):
    async def test_connection(self, config: ResolvedAIConfig) -> float:
        started = time.perf_counter()
        url = f"{_root(config)}/messages"
        body = {
            "model": config.model_id,
            "max_tokens": 1,
            "messages": [{"role": "user", "content": "ping"}],
        }
        try:
            async with new_client(20, 30) as client:
                response = await client.post(url, headers=_headers(config), json=body)
                if response.status_code >= 400:
                    raise error_from_response(response, config.api_key, PROVIDER_LABEL)
        except ProviderError:
            raise
        except Exception as exc:
            raise map_transport_error(exc, PROVIDER_LABEL) from exc
        return round((time.perf_counter() - started) * 1000, 1)

    async def stream_chat(
        self,
        config: ResolvedAIConfig,
        system: str,
        messages: list[ProviderMessage],
        max_tokens: int = 4096,
    ) -> AsyncIterator[str]:
        url = f"{_root(config)}/messages"
        body = {
            "model": config.model_id,
            "max_tokens": max_tokens,
            "system": system,
            "messages": _to_anthropic_messages(messages),
            "stream": True,
        }
        try:
            async with new_client(20, 180) as client:
                async with client.stream("POST", url, headers=_headers(config, stream=True), json=body) as response:
                    if response.status_code >= 400:
                        await response.aread()
                        raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                    async for data in iter_sse_data(response):
                        try:
                            payload = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        event_type = payload.get("type")
                        if event_type == "error":
                            err = payload.get("error") or {}
                            raw = json.dumps({"error": {"message": err.get("message", "Stream error")}}).encode()
                            raise ProviderError(
                                "provider_error",
                                provider_message_from_body(raw, config.api_key) or "Anthropic stream error.",
                            )
                        if event_type == "content_block_delta":
                            delta = payload.get("delta") or {}
                            if delta.get("type") == "text_delta" and delta.get("text"):
                                yield str(delta["text"])
                        elif event_type == "message_stop":
                            break
        except ProviderError:
            raise
        except Exception as exc:
            raise map_transport_error(exc, PROVIDER_LABEL) from exc

    async def complete(
        self,
        config: ResolvedAIConfig,
        system: str,
        messages: list[ProviderMessage],
        max_tokens: int = 4096,
    ) -> str:
        url = f"{_root(config)}/messages"
        body = {
            "model": config.model_id,
            "max_tokens": max_tokens,
            "system": system,
            "messages": _to_anthropic_messages(messages),
        }
        try:
            async with new_client(20, 180) as client:
                response = await client.post(url, headers=_headers(config), json=body)
                if response.status_code >= 400:
                    raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                payload = response.json()
        except ProviderError:
            raise
        except Exception as exc:
            raise map_transport_error(exc, PROVIDER_LABEL) from exc
        parts = payload.get("content") or []
        return "".join(str(p.get("text", "")) for p in parts if isinstance(p, dict) and p.get("type") == "text")

    async def generate_image(self, config: ResolvedAIConfig, prompt: str) -> GeneratedImage:
        raise ProviderError(
            "image_generation_not_supported",
            "Anthropic Messages API does not support image generation. Use an OpenAI-compatible or Gemini image model.",
        )
