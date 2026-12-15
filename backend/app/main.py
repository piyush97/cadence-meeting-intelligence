"""FastAPI application entry point with lifespan seeding and request tracing."""

from __future__ import annotations

import time
import uuid
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware

from app.config import Settings, get_settings
from app.db import get_connection, init_db
from app.logging_utils import get_logger, request_id_var
from app.providers.factory import build_providers_from_config
from app.routers import chat, meetings, observability
from app.routers import settings as settings_router
from app.services.meetings import seed_sample_meetings_if_empty, sync_chunk_embeddings_if_needed
from app.services.provider_config import load_provider_config

logger = get_logger("main")


def create_app(settings: Settings | None = None) -> FastAPI:
    """Create and configure the FastAPI application instance."""
    resolved_settings = settings or get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.settings = resolved_settings
        init_db(resolved_settings.db_path)
        with get_connection(resolved_settings.db_path) as conn:
            provider_config = load_provider_config(conn, resolved_settings)
            app.state.provider_config = provider_config
            app.state.providers = build_providers_from_config(provider_config)
            seeded = await seed_sample_meetings_if_empty(
                conn,
                settings=resolved_settings,
                llm=app.state.providers.llm,
                embeddings=app.state.providers.embeddings,
            )
            await sync_chunk_embeddings_if_needed(
                conn,
                embeddings=app.state.providers.embeddings,
            )
        logger.info(
            "Cadence backend ready",
            extra={
                "extra_data": {
                    "provider_mode": app.state.providers.configured_mode,
                    "llm": app.state.providers.llm.model_name,
                    "embeddings": app.state.providers.embeddings.model_name,
                    "seeded_meetings": seeded,
                }
            },
        )
        yield

    app = FastAPI(
        title=resolved_settings.app_name,
        version=resolved_settings.app_version,
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=resolved_settings.cors_origins,
        allow_credentials=resolved_settings.cors_origins != ["*"],
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def request_context_middleware(request: Request, call_next):
        rid = request.headers.get("X-Request-Id") or f"req_{uuid.uuid4().hex[:10]}"
        token = request_id_var.set(rid)
        t0 = time.perf_counter()
        try:
            response = await call_next(request)
            response.headers["X-Request-Id"] = rid
            elapsed_ms = round((time.perf_counter() - t0) * 1000, 2)
            logger.info(
                "HTTP request",
                extra={
                    "extra_data": {
                        "method": request.method,
                        "path": request.url.path,
                        "status_code": response.status_code,
                        "elapsed_ms": elapsed_ms,
                    }
                },
            )
            return response
        finally:
            request_id_var.reset(token)

    app.include_router(observability.router)
    app.include_router(meetings.router)
    app.include_router(chat.router)
    app.include_router(settings_router.router)
    return app


app = create_app()
