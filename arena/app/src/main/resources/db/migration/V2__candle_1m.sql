-- 1-minute bars from Upbit REST (2026-12-04). Other minute units (3/5/15/30/60) are built by aggregating these.
-- Separate narrow table: ~150M rows for a year of ~290 markets, so no source/received_at columns.
create table candle_1m (
    market    text        not null,
    open_time timestamptz not null,          -- bar open (UTC, minute)
    open      numeric(30, 8) not null,
    high      numeric(30, 8) not null,
    low       numeric(30, 8) not null,
    close     numeric(30, 8) not null,
    volume    numeric(38, 12) not null,
    value     numeric(38, 4) not null,       -- traded KRW
    primary key (market, open_time)
);
