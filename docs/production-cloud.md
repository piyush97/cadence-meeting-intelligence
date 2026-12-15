# Productionizing Cadence for Hyperscalers

Cadence's local setup (FastAPI, SQLite WAL/FTS5, and in-memory NumPy cosine similarity) works well for single-user desktop runs and quick evaluation. Running it for multi-tenant production on AWS, GCP, Azure, or Cloudflare means swapping stateful local pieces for managed services while keeping the core domain code (`parser`, `chunker`, RRF fusion math, `guardrails`) intact.

## Component mapping

| Local component | Production bottleneck | AWS | GCP | Azure | Cloudflare |
| :--- | :--- | :--- | :--- | :--- | :--- |
| SQLite + FTS5 + NumPy vectors | Single-writer lock, full in-memory vector scan past ~50k chunks | Amazon RDS PostgreSQL (`pgvector` + `tsvector` GIN) or OpenSearch Serverless | Cloud SQL PostgreSQL (`pgvector` + `tsvector`) or Vertex AI Vector Search | Azure Database for PostgreSQL (`pgvector`) or Azure AI Search | D1 (relational) + Vectorize (embeddings) + Workers KV |
| FastAPI app | Single process, synchronous upload and embedding latency | ECS Fargate / App Runner behind ALB | Cloud Run (autoscaling HTTP with background CPU enabled for workers) | Azure Container Apps | Cloudflare Workers (TypeScript port) or Containers |
| Audio transcription (`transcriber.py`) | Blocks HTTP workers on long recordings (>5 min), local `/tmp` disk | S3 presigned upload -> SQS -> ECS worker calling Whisper/Bedrock/Transcribe | GCS upload -> Cloud Tasks / Pub/Sub -> Cloud Run Jobs | Blob Storage -> Service Bus -> Container App Job | R2 presigned upload -> Cloudflare Queues -> Workers AI (`@cf/openai/whisper`) |
| JSON logs + `query_traces` table | No centralized alerting, retention, or cross-replica trace correlation | OpenTelemetry -> CloudWatch / X-Ray + S3 Parquet via Firehose | OpenTelemetry -> Cloud Trace / Cloud Logging + BigQuery | OpenTelemetry -> Azure Monitor / Application Insights | Workers Logpush -> R2 / Honeycomb / Langfuse |
| Auth and secrets | Unauthenticated local workspace | Cognito / OIDC + Secrets Manager + KMS | Identity Platform / IAP + Secret Manager | Entra ID + Key Vault | Cloudflare Access (Zero Trust) + Workers Secrets |

## Changes required for production

### 1. Multi-tenant isolation and vector indexing
- Move from SQLite to PostgreSQL with `pgvector` and `tsvector`. Add `tenant_id` and `workspace_id` to every table (`meetings`, `utterances`, `chunks`, `decisions`, `action_items`, `query_traces`) and enforce Row-Level Security (RLS) so a missing `WHERE` clause cannot leak another customer's transcripts.
- Index `chunks.embedding` with `HNSW` (`vector_cosine_ops`) and text with a `GIN` index on `to_tsvector('english', text)` to keep hybrid RRF under ~30 ms at millions of chunks.
- Store `(embedding_model, embedding_dim)` in a versioned `chunk_embeddings` table so embedding model upgrades backfill in the background without downtime.

### 2. Async ingestion and audio transcription
- Move parsing, chunking, batch embedding, and LLM extraction onto a job queue (AWS SQS, Cloud Tasks, or Cloudflare Queues). Have `POST /api/meetings/upload-audio` return `202 Accepted` with a `job_id`, then stream status transitions (`transcribing -> chunking -> indexing -> ready`) over SSE or WebSockets.
- Use presigned S3, GCS, or R2 upload URLs so 2-hour recordings (100+ MB) never buffer through API gateway memory.

### 3. Security, PII, and compliance
- Put OAuth2/OIDC JWT verification in front of all `/api/*` routes, scoped to workspace membership.
- Replace regex PII flags in `guardrails.py` with Microsoft Presidio or cloud DLP *before* sending chunks to third-party LLMs. Encrypt raw audio in object storage with tenant-managed KMS keys and lifecycle expiry rules.
- Add an indirect prompt-injection screen on uploaded transcript text (not only user queries) and enforce JSON schema validation on structured extraction outputs.

### 4. Reliability, cost controls, and eval gates
- Rate-limit per-tenant token and audio-minute usage with Redis or Upstash Ratelimit.
- Cache repeat queries (such as post-meeting summary lookups) in Redis keyed by `(tenant_id, corpus_version_hash, normalized_query)`.
- Run `backend/evals/run_eval.py` in CI on every prompt or retrieval PR, fail builds if `Recall@5`, `Citation Validity`, or `Guardrail Block Rate` drops, and feed negative user feedback traces back into `dataset.json`.
