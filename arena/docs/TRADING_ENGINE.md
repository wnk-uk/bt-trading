# Paper trading engine

## Execution rules (proposed defaults)
Spot long-only. One quote currency per session. Configurable starting cash, fee, slippage, position limit, stop-loss and exposure limits. Initial examples: max position 20% equity, stop-loss 2%, take-profit 5%; these are experimental defaults, not investment recommendations. Confirm fee and fill model before performance comparison.

- BUY spends available quote cash; SELL cannot exceed held quantity; HOLD creates no order.
- Use BigDecimal, explicit precision/rounding and symbol constraints. Reject nonpositive quantities, stale quotes, insufficient cash and duplicate orders.
- Market orders fill on next eligible market event after decision time, with adverse configurable slippage and fee. Never use future candles or assume execution at the same historical close that generated the signal. If only OHLCV exists, document intrabar ambiguity and conservative stop handling.
- Persist order, fill, ledger, position and balance atomically. Idempotency key includes session, agent, decision and order identity. Lock or serialize account updates. Emit events after commit. Reconcile balances from ledger.
- Risk exits run independently of LLM and queue. Stop trading on stale feed; resume only after recovery. No real exchange order implementation.

## Evaluation
Mark equity consistently using available market price. Report net ROI, max drawdown, Sharpe (explicit sampling and annualization), profit factor, turnover, fees, trade count and exposure. Handle zero variance/zero losses explicitly. Compare against buy-and-hold and no-trade baselines. Use same feed, initial balance, fee and fill model across cohorts. Separate live and replay sessions. Record random seed and configuration.

## Tests
Cash conservation, fee rounding, duplicate requests, concurrent orders, insufficient cash, over-selling, stale quote, stop execution, restart recovery, ledger reconciliation, no look-ahead, deterministic replay, identical matched-cohort conditions.

## Price checks between closes (2026-12-08)
- Every 5 s: current prices of watched markets (take-profit / stop-loss holdings, trailing holdings, pending delayed buys).
- After each 1-minute collection (every 5 min): stored 1-minute bars after each holding's last checked minute, in order.
  A level touched inside a minute is found even if no poll saw it; the sale is booked at the clock's time at the level's
  price (a few minutes late). Stops before targets inside one bar; a gap at the open fills a stop at the open, a target at
  the target (limit). The trailing peak rises only from checked minutes, never from live prices (a later price must not
  judge an earlier minute).
- Delayed buys (`investor_entry`) fill by the same bars or prices inside their 50-minute window; the next close drops what
  is still pending. The stake is capped by the cash at the fill.
