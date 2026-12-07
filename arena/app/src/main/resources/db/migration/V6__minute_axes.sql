-- Minute-bar judgment dimensions (2026-12-08): entry (now | dip | breakout) and trail (no | yes). See arena.investor.PriceRules.

-- trail: fixed at the buy from the investor's judgment then; peak = highest price seen since the buy;
-- checked_to = last 1-minute bar already checked for price exits (null = none yet, start after the buy minute)
alter table investor_holding
    add column trail      boolean not null default false,
    add column peak_px    numeric(30, 8),
    add column checked_to timestamptz;

-- a delayed buy decided at a close: filled when the price reaches the trigger within its window, else expired
create table investor_entry (
    id          bigserial   primary key,
    session_id  bigint      not null,
    agent_id    int         not null,
    market      text        not null,
    tech        text        not null,
    kind        text        not null check (kind in ('dip', 'breakout')),
    signal_bar  timestamptz not null,
    entry_bar   timestamptz not null,               -- trade hour of the close (hold time counts from it, like a direct buy)
    stake       numeric(24, 8) not null,            -- KRW planned incl. fee (capped by cash at the fill)
    quote       numeric(30, 8) not null,            -- price at the close
    trigger_px  numeric(30, 8) not null,
    slip        numeric(10, 6) not null,
    trail       boolean     not null,
    created_at  timestamptz not null,
    expires_at  timestamptz not null,
    checked_to  timestamptz,                        -- last 1-minute bar already checked
    status      text        not null default 'pending' check (status in ('pending', 'filled', 'expired', 'rejected')),
    holding_id  bigint      references investor_holding (id),
    done_at     timestamptz,
    unique (session_id, agent_id, market, entry_bar),
    foreign key (session_id, agent_id) references investor (session_id, agent_id)
);
create index investor_entry_pending on investor_entry (session_id) where status = 'pending';

-- the live league's investors get the new dimensions spread evenly (user 2026-12-08: everyone learns, so each choice needs
-- investors to compare; other dimensions unchanged): entry by agent_id mod 3, trail alternating every 3 agents.
-- judged_at is not touched (no re-pick, learning windows unchanged).
update investor set judgment = judgment || jsonb_build_object(
        'entry', (array['now', 'dip', 'breakout'])[agent_id % 3 + 1],
        'trail', (array['no', 'yes'])[(agent_id / 3) % 2 + 1])
where session_id in (select id from simulation_session where kind = 'live');
update investor set judgment_key = judgment_key
        || case judgment->>'entry' when 'now' then '' else '|entry=' || (judgment->>'entry') end
        || case judgment->>'trail' when 'no' then '' else '|trail=yes' end
where session_id in (select id from simulation_session where kind = 'live') and judgment ? 'entry';
