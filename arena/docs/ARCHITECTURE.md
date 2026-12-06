# Architecture

```mermaid
flowchart TD
  U[Vue 3 dashboard] <-->|REST / SSE| S[Spring Boot API]
  M[Public exchange market feed] --> F[Market ingestion and TA4J features]
  F --> C[Shared immutable market snapshots]
  C --> J[JADE runtime: 200 investors]
  S <--> J
  J --> H[Agent Harness]
  H <--> R[Memory / RAG / Context Builder]
  H <--> G[Bounded LLM Gateway]
  G <--> O[Ollama: shared Qwen 4B on GPU]
  H --> V[Java schema and risk validation]
  V --> T[Paper Trading Engine]
  C --> T
  T --> D[(PostgreSQL ledger and state)]
  R <--> D
  T --> J
  D --> S
  D --> E[Evaluation / Reflection / Evolution — daily round table + rule-based learning]
  E -->|validated strategy versions| J
```

## Stack and deployment
- Backend: Java 21 candidate, Spring Boot, JADE, Spring AI, MyBatis, TA4J, Caffeine. Jenetics optional later.
- UI (decided 2026-12-06, user): keep the existing bt Next.js app (`localhost:3000`) as the only user-facing screen; arena exposes a read-only REST API and the Next.js `lib/` readers switch from SQLite to it when the migration is done. No new Vue frontend. The operations monitor is also a Next.js page (`/monitor`, same tokens and components as the bt screens); arena only serves its data (`/api/monitor` snapshot, `/api/monitor/stream` SSE) with CORS limited to GET from the local Next.js origins. Arena's own root page just points there.
- DB: PostgreSQL; pgvector optional Phase 3; DuckDB optional offline analytics. Use Flyway or equivalent migrations.
- Inference: Ollama native host preferred for initial GPU setup; Qwen3.5 4B Q4 candidate, verify exact available tag and compatibility; fallback Qwen3 4B. CPU embedding model optional. GPT-OSS 20B research model deferred until measured.
- Docker Compose for DB and optional monitoring. Backend may run natively during development. Bind services to localhost; no public exposure by default.

## Boundaries
`market-data`, `market-analysis`, `agent-runtime`, `agent-harness`, `llm-gateway`, `risk-engine`, `trading-engine`, `portfolio`, `backtest`, `persistence`, `evaluation`, `api`. Begin as packages or a small number of build modules; split only when useful. JADE owns lifecycle and ACL messaging, Spring owns services and transactions. Use a bridge rather than assuming JADE agents are Spring beans.

## Runtime
Market snapshots have symbol, event time, received time, sequence and feature version. Deduplicate ingestion; reconnect and backfill gaps. Do not copy candle history into every agent. Use shared immutable snapshots and per-agent state. ACL messages carry correlation ID, agent ID, snapshot ID, expiry, strategy version. Asynchronous gateway returns result via mailbox; discard stale/duplicate responses. Stagger schedules and bound mailbox/queue growth. Persist critical state before publishing committed events. SSE uses bounded buffering and reconnect snapshot recovery.

## Resource budget (not measured)
JVM start Xms2g/Xmx8g; DB budget 4GB; reserve OS/dev headroom. GPU model target ~3GB weights plus runtime/cache; verify actual VRAM. Start one inference slot, 2048 context, 128 output tokens, thinking disabled if supported. OLLAMA_NUM_PARALLEL=1, OLLAMA_MAX_LOADED_MODELS=1; verify runtime options. Gateway queue cap 200, request deadline 60s, per-agent max one pending request, no retry past expiry. Overload => skip new AI decision, preserve deterministic risk exits.

At 100 hybrid agents evaluated every 5 min with 10% trigger and 30 autonomous agents every 15 min, expected 4 requests/min. At 100 output tokens each this is 6.7 output tokens/s before input processing and bursts. Benchmark actual end-to-end latency; do not assume 40 tokens/s. Track queue age, p95 latency, expiry, tokens/s, GPU VRAM, JVM heap, DB latency.

## Data model
agent, agent_strategy_version, agent_memory, agent_decision, agent_reflection, agent_generation, portfolio, position, trade_order, trade_fill, ledger_entry, market_candle, market_snapshot, llm_request_log, simulation_session, performance_snapshot. Store model/prompt/strategy/snapshot versions and correlation IDs for reproducibility. Index agent/time, symbol/time and unique idempotency keys. Define retention for market and inference logs; never silently purge ledger.
