from __future__ import annotations

import base64
import json
import time
from collections.abc import AsyncIterator

import httpx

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

PROVIDER_LABEL = "OpenAI-compatible provider"


def _root(config: ResolvedAIConfig) -> str:
    base = config.base_url.rstrip("/")
    for suffix in ("/chat/completions", "/images/generations", "/models"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break
    return base.rstrip("/")


def _to_openai_messages(system: str, messages: list[ProviderMessage]) -> list[dict]:
    out: list[dict] = [{"role": "system", "content": system}]
    for msg in messages:
        if msg.images:
            parts: list[dict] = []
            if msg.content:
                parts.append({"type": "text", "text": msg.content})
            for image in msg.images:
                parts.append(
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{image.mime_type};base64,{image.data_base64}"},
                    }
                )
            out.append({"role": msg.role, "content": parts})
        else:
            out.append({"role": msg.role, "content": msg.content})
    return out


def _extract_text(content) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        pieces: list[str] = []
        for part in content:
            if isinstance(part, dict):
                text = part.get("text")
                if isinstance(text, str):
                    pieces.append(text)
        return "".join(pieces)
    return ""


def _completion_payload(payload: object, *, streaming: bool = False) -> str:
    if not isinstance(payload, dict):
        raise ProviderError("provider_invalid_envelope", "The provider returned an unexpected response.")
    if payload.get("error") or payload.get("success") is False:
        raise ProviderError("provider_error", "The provider reported an inference error.")
    result = payload.get("result", payload)
    if isinstance(result, str):
        return result
    if not isinstance(result, dict):
        raise ProviderError("provider_invalid_envelope", "The provider returned an unexpected response.")
    response = result.get("response")
    if isinstance(response, str):
        return response
    choices = result.get("choices")
    if not isinstance(choices, list):
        raise ProviderError("provider_invalid_envelope", "The provider returned an unexpected response.")
    if not choices:
        return ""
    choice = choices[0]
    if not isinstance(choice, dict):
        raise ProviderError("provider_invalid_envelope", "The provider returned an unexpected response.")
    if choice.get("finish_reason") == "length":
        raise ProviderError("output_truncated", "The provider reached its output limit.")
    message = choice.get("delta" if streaming else "message") or {}
    if not isinstance(message, dict):
        raise ProviderError("provider_invalid_envelope", "The provider returned an unexpected message.")
    if choice.get("finish_reason") == "content_filter" or message.get("refusal"):
        raise ProviderError("provider_refused", "The provider declined the request.")
    if message.get("tool_calls"):
        raise ProviderError("provider_unexpected_tools", "The provider returned tools for a text request.")
    return _extract_text(message.get("content")) or _extract_text(choice.get("text"))


