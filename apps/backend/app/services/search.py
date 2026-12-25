from __future__ import annotations

import logging

from app.core.config import get_settings
from app.core.errors import AppError, ProviderError
from app.services.ai.http import map_transport_error, new_client

logger = logging.getLogger(__name__)

TAVILY_URL = "https://api.tavily.com/search"


async def web_search(query: str, max_results: int = 5) -> list[dict[str, str]]:
    """Search the web through Tavily. Requires TAVILY_API_KEY on the server."""
    settings = get_settings()
    api_key = settings.tavily_api_key.strip()
    if not api_key:
        raise AppError(400, "web_search_unavailable", "Web search is not configured on the server.")
    body = {
        "api_key": api_key,
        "query": query[:400],
        "search_depth": "basic",
        "max_results": max_results,
        "include_answer": False,
        "include_raw_content": False,
    }
    try:
        async with new_client(15, 30) as client:
            response = await client.post(settings.tavily_api_url, json=body)
            if response.status_code >= 400:
                logger.warning("Tavily search failed with status %s", response.status_code)
                raise ProviderError("web_search_failed", "Web search failed. Try again in a moment.")
            payload = response.json()
    except (AppError, ProviderError):
        raise
    except Exception as exc:
        mapped = map_transport_error(exc, "Web search")
        raise ProviderError("web_search_failed", mapped.message) from exc
    sources: list[dict[str, str]] = []
    for item in payload.get("results") or []:
        if not isinstance(item, dict):
            continue
        url = str(item.get("url") or "").strip()
        if not url.startswith(("http://", "https://")):
            continue
        sources.append(
            {
                "title": str(item.get("title") or url)[:300],
                "url": url[:2000],
                "snippet": str(item.get("content") or "")[:500],
            }
        )
    return sources
