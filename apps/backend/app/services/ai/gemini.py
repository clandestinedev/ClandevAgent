from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator
from urllib.parse import quote

from app.core.errors import ProviderError

from .base import GeneratedImage, ProviderAdapter, ProviderMessage, ResolvedAIConfig
from .http import (
    detect_image_mime,
    error_from_response,
    iter_sse_data,
    map_transport_error,
    new_client,
    provider_message_from_body,
)

PROVIDER_LABEL = "Gemini"


def _root(config: ResolvedAIConfig) -> str:
    return config.base_url.rstrip("/")


def _model_path(model_id: str) -> str:
    model = model_id.strip()
    if model.startswith("models/"):
        model = model[len("models/") :]
    return quote(model, safe="-._~")


def _headers(config: ResolvedAIConfig) -> dict[str, str]:
    # Header auth keeps the API key out of URLs, proxies and access logs.
    return {"x-goog-api-key": config.api_key, "Content-Type": "application/json"}


def _to_gemini_contents(messages: list[ProviderMessage]) -> list[dict]:
    out: list[dict] = []
    for msg in messages:
        parts: list[dict] = []
        if msg.content:
            parts.append({"text": msg.content})
        for image in msg.images:
            parts.append({"inline_data": {"mime_type": image.mime_type, "data": image.data_base64}})
        if not parts:
            parts.append({"text": "(empty)"})
        out.append({"role": "user" if msg.role == "user" else "model", "parts": parts})
    return out


def _extract_parts_text(payload: dict) -> str:
    candidates = payload.get("candidates") or []
    if not candidates:
        feedback = payload.get("promptFeedback") or {}
        if feedback.get("blockReason"):
            raise ProviderError("provider_error", "Gemini blocked the prompt (safety policy).")
        return ""
    parts = ((candidates[0] or {}).get("content") or {}).get("parts") or []
    return "".join(str(part.get("text", "")) for part in parts if isinstance(part, dict) and part.get("text"))


class GeminiAdapter(ProviderAdapter):
    async def test_connection(self, config: ResolvedAIConfig) -> float:
        started = time.perf_counter()
        url = f"{_root(config)}/models/{_model_path(config.model_id)}"
        try:
            async with new_client(20, 30) as client:
                response = await client.get(url, headers=_headers(config))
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
        url = f"{_root(config)}/models/{_model_path(config.model_id)}:streamGenerateContent?alt=sse"
        body = {
            "system_instruction": {"parts": [{"text": system}]},
            "contents": _to_gemini_contents(messages),
            "generationConfig": {"maxOutputTokens": max_tokens},
        }
        try:
            async with new_client(20, 180) as client:
                async with client.stream("POST", url, headers=_headers(config), json=body) as response:
                    if response.status_code >= 400:
                        await response.aread()
                        raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                    async for data in iter_sse_data(response):
                        try:
                            payload = json.loads(data)
                        except json.JSONDecodeError:
                            continue
                        if isinstance(payload, dict) and payload.get("error"):
                            raw = json.dumps({"error": payload["error"]}).encode()
                            raise ProviderError(
                                "provider_error",
                                provider_message_from_body(raw, config.api_key) or "Gemini stream error.",
                            )
                        text = _extract_parts_text(payload)
                        if text:
                            yield text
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
        url = f"{_root(config)}/models/{_model_path(config.model_id)}:generateContent"
        body = {
            "system_instruction": {"parts": [{"text": system}]},
            "contents": _to_gemini_contents(messages),
            "generationConfig": {"maxOutputTokens": max_tokens},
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
        return _extract_parts_text(payload)

    async def generate_image(self, config: ResolvedAIConfig, prompt: str) -> GeneratedImage:
        url = f"{_root(config)}/models/{_model_path(config.model_id)}:generateContent"
        body = {
            "contents": [{"role": "user", "parts": [{"text": prompt}]}],
            "generationConfig": {"responseModalities": ["TEXT", "IMAGE"]},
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
        candidates = payload.get("candidates") or []
        for candidate in candidates:
            parts = ((candidate or {}).get("content") or {}).get("parts") or []
            for part in parts:
                if not isinstance(part, dict):
                    continue
                inline = part.get("inlineData") or part.get("inline_data")
                if isinstance(inline, dict) and inline.get("data"):
                    try:
                        data = base64.b64decode(inline["data"])
                    except Exception:
                        continue
                    mime = str(inline.get("mimeType") or inline.get("mime_type") or detect_image_mime(data))
                    return GeneratedImage(data=data, mime_type=mime)
        raise ProviderError(
            "provider_error",
            "Gemini did not return an image. Use an image-capable model such as gemini-2.5-flash-image.",
        )
