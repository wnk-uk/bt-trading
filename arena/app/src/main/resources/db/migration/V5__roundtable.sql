-- Round table (port of bt lib/roundtable.mts, 2026-12-06): once a day each investor reports its account, and investors
-- ahead give detailed feedback to those behind. Feedback carries one suggested judgment change with league-wide evidence;
-- investors learn from repeated suggestions (investor_learning), changing one dimension at a time; 7 days later the
-- change is kept or reverted (return against the league median before vs after).

create table roundtable (
    session_id bigint      not null references simulation_session (id),
    day        date        not null,                -- UTC date (= the KST day starting 09:00)
    at         timestamptz not null,                -- data up to this time
    reports    int         not null,
    feedback   int         not null,
    learned    int         not null,
    kept       int         not null,
    reverted   int         not null,
    primary key (session_id, day)
);

create table roundtable_report (
    session_id bigint not null,
    day        date   not null,
    agent_id   int    not null,
    rank       int    not null,
    report     jsonb  not null,
    primary key (session_id, day, agent_id),
    foreign key (session_id, day) references roundtable (session_id, day)
);

create table roundtable_feedback (
    session_id bigint not null,
    day        date   not null,
    from_id    int    not null,
    to_id      int    not null,
    role       text   not null check (role in ('leader', 'above')),   -- giver = league leader | the investor one rank above
    text       text   not null,
    suggestion jsonb,                                                -- {dim, from, to, gap, with:{n, ret}, without:{n, ret}} or null
    primary key (session_id, day, from_id, to_id),
    foreign key (session_id, day) references roundtable (session_id, day)
);

create table investor_learning (
    id         bigserial   primary key,
    session_id bigint      not null,
    agent_id   int         not null,
    day        date        not null,
    at         timestamptz not null,
    kind       text        not null check (kind in ('learn', 'keep', 'revert')),  -- keep = checked 7 days after a learn and kept
    dim        text        not null,
    old_value  text        not null,
    new_value  text        not null,
    old_key    text        not null,
    new_key    text        not null,
    evidence   jsonb       not null,
    unique (session_id, agent_id, day, kind),
    foreign key (session_id, agent_id) references investor (session_id, agent_id)
);

-- When the judgment last changed (null = since birth); technique picks made before it are not reused.
alter table investor add column judged_at timestamptz;