class OpenAICompatibleAdapter(ProviderAdapter):
    async def test_connection(self, config: ResolvedAIConfig) -> float:
        started = time.perf_counter()
        root = _root(config)
        headers = {"Authorization": f"Bearer {config.api_key}", "Content-Type": "application/json"}
        try:
            async with new_client(20, 30) as client:
                listed_ids: list[str] = []
                use_chat_fallback = True
                resp = await client.get(f"{root}/models", headers=headers)
                if resp.status_code == 200:
                    try:
                        payload = resp.json()
                        listed_ids = [
                            str(item.get("id"))
                            for item in (payload.get("data") or [])
                            if isinstance(item, dict) and item.get("id")
                        ]
                    except Exception:
                        listed_ids = []
                    if not listed_ids or config.model_id in listed_ids:
                        return round((time.perf_counter() - started) * 1000, 1)
                elif resp.status_code in (401, 403, 429):
                    raise error_from_response(resp, config.api_key, PROVIDER_LABEL)
                elif resp.status_code not in (404, 405):
                    # Some gateways reject GET /models with 400; rely on the chat probe.
                    pass

                if use_chat_fallback:
                    body = {
                        "model": config.model_id,
                        "messages": [{"role": "user", "content": "ping"}],
                        "stream": False,
                        "max_tokens": 16,
                    }
                    chat = await client.post(f"{root}/chat/completions", headers=headers, json=body)
                    if chat.status_code == 400 and "max_tokens" in provider_message_from_body(
                        chat.content, config.api_key
                    ).lower():
                        body.pop("max_tokens", None)
                        body["max_completion_tokens"] = 16
                        chat = await client.post(f"{root}/chat/completions", headers=headers, json=body)
                    if chat.status_code >= 400:
                        raise error_from_response(chat, config.api_key, PROVIDER_LABEL)
                    return round((time.perf_counter() - started) * 1000, 1)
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
        url = f"{_root(config)}/chat/completions"
        headers = {
            "Authorization": f"Bearer {config.api_key}",
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        }
        body = {
            "model": config.model_id,
            "messages": _to_openai_messages(system, messages),
            "stream": True,
            "max_tokens": max_tokens,
        }
        try:
            async with new_client(20, 180) as client:
                async with client.stream("POST", url, headers=headers, json=body) as response:
                    if response.status_code >= 400:
                        await response.aread()
                        raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                    if "text/event-stream" not in response.headers.get("content-type", ""):
                        try:
                            payload = json.loads(await response.aread())
                        except json.JSONDecodeError as exc:
                            raise ProviderError("provider_invalid_json", "The provider returned invalid JSON.") from exc
                        text = _completion_payload(payload)
                        if not text.strip():
                            raise ProviderError("provider_empty_response", "The provider returned no text.")
                        yield text
                        return
                    received_text = False
                    async for data in iter_sse_data(response):
                        if data.strip() == "[DONE]":
                            break
                        try:
                            payload = json.loads(data)
                        except json.JSONDecodeError as exc:
                            raise ProviderError("provider_invalid_json", "The provider stream returned invalid JSON.") from exc
                        text = _completion_payload(payload, streaming=True)
                        if text:
                            received_text |= bool(text.strip())
                            yield text
                    if not received_text:
                        raise ProviderError("provider_empty_response", "The provider returned no text.")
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
        url = f"{_root(config)}/chat/completions"
        headers = {"Authorization": f"Bearer {config.api_key}", "Content-Type": "application/json"}
        body = {
            "model": config.model_id,
            "messages": _to_openai_messages(system, messages),
            "stream": False,
            "max_tokens": max_tokens,
        }
        try:
            async with new_client(20, 180) as client:
                response = await client.post(url, headers=headers, json=body)
                if response.status_code >= 400:
                    raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                try:
                    payload = response.json()
                except ValueError as exc:
                    raise ProviderError("provider_invalid_json", "The provider returned invalid JSON.") from exc
        except ProviderError:
            raise
        except httpx.HTTPError as exc:
            raise map_transport_error(exc, PROVIDER_LABEL) from exc
        text = _completion_payload(payload)
        if not text.strip():
            raise ProviderError("provider_empty_response", "The provider returned no text.")
        return text

    async def generate_image(self, config: ResolvedAIConfig, prompt: str) -> GeneratedImage:
        url = f"{_root(config)}/images/generations"
        headers = {"Authorization": f"Bearer {config.api_key}", "Content-Type": "application/json"}
        body: dict = {"model": config.model_id, "prompt": prompt, "n": 1, "size": "1024x1024", "response_format": "b64_json"}
        try:
            async with new_client(20, 180) as client:
                response = await client.post(url, headers=headers, json=body)
                if response.status_code == 400 and "response_format" in provider_message_from_body(
                    response.content, config.api_key
                ).lower():
                    body.pop("response_format", None)
                    response = await client.post(url, headers=headers, json=body)
                if response.status_code >= 400:
                    raise error_from_response(response, config.api_key, PROVIDER_LABEL)
                try:
                    payload = response.json()
                except Exception as exc:
                    raise ProviderError("provider_error", "The image provider returned an invalid response.") from exc
                items = payload.get("data") or []
                if not items or not isinstance(items[0], dict):
                    raise ProviderError("provider_error", "The image provider returned no image.")
                item = items[0]
                if item.get("b64_json"):
                    raw_b64 = str(item["b64_json"])
                    if raw_b64.startswith("data:") and "," in raw_b64:
                        header, raw_b64 = raw_b64.split(",", 1)
                        mime = header[5:].split(";")[0] or "image/png"
                        return GeneratedImage(data=base64.b64decode(raw_b64), mime_type=mime)
                    data = base64.b64decode(raw_b64)
                    return GeneratedImage(data=data, mime_type=detect_image_mime(data))
                if item.get("url"):
                    image_url = str(item["url"])
                    if not image_url.startswith("https://"):
                        raise ProviderError("provider_error", "The image provider returned an unsupported URL.")
                    download = await client.get(image_url)
                    if download.status_code >= 400:
                        raise ProviderError("provider_error", "Could not download the generated image.")
                    data = download.content
                    mime = download.headers.get("content-type", "").split(";")[0] or detect_image_mime(data)
                    return GeneratedImage(data=data, mime_type=mime)
                raise ProviderError("provider_error", "The image provider returned no usable image.")
        except ProviderError:
            raise
        except Exception as exc:
            raise map_transport_error(exc, PROVIDER_LABEL) from exc
