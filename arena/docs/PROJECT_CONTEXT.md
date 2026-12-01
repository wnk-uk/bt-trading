# Project context

## Goal
200 independent simulated investors observe the same cryptocurrency market, make decisions according to distinct strategies and memories, compete on risk-adjusted performance, and eventually improve strategies through controlled experiments. The system is a research simulator, not a promise of profitability.

## Constraints
- Host: Ryzen 9 5950X (16C/32T), RTX 2060 (assume 6 GB VRAM; verify), 64 GB RAM. Host OS and disk capacity to verify.
- Local inference, zero paid API fees; electricity and hardware costs remain. Public market feeds require network access and rate-limit compliance.
- Initial proposal: spot BTC/ETH/SOL, one consistent quote currency (USDT recommended for USDT feeds), equal virtual balances (10,000 USDT proposed, configurable). Earlier KRW example is not a currency conversion. Confirm venue, currency and starting balance.
- 24/7 live paper trading and deterministic historical replay; no leverage, shorts or real orders in MVP.

## Population (configurable proposal)
| Type | Count | Decision cadence | LLM |
|---|---:|---|---|
| Quant | 60 | 1–10s or candle close | None |
| Hybrid | 100 | 5 min | Event-triggered, initially ~10% |
| Autonomous | 30 | 15 min | Each scheduled decision |
| Research-capable investor | 10 | 6–24h research | Optional deep analysis; ordinary trading rule-based |

System agents are additional to the 200 investors. Keep accounts, strategy versions, memory and risk budgets isolated. Shared market data is read-only. Use matched strategy cohorts to compare LLM versus non-LLM fairly.

## User-facing features
Dashboard: live candles and buy/sell markers, balances, positions, PnL, leaderboard, agent status, decision rationale summary, model queue/latency, replay controls. Later: strategy lineage and comparison, memory inspection, evolution approvals. Clearly distinguish simulated data from live market data.

## Non-goals for MVP
Real trading, model fine-tuning, autonomous code execution, distributed cluster, unrestricted agent-to-agent chat, complex vector retrieval before baseline validation.
