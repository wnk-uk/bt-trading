# Investment Arena — Claude Code instructions

## Mission
Build a local-first cryptocurrency paper-trading research platform with 200 independent simulated investors. No real orders or paid LLM APIs. Prefer correctness, reproducibility and bounded resource usage over feature count.

## Read before implementation
- [Project context](docs/PROJECT_CONTEXT.md)
- [Architecture](docs/ARCHITECTURE.md)
- [Agent harness](docs/AGENT_HARNESS.md)
- [Trading engine](docs/TRADING_ENGINE.md)
- [Development plan](docs/DEVELOPMENT_PLAN.md)

## Rules
- Communicate in Korean; use English identifiers and code. Explain important trade-offs.
- Java 21 candidate, Spring Boot, JADE, MyBatis, PostgreSQL, Spring AI, Ollama; verify compatible versions before pinning. If JADE compatibility fails, report and propose alternatives before replacing it.
- Modular monolith first. Do not introduce Kafka, Kubernetes, Redis, microservices or paid APIs without approval.
- One shared inference server; never instantiate a model per agent. Never block JADE behaviours on inference or network I/O.
- All money calculations use BigDecimal and explicit rounding. Persist orders, fills and ledger atomically; idempotency is mandatory.
- LLM outputs are untrusted proposals. Validate schema, freshness, permissions and risk in Java. No direct exchange trading tools, credentials or real order endpoints.
- Use bounded queues, timeouts, per-agent in-flight limits, deterministic replay and explicit clock abstractions. Never use future data in backtests.
- Add tests with each feature. Do not claim tests passed unless executed. Record assumptions and decisions in docs.
- Start with Phase 0 in DEVELOPMENT_PLAN.md. Inspect existing repository before changing files; preserve existing work. Present plan and unresolved choices before broad implementation.
