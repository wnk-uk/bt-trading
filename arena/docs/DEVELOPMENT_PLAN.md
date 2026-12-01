# Development plan and acceptance gates

## Phase 0 — PoC (first task)
Inspect repository and installed tools. Verify host OS, GPU VRAM/driver, Java/JADE/Spring compatibility, model tag and license. Start PostgreSQL and Ollama. Run 200 lightweight JADE agents with staggered messages; test lifecycle and restart. Benchmark model with realistic structured prompts at concurrency 1 and 2; report p50/p95, prompt/output tokens, schema validity, VRAM, queue expiry. Choose settings from measurements. No full application scaffold until compatibility and design decisions are documented.

## Phase 1 — deterministic simulator
Market ingestion and historical replay, shared indicators, ledger and paper execution, risk validation, 200 quant agents, REST/SSE minimal UI. Acceptance: repeatable replay, zero ledger inconsistencies, duplicate orders prevented, bounded queues, no real order path.

## Phase 2 — LLM harness
Spring AI gateway, asynchronous JADE bridge, context builder, JSON validation, per-agent state and mixed cohorts. Acceptance: timeout/stale/invalid response never creates an order; quant agents and risk exits remain responsive; load test with realistic prompts.

## Phase 3 — memory and dashboard
SQL memory retrieval first; optional pgvector and CPU embeddings after evaluation. Dashboard charts, leaderboard, decision summaries, monitoring. Acceptance: private memory isolation, no future retrieval, reconnect recovery, accurate displayed balances.

## Phase 4 — research and evolution
Reflection, walk-forward validation, strategy lineage, controlled parameter search, optional deep model. Acceptance: holdout isolation, version rollback, baseline comparison, approval gate for strategy replacement.

## Phase 5 — operational hardening
24h soak test, restart/recovery, feed outages, disk retention, backups, monitoring. GPU upgrade only if measured throughput/quality targets cannot be met.

## First Claude Code prompt
Read CLAUDE.md and all linked docs. Inspect the existing repository without overwriting files. Summarize the architecture, identify contradictions or compatibility risks, and propose Phase 0 commands and acceptance tests. Confirm unresolved choices (exchange, quote currency, initial balance, OS, exact model and frontend) before broad implementation. Implement only the agreed Phase 0 scope, run tests, and report actual results. Respond in Korean.
