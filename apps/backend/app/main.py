from __future__ import annotations

import logging
import time
import uuid
from urllib.parse import parse_qs

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.datastructures import Headers, MutableHeaders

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

class DocumentRequestMiddleware:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        path = scope["path"]
        query = parse_qs(scope["query_string"].decode("ascii", errors="replace"))
        is_upload = (path == settings.api_prefix + "/files" and scope["method"] == "POST"
                     and query.get("kind", [""])[-1] == "drop_source")
        if not is_upload and not path.startswith(settings.api_prefix + "/drop-doc/"):
            return await self.app(scope, receive, send)
        request_id = str(uuid.uuid4())
        scope.setdefault("state", {})["document_request_id"] = request_id

        async def send_with_id(event):
            if event["type"] == "http.response.start":
                MutableHeaders(scope=event)["X-Request-Id"] = request_id
                if is_upload:
                    logger.info("Drop Doc upload request_id=%s status=%s", request_id, event["status"])
            await send(event)

        if not is_upload:
            return await self.app(scope, receive, send_with_id)
        limit = settings.max_upload_bytes + 1024 * 1024
        headers = Headers(scope=scope)
        length = headers.get("content-length", "0")
        if length.isdecimal() and int(length) > limit:
            return await JSONResponse({"code": "upload_body_limit"}, 413)(scope, receive, send_with_id)
        if not headers.get("content-type", "").lower().startswith("multipart/form-data"):
            return await JSONResponse({"code": "invalid_multipart"}, 415)(scope, receive, send_with_id)
        size = 0

        async def read_bounded():
            nonlocal size
            event = await receive()
            size += len(event.get("body", b""))
            if size > limit:
                raise StarletteHTTPException(413, "Upload body limit exceeded.")
            return event

        await self.app(scope, read_bounded, send_with_id)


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


app.add_middleware(DocumentRequestMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept", "Accept-Language"],
    expose_headers=["X-Request-Id"],
)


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
    code = ("file_part_missing" if loc == "file" and _request.url.path.endswith("/files")
            and _request.query_params.get("kind") == "drop_source" else "validation_error")
    return JSONResponse(
        status_code=422,
        content={"code": code, "message": message[:400], "detail": []},
    )


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(_request: Request, exc: StarletteHTTPException) -> JSONResponse:
    code = "not_found" if exc.status_code == 404 else "bad_request" if exc.status_code == 400 else f"http_{exc.status_code}"
    message = str(exc.detail) if exc.detail else "Request failed."
    if _request.url.path.endswith("/files") and _request.query_params.get("kind") == "drop_source":
        if exc.status_code in (400, 413):
            code = "upload_body_limit" if exc.status_code == 413 else "invalid_multipart"
            message = "The upload could not be read."
    return JSONResponse(status_code=exc.status_code, content={"code": code, "message": message}, headers=getattr(exc, "headers", None))


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    document_request = getattr(_request.state, "document_request_id", None)
    if document_request:
        logger.error("Drop Doc request_id=%s unexpected_exception=%s", document_request, type(exc).__name__)
        return JSONResponse(status_code=500, content={"code": "internal_error", "message": "Internal server error."},
                            headers={"X-Request-Id": document_request})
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
