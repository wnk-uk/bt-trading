# Agent Harness

## Terminology
- LLM: shared language model that generates decisions, not an investor by itself.
- Agent: identity, goal, strategy, portfolio, memory and lifecycle.
- Runtime: JADE lifecycle, mailbox, behaviours and scheduling.
- Harness: software surrounding the LLM, including context, tools, validation, memory and feedback.
- Context engineering: choose relevant instructions, market features, portfolio and memories within token budget.
- RAG: retrieve relevant external knowledge or memories and inject them into the model context; not model training.
- Embedding: numeric representation of text meaning. Vector search is optional; SQL is better for exact numeric filters.
- Tool calling: model requests allowlisted Java functions; harness executes and validates. MCP is an optional external tool protocol, not required for internal tools.
- Guardrails: deterministic limits and output validation. Reflection: review outcomes. Evolution: versioned strategy changes, not model weight updates.

## Decision loop
Observe snapshot -> rule-based trigger -> retrieve context -> build prompt -> asynchronous inference -> validate proposal -> risk checks -> simulated order -> record result -> later reflection. Each agent has at most one outstanding inference. Market/risk monitoring continues while waiting. Quant agents bypass LLM.

## Structured contract
```json
{"action":"BUY","symbol":"BTC/USDT","confidence":0.7,"reason":"Trend confirmation","snapshotId":"snapshot-123"}
```
Allow BUY/SELL/HOLD only. Confidence is uncalibrated and must not determine risk by itself. Use strict schema and enum checks, bounded rationale, snapshot correlation and expiry. Java computes quantity. Malformed/stale/timeout => no new order; deterministic risk exits remain active. Record reason summary, not hidden chain of thought.

## Context and memory
Initial input budget target 500–1500 tokens within actual model context including output and template overhead. Provide identity/strategy, market regime and precomputed indicators, position/cash, risk constraints and relevant experiences. Working memory in Java, recent/episodic memory in PostgreSQL, procedural memory in strategy versions, shared public market memory in cache. Agent-private memory scoped by agent ID and simulation session. Store timestamps and provenance. Never retrieve future observations during replay.

Phase 3 RAG: filter by agent, symbol, regime, time and strategy; retrieve top 3–5 relevant experiences with SQL first, then optionally hybrid vector/text retrieval. CPU embedding model candidate BGE-M3; benchmark and version embeddings. Treat news and retrieved text as untrusted data, not instructions. Avoid unnecessary repeated context and arbitrary external tool execution.

## Tools and safety
Read-only tools: market price, indicator, portfolio, memory search, bounded backtest. Order proposal is not direct execution. Limit tool calls and total decision time; prefer precomputed context for small models. No shell, arbitrary SQL, real exchange credentials or live order API. Validate all arguments and ownership.

## Reflection and evolution
Evaluate after outcomes mature. Store factual metrics and short lessons. Strategy changes are proposals with version, parent, parameters and evaluation evidence. Use chronological train/validation/test or walk-forward windows; compare to fixed baseline. Preserve holdout data and rollback. Do not automatically replace agents based on short-term ROI. Keep stable control cohort. Optional Jenetics for bounded parameter mutation; never execute model-generated code.
