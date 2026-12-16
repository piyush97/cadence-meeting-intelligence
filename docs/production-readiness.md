# Production Readiness Check

Current status for single-node Docker, self-hosted container deployment, and standalone desktop distribution (`v0.3.0`).

## Verified in this repository

- **Automated tests (`backend/tests/`):** 46 `pytest` unit and FastAPI integration tests covering transcript parsing, turn-aware chunking, FTS5 query sanitization, hybrid RRF ranking, prompt-injection & citation guardrails, provider settings and secret redaction, audio transcription modes, SSE streaming (event order, verification, provider fallback, no write lock held during streaming), CORS header behavior, `X-Request-Id` correlation headers, and full HTTP CRUD + chat + trace routes. Rust unit tests cover the desktop CLI/control-socket protocol.
- **RAG evaluation gate (`backend/evals/run_eval.py`):** 12 golden cases (factual, speaker attribution, cross-meeting, unanswerable abstention, prompt-injection defense) enforced in CI and CD.
- **Container hardening (`backend/Dockerfile`, `frontend/Dockerfile`, `frontend/nginx.conf`):**
  - Backend image runs as unprivileged system user `cadence` (`uid=100`, `gid=101`) with `uv sync --no-dev --frozen` and an HTTP `/api/health` Docker `HEALTHCHECK`.
  - Frontend Nginx image enables gzip, sets `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy`, caches hashed `/assets/` with immutable headers, and exposes `/healthz` for liveness checks.
  - FastAPI CORS middleware disables `allow_credentials` when wildcard `CORS_ORIGINS=["*"]` is active.
- **CI/CD pipelines (`.github/workflows/`):**
  - `ci.yml` runs backend lint (`ruff`), unit/API tests (`pytest`), RAG evals, frontend `tsc -b && vite build`, Rust `cargo check` + `cargo test` + `cargo clippy --all-targets -- -D warnings`, and a full `docker compose up -d --build` smoke test hitting `/healthz`, `/api/health`, security headers, and `/api/chat`.
  - `cd.yml` gates on lint, tests, RAG evals, and frontend build, then builds and pushes `cadence-backend` and `cadence-frontend` container images to GitHub Container Registry (`ghcr.io`), writing pull digests to the workflow summary and optionally calling `DEPLOY_WEBHOOK_URL`.
  - `release.yml` builds self-contained desktop installers bundling the Python sidecar for Windows (`.exe`, `.msi`), macOS (`.dmg`), Debian/Ubuntu (`.deb`), Fedora/RHEL (`.rpm`), Universal Linux (`.AppImage`), and Arch Linux (`.pkg.tar.zst` + `PKGBUILD`).

## Remaining prerequisites for multi-tenant cloud production

Single-node / self-hosted teams can deploy the Docker Compose stack or GHCR images behind a TLS reverse proxy today. Before exposing Cadence to untrusted public traffic or multiple organizations, complete the migration steps detailed in [docs/production-cloud.md](production-cloud.md):

1. **Authentication & authorization:** Add OIDC / JWT middleware and tenant/workspace scoping on all `/api/*` routes, and restrict `CORS_ORIGINS` to your production frontend origin.
2. **Database scale & isolation:** Move from single-file SQLite WAL to PostgreSQL with `pgvector` (`HNSW`) and `tsvector` (`GIN`) plus row-level security (`tenant_id`).
3. **Async transcription queue & object storage:** Offload audio upload and transcription to presigned object storage + background workers so long recordings do not block HTTP workers.
4. **TLS, secrets & alerting:** Terminate HTTPS in front of Nginx/ALB, inject API keys from cloud secret managers, and forward structured JSON logs and OpenTelemetry traces to alerting monitors.
