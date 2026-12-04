-- Past results of the 2,108 catalog techniques (port of bt technique_stats_v2). Research statistics, not money: double precision.
-- Recomputed once per UTC day of the latest BTC hourly bar; the whole table is replaced in one transaction.
create table technique_stat (
    key          text primary key,                -- bt techKey, e.g. box-breakout|tp0.05sl0.03|any
    signal       text not null,
    exit_rule    text not null,                   -- hold12h | tp0.05sl0.03 | ma20
    bull_only    boolean not null,                -- buy only while BTC is above its 280-day average
    n            int not null,  win double precision, mean double precision, trim double precision,  -- whole period
    test_n       int not null,  test_win double precision, test_mean double precision,              -- signals in the last 90 days
    recent_n     int not null,  recent_win double precision, recent_mean double precision,          -- signals in the last 30 days
    weekly       jsonb not null,                  -- [[week = floor(exit epoch day / 7), trades, wins, sum of returns], ...]
    as_of        timestamptz not null,            -- open time of the latest BTC hourly bar used
    computed_at  timestamptz not null
);
