-- Rule-based investors (port of bt league): registry, technique picks, open/closed holdings with their exit rule,
-- equity snapshots and one row per processed hourly close. Money goes through the V1 ledger (portfolio/position/order/fill);
-- these tables keep what the ledger does not: why a position exists and how it will be sold.

create table investor (
    session_id   bigint      not null references simulation_session (id),
    agent_id     int         not null,
    judgment_key text        not null,            -- bt judgmentKey
    judgment     jsonb       not null,
    generation   int         not null,
    born         timestamptz not null,
    retired      timestamptz,
    parents      text,
    primary key (session_id, agent_id),
    unique (session_id, judgment_key),
    foreign key (session_id, agent_id) references portfolio (session_id, agent_id)
);

-- techniques chosen at an hour (only when re-chosen; the latest row per investor is in use)
create table investor_pick (
    session_id bigint      not null,
    agent_id   int         not null,
    picked_at  timestamptz not null,               -- trade hour the pick starts
    techs      jsonb       not null,               -- technique keys, best first
    primary key (session_id, agent_id, picked_at),
    foreign key (session_id, agent_id) references investor (session_id, agent_id)
);

create table investor_holding (
    id            bigserial   primary key,
    session_id    bigint      not null,
    agent_id      int         not null,
    market        text        not null,
    tech          text        not null,            -- technique key (its exit rule decides the sell)
    signal_bar    timestamptz not null,            -- hourly bar whose close gave the signal
    entry_bar     timestamptz not null,            -- hour bar in which it was bought (hold time counts from it)
    base_price    numeric(30, 8) not null,         -- quote at the buy (tp/sl reference)
    slip          numeric(10, 6) not null,         -- one-way slippage fixed at the buy, used again for the sell
    tp_px         numeric(30, 8),
    sl_px         numeric(30, 8),
    qty           numeric(30, 8) not null,
    stake         numeric(24, 8) not null,         -- KRW spent incl. fee
    buy_order_id  bigint      not null references trade_order (id),
    sell_order_id bigint      references trade_order (id),
    exit_at       timestamptz,
    exit_value    numeric(24, 8),                  -- KRW received after fee
    reason        text,
    foreign key (session_id, agent_id) references investor (session_id, agent_id)
);
create unique index investor_holding_open on investor_holding (session_id, agent_id, market) where exit_at is null;
create index investor_holding_exit on investor_holding (session_id, agent_id, exit_at);

create table investor_equity (
    session_id bigint      not null,
    agent_id   int         not null,
    at         timestamptz not null,
    equity     numeric(24, 8) not null,           -- cash + holdings at price × (1 − fee)
    primary key (session_id, agent_id, at)
);

-- one row per processed close: a close is never processed twice
create table investor_close (
    session_id bigint      not null references simulation_session (id),
    bar        timestamptz not null,               -- the hourly bar that closed
    done_at    timestamptz not null,
    picks      int         not null,
    sells      int         not null,
    buys       int         not null,
    primary key (session_id, bar)
);
