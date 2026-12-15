# Productionizing Cadence for Hyperscalers

Cadence's single-node local architecture (FastAPI + SQLite WAL/FTS5 + NumPy cosine similarity) is intentionally simple for local development, zero-infra evaluation, and single-user desktop usage. Scaling it to multi-tenant production across **AWS**, **GCP**, **Azure**, or **Cloudflare** requires replacing stateful local primitives with horizontally scalable managed equivalents while keeping the core domain logic (`parser`, `chunker`, `retriever` RRF math, `guardrails`) intact.

## Component Mapping

| Local Component | Production Bottleneck | AWS | GCP | Azure | Cloudflare |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SQLite + FTS5 + NumPy vectors** | Single-writer lock, full scan of chunk vectors in memory beyond ~50k chunks | Amazon RDS PostgreSQL (`pgvector` + `tsvector` GIN) or OpenSearch Serverless | Cloud SQL PostgreSQL (`pgvector` + `tsvector`) or Vertex AI Vector Search | Azure Database for PostgreSQL (`pgvector`) or Azure AI Search | D1 (relational) + Vectorize (embeddings) + Workers KV |
| **FastAPI App** | Single process, synchronous upload/embedding latency | ECS Fargate / App Runner behind ALB | Cloud Run (autoscaling HTTP + CPU throttling off for background tasks) | Azure Container Apps | Cloudflare Workers (TypeScript port) or Containers |
| **Audio Transcription (`transcriber.py`)** | Blocks HTTP request workers on long recordings (>5 min), local `/tmp` storage | S3 presigned upload -> SQS -> ECS worker calling Whisper/Bedrock/Transcribe | GCS upload -> Cloud Tasks / Pub/Sub -> Cloud Run Jobs | Blob Storage -> Service Bus -> Container App Job | R2 presigned upload -> Cloudflare Queues -> Workers AI (`@cf/openai/whisper`) |
| **JSON Logs + `query_traces` SQLite table** | No centralized alerting, retention, or trace correlation across replicas | OpenTelemetry -> CloudWatch / X-Ray + S3 Parquet via Firehose | OpenTelemetry -> Cloud Trace / Cloud Logging + BigQuery | OpenTelemetry -> Azure Monitor / Application Insights | Workers Logpush -> R2 / Honeycomb / Langfuse |
| **Auth & Secrets** | Unauthenticated local workspace | Cognito / OIDC + Secrets Manager + KMS | Identity Platform / IAP + Secret Manager | Entra ID + Key Vault | Cloudflare Access (Zero Trust) + Workers Secrets |

## Concrete Production Changes Required

### 1. Multi-Tenant Data Isolation & Vector Indexing
- **Database Migration**: Replace SQLite with **PostgreSQL (`pgvector` + `tsvector`)**. Every table (`meetings`, `utterances`, `chunks`, `decisions`, `action_items`, `query_traces`) gains `tenant_id` and `workspace_id` columns enforced via **Row-Level Security (RLS)** so retrieval filters cannot leak cross-tenant transcripts even if an application query misses a `WHERE` clause.
- **ANN Indexing**: Create an `HNSW` index on `chunks.embedding` (`vector_cosine_ops`) alongside a `GIN` index on `to_tsvector('english', text)` so hybrid RRF stays under ~30 ms at millions of chunks.
- **Re-embedding Pipeline**: Version embeddings with `(embedding_model, embedding_dim)` in a `chunk_embeddings` table so blue/green embedding model upgrades can backfill asynchronously without downtime.

### 2. Async Ingestion & Audio Transcription
- **Decoupled Pipeline**: Move file parsing, chunking, batch embedding, and LLM extraction behind a durable job queue (AWS SQS / Cloud Tasks / Cloudflare Queues). The `POST /api/meetings/upload-audio` endpoint returns `202 Accepted` with a `job_id` while SSE or WebSockets stream progress (`transcribing -> chunking -> indexing -> ready`) to the UI.
- **Direct-to-Object-Storage Uploads**: Use presigned S3 / GCS / R2 URLs so 2-hour meeting recordings (100+ MB) never buffer through API gateway memory.

### 3. Security, PII & Compliance
- **AuthN / AuthZ**: Put OAuth2/OIDC JWT validation in front of all `/api/*` routes, scoped to workspace membership.
- **PII Redaction**: Upgrade regex PII detection in `guardrails.py` to Microsoft Presidio or cloud DLP *before* sending transcript chunks to third-party LLM APIs, and store unredacted source audio encrypted with tenant-managed KMS keys and lifecycle retention policies.
- **Prompt Injection Defense**: Add a lightweight classifier or LLM-as-judge guardrail for indirect prompt injection hidden *inside* uploaded meeting transcripts (not only user queries), and enforce strict JSON schemas for structured extraction.

### 4. Reliability, Cost Controls & Continuous Evals
- **Rate Limiting & Quotas**: Enforce per-tenant token and audio-minute budgets via Redis / Upstash Ratelimit.
- **Semantic Caching**: Cache frequent identical workspace queries (e.g., repeated post-meeting summary lookups) keyed by `(tenant_id, corpus_version_hash, normalized_query)`.
- **CI/CD Eval Gates**: Run `backend/evals/run_eval.py` against a curated golden dataset on every prompt or retrieval-weight PR, failing CI if `Recall@5`, `Citation Validity`, or `Guardrail Block Rate` regresses, and feed production thumbs-down traces back into the eval dataset.
