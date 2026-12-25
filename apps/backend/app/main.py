from __future__ import annotations

import logging
import time

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api.router import api_router
from app.core.config import get_settings
from app.core.errors import AppError
from app.core.logging import configure_logging
from app.db.session import dispose_engine
from app.services.ai.defaults import backfill_default_ai_configs
from app.services.code_agent import recover_stale_code_agent_runs

logger = logging.getLogger("clandevagent")

configure_logging()
settings = get_settings()
settings.validate_runtime_safety()

app = FastAPI(
    title=settings.app_name,
    version="1.0.0",
    docs_url="/docs" if settings.app_env != "production" else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.app_env != "production" else None,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Accept-Language"],
)


@app.middleware("http")
async def request_logging_middleware(request: Request, call_next):
    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = int((time.perf_counter() - started) * 1000)
    # Log only method, path (without query strings/tokens), status, and duration.
    logger.info("%s %s -> %s (%sms)", request.method, request.url.path, response.status_code, duration_ms)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "no-referrer")
    response.headers.setdefault("X-Frame-Options", "DENY")
    return response


@app.exception_handler(AppError)
async def app_error_handler(_request: Request, exc: AppError) -> JSONResponse:
    payload: dict = {"code": exc.code, "message": exc.message}
    if exc.detail is not None:
        payload["detail"] = exc.detail
    return JSONResponse(status_code=exc.status_code, content=payload, headers=exc.headers)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    errors = exc.errors()
    first = errors[0] if errors else {}
    loc = ".".join(str(part) for part in (first.get("loc") or []) if part != "body")
    message = f"{loc}: {first.get('msg', 'Invalid value')}" if loc else str(first.get("msg", "Invalid value"))
    return JSONResponse(
        status_code=422,
        content={"code": "validation_error", "message": message[:400], "detail": []},
    )


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    code = "not_found" if exc.status_code == 404 else "bad_request" if exc.status_code == 400 else f"http_{exc.status_code}"
    message = str(exc.detail) if exc.detail else "Request failed."
    return JSONResponse(status_code=exc.status_code, content={"code": code, "message": message}, headers=getattr(exc, "headers", None))


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled server error: %s", type(exc).__name__)
    message = "Internal server error." if settings.app_env == "production" else f"Internal server error ({type(exc).__name__})."
    return JSONResponse(status_code=500, content={"code": "internal_error", "message": message})


app.include_router(api_router, prefix=settings.api_prefix)


@app.on_event("startup")
async def on_startup() -> None:
    logger.info("%s started (env=%s)", settings.app_name, settings.app_env)
    await backfill_default_ai_configs()
    recovered = await recover_stale_code_agent_runs()
    if recovered:
        logger.info("Recovered %s stale Code Agent run(s) from a previous process", recovered)


@app.on_event("shutdown")
async def on_shutdown() -> None:
    await dispose_engine()


@app.get("/health", include_in_schema=False)
async def root_health() -> dict[str, str]:
    return {"status": "ok"}
