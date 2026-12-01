-- Arena core schema: market candles + paper-trading ledger (Phase 1).
-- Money/quantity are NUMERIC (Java BigDecimal); KRW amounts scale 8, coin quantities scale 8.

create table market_candle (
    market      text        not null,           -- Upbit code, e.g. KRW-BTC
    interval    text        not null,           -- '1h'
    open_time   timestamptz not null,           -- bar open (UTC)
    open        numeric(30, 8) not null,
    high        numeric(30, 8) not null,
    low         numeric(30, 8) not null,
    close       numeric(30, 8) not null,
    volume      numeric(38, 12) not null,
    value       numeric(38, 4) not null,        -- traded KRW
    source      text        not null,           -- 'bt-import' | 'upbit-rest'
    received_at timestamptz not null default now(),
    primary key (market, interval, open_time)
);
create index market_candle_time on market_candle (interval, open_time);

create table simulation_session (
    id          bigserial primary key,
    kind        text        not null check (kind in ('live', 'replay')),
    name        text        not null,
    starts_at   timestamptz not null,
    initial_krw numeric(24, 8) not null,
    seed        bigint      not null default 0,
    config      jsonb       not null default '{}',
    created_at  timestamptz not null default now()
);

create table portfolio (
    session_id  bigint      not null references simulation_session (id),
    agent_id    int         not null,
    cash        numeric(24, 8) not null check (cash >= 0),
    updated_at  timestamptz not null,
    primary key (session_id, agent_id)
);

create table position (
    session_id  bigint      not null,
    agent_id    int         not null,
    market      text        not null,
    qty         numeric(30, 8) not null check (qty >= 0),
    cost        numeric(24, 8) not null,        -- KRW spent incl. fees, reduced pro rata on sells
    primary key (session_id, agent_id, market),
    foreign key (session_id, agent_id) references portfolio (session_id, agent_id)
);

create table trade_order (
    id              bigserial primary key,
    session_id      bigint      not null,
    agent_id        int         not null,
    idempotency_key text        not null unique,   -- session:agent:decision:leg
    market          text        not null,
    side            text        not null check (side in ('BUY', 'SELL')),
    krw_amount      numeric(24, 8),                -- BUY: KRW to spend (incl. fee)
    qty             numeric(30, 8),                -- SELL: coin quantity
    decision_time   timestamptz not null,
    status          text        not null check (status in ('FILLED', 'REJECTED')),
    reject_reason   text,
    created_at      timestamptz not null,
    foreign key (session_id, agent_id) references portfolio (session_id, agent_id)
);

create table trade_fill (
    id              bigserial primary key,
    order_id        bigint      not null unique references trade_order (id),
    quote_price     numeric(30, 8) not null,
    quote_time      timestamptz not null,
    slippage_rate   numeric(10, 6) not null,
    fill_price      numeric(30, 8) not null,
    qty             numeric(30, 8) not null check (qty > 0),
    gross_krw       numeric(24, 8) not null,       -- qty * fill_price
    fee_krw         numeric(24, 8) not null,
    filled_at       timestamptz not null
);

-- Double-entry style journal per agent: every balance change is an entry. Never purged.
create table ledger_entry (
    id          bigserial primary key,
    session_id  bigint      not null,
    agent_id    int         not null,
    order_id    bigint      references trade_order (id),
    asset       text        not null,             -- 'KRW' or market code for coin quantity
    amount      numeric(30, 8) not null,          -- signed
    kind        text        not null check (kind in ('INITIAL', 'TRADE', 'FEE')),
    created_at  timestamptz not null
);
create index ledger_entry_agent on ledger_entry (session_id, agent_id);
