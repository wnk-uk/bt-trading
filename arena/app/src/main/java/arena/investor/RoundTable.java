package arena.investor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.sql.Date;
import java.sql.Timestamp;
import java.text.DecimalFormat;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * The daily round table (port of bt lib/roundtable.mts, extended 2026-12-06): every investor reports its account; each
 * investor gets detailed feedback from the league leader and from the investor one rank above (account, trades, drawdown,
 * today's trades, how the giver's technique ranks by the receiver's own criteria, where their judgments differ, one
 * suggested change with league-wide evidence, shared holdings); then {@link Learning} runs. All in one transaction, once
 * per (session, UTC day). Data up to `at` only.
 */
@Service
public class RoundTable {
    static final double FEE = 0.0005;
    private static final double CAPITAL = InvestorEngine.CAPITAL.doubleValue();

    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final JsonMapper json = JsonMapper.builder().build();

    public RoundTable(JdbcTemplate db, TransactionTemplate tx) {
        this.db = db;
        this.tx = tx;
    }

    public record Result(LocalDate day, int reports, int feedback, List<Learning.Change> changes) {
        public long count(String kind) { return changes.stream().filter(c -> c.kind().equals(kind)).count(); }
    }

    public record Sold(String market, double ret, String reason) {}
    public record Held(String market, String tech, double ret) {}

    /** One investor's report (also the input to feedback). Returns are fractions; money in KRW. */
    public record Report(int agent, Judgment judgment, int rank, double equity, double ret, double dayRet, double weekRet, double cash,
                         int trades, int wins, double avgRet, double realized, double maxDd,
                         List<Held> holdings, List<String> bought, List<Sold> sold, List<String> picks) {
        double winRate() { return trades == 0 ? 0 : (double) wins / trades; }
    }

    public static LocalDate dayOf(Instant at) { return LocalDate.ofInstant(at, ZoneOffset.UTC); }

    public boolean due(long session, Instant at) {
        return db.queryForObject("select count(*) from roundtable where session_id = ? and day = ?", Integer.class, session, Date.valueOf(dayOf(at))) == 0;
    }

    private record Inv(int agent, Judgment judgment, Instant born, Instant judgedAt) {}

    /** Writes the round table of at's UTC day and applies learning; null when that day is already done. */
    public Result run(long session, Instant at, Map<String, Double> price, TechniqueChooser chooser) {
        LocalDate day = dayOf(at);
        if (!due(session, at)) return null;
        Map<Integer, Inv> invs = new TreeMap<>();
        db.query("select agent_id, judgment::text, born, judged_at from investor where session_id = ? and retired is null order by agent_id", rs -> {
            Map<?, ?> v = json.readValue(rs.getString(2), Map.class);
            Timestamp ja = rs.getTimestamp(4);
            invs.put(rs.getInt(1), new Inv(rs.getInt(1), Judgment.of(d -> v.get(d)), rs.getTimestamp(3).toInstant(), ja == null ? null : ja.toInstant()));
        }, session);
        if (invs.isEmpty()) return null;
        Instant start = invs.values().stream().map(Inv::born).min(Instant::compareTo).orElseThrow();
        Instant dayAgo = at.minus(Duration.ofDays(1)), weekAgo = at.minus(Learning.WAIT);
        String weekLabel = start.isAfter(weekAgo) ? "리그 시작 후" : "최근 7일";

        Map<Integer, Double> now = equityAt(session, at), d1 = equityAt(session, dayAgo), d7 = equityAt(session, weekAgo);
        Map<Integer, double[]> trades = new HashMap<>();   // n, wins, sum of returns, realized
        db.query("""
                select agent_id, count(*), count(*) filter (where exit_value > stake), sum(exit_value / stake - 1), sum(exit_value - stake)
                from investor_holding where session_id = ? and exit_at is not null and exit_at <= ? group by agent_id""",
                rs -> { trades.put(rs.getInt(1), new double[]{rs.getInt(2), rs.getInt(3), rs.getDouble(4), rs.getDouble(5)}); }, session, Timestamp.from(at));
        Map<Integer, List<Sold>> sold = new HashMap<>();
        db.query("""
                select agent_id, market, exit_value / stake - 1, reason from investor_holding
                where session_id = ? and exit_at > ? and exit_at <= ? order by agent_id, exit_at, id""",
                rs -> { sold.computeIfAbsent(rs.getInt(1), k -> new ArrayList<>()).add(new Sold(rs.getString(2), rs.getDouble(3), rs.getString(4))); },
                session, Timestamp.from(dayAgo), Timestamp.from(at));
        Map<Integer, List<String>> bought = new HashMap<>();
        db.query("select agent_id, market from investor_holding where session_id = ? and entry_bar > ? and entry_bar <= ? order by agent_id, id",
                rs -> { bought.computeIfAbsent(rs.getInt(1), k -> new ArrayList<>()).add(rs.getString(2)); }, session, Timestamp.from(dayAgo), Timestamp.from(at));
        Map<Integer, List<Held>> held = new HashMap<>();
        db.query("select agent_id, market, tech, qty, stake, base_price from investor_holding where session_id = ? and exit_at is null order by agent_id, id", rs -> {
            Double p = price.get(rs.getString(2));
            double px = p != null ? p : rs.getDouble(6);
            held.computeIfAbsent(rs.getInt(1), k -> new ArrayList<>()).add(new Held(rs.getString(2), rs.getString(3), rs.getDouble(4) * px * (1 - FEE) / rs.getDouble(5) - 1));
        }, session);
        Map<Integer, Double> cash = new HashMap<>();
        db.query("select agent_id, cash from portfolio where session_id = ?", rs -> { cash.put(rs.getInt(1), rs.getDouble(2)); }, session);
        Map<Integer, List<String>> picks = new HashMap<>();
        db.query("select distinct on (agent_id) agent_id, techs::text from investor_pick where session_id = ? and picked_at <= ? order by agent_id, picked_at desc", rs -> {
            List<String> keys = new ArrayList<>();
            for (Object k : json.readValue(rs.getString(2), List.class)) keys.add((String) k);
            picks.put(rs.getInt(1), keys);
        }, session, Timestamp.from(at));
        Map<Integer, Double> maxDd = new HashMap<>(), peak = new HashMap<>();
        db.query("select agent_id, equity from investor_equity where session_id = ? and at > ? and at <= ? order by agent_id, at", rs -> {
            int a = rs.getInt(1);
            double e = rs.getDouble(2), pk = Math.max(peak.getOrDefault(a, d7.getOrDefault(a, CAPITAL)), e);
            peak.put(a, pk);
            maxDd.merge(a, e / pk - 1, Math::min);
        }, session, Timestamp.from(weekAgo), Timestamp.from(at));

        List<Report> reps = new ArrayList<>();
        for (Inv i : invs.values()) {
            int a = i.agent();
            double eq = now.getOrDefault(a, CAPITAL);
            double[] t = trades.getOrDefault(a, new double[4]);
            reps.add(new Report(a, i.judgment(), 0, eq, eq / CAPITAL - 1, eq / d1.getOrDefault(a, CAPITAL) - 1, eq / d7.getOrDefault(a, CAPITAL) - 1,
                    cash.getOrDefault(a, CAPITAL), (int) t[0], (int) t[1], t[0] == 0 ? 0 : t[2] / t[0], t[3], Math.min(0, maxDd.getOrDefault(a, 0d)),
                    held.getOrDefault(a, List.of()), bought.getOrDefault(a, List.of()), sold.getOrDefault(a, List.of()), picks.getOrDefault(a, List.of())));
        }
        reps.sort((p, q) -> p.ret() != q.ret() ? Double.compare(q.ret(), p.ret()) : Integer.compare(p.agent(), q.agent()));
        List<Report> ranked = new ArrayList<>();
        for (int k = 0; k < reps.size(); k++) { Report r = reps.get(k); ranked.add(new Report(r.agent(), r.judgment(), k + 1, r.equity(), r.ret(), r.dayRet(), r.weekRet(), r.cash(),
                r.trades(), r.wins(), r.avgRet(), r.realized(), r.maxDd(), r.holdings(), r.bought(), r.sold(), r.picks())); }

        Map<Integer, Judgment> js = new TreeMap<>();
        Map<Integer, Double> weekRet = new TreeMap<>();
        for (Report r : ranked) { js.put(r.agent(), r.judgment()); weekRet.put(r.agent(), r.weekRet()); }
        Set<Integer> changedLately = new HashSet<>();
        for (Inv i : invs.values()) if (i.judgedAt() != null && i.judgedAt().isAfter(weekAgo)) changedLately.add(i.agent());
        Map<String, Map<String, Learning.Group>> ev = Learning.evidence(js, weekRet, changedLately);

        record Fb(int from, int to, String role, String text, Learning.Suggestion s) {}
        List<Fb> fb = new ArrayList<>();
        Report leader = ranked.get(0);
        for (int k = 1; k < ranked.size(); k++) {
            Report me = ranked.get(k);
            Map<String, int[]> mine = null;     // technique key → {rank, index into choices}
            List<TechniqueChooser.Choice> choices = null;
            List<Report> givers = k == 1 ? List.of(leader) : List.of(leader, ranked.get(k - 1));
            for (Report g : givers) {
                if (mine == null) {
                    choices = chooser.choose(me.judgment(), at, null, Integer.MAX_VALUE);
                    mine = new HashMap<>();
                    for (int c = 0; c < choices.size(); c++) mine.put(chooser.key(choices.get(c).k()), new int[]{c + 1, c});
                }
                Learning.Suggestion s = Learning.suggest(me.judgment(), g.judgment(), ev);
                String gp = g.picks().isEmpty() ? null : g.picks().get(0);
                int[] pr = gp == null ? null : mine.get(gp);
                TechniqueChooser.Choice pc = pr == null ? null : choices.get(pr[1]);
                fb.add(new Fb(g.agent(), me.agent(), g == leader ? "leader" : "above",
                        text(g, me, gp, pr == null ? 0 : pr[0], chooser.size(), pc, s, weekLabel), s));
            }
        }

        // learning: past suggestions (DB) + today's, the last log row per investor, returns against the league median
        Map<Integer, List<Learning.Received>> received = new HashMap<>();
        db.query("""
                select f.to_id, r.at, f.from_id, f.suggestion::text from roundtable_feedback f join roundtable r on r.session_id = f.session_id and r.day = f.day
                where f.session_id = ? and f.suggestion is not null and r.at > ? order by r.at, f.from_id""", rs -> {
            Map<?, ?> m = json.readValue(rs.getString(4), Map.class);
            received.computeIfAbsent(rs.getInt(1), x -> new ArrayList<>()).add(new Learning.Received(rs.getTimestamp(2).toInstant(), rs.getInt(3), suggestionOf(m)));
        }, session, Timestamp.from(at.minus(Duration.ofDays(60))));
        for (Fb f : fb) if (f.s() != null) received.computeIfAbsent(f.to(), x -> new ArrayList<>()).add(new Learning.Received(at, f.from(), f.s()));
        Map<Integer, Learning.Last> last = new HashMap<>();
        db.query("select distinct on (agent_id) agent_id, kind, at, dim, old_value, new_value, evidence::text from investor_learning where session_id = ? order by agent_id, id desc", rs -> {
            Object eb = json.readValue(rs.getString(7), Map.class).get("excessBefore");
            last.put(rs.getInt(1), new Learning.Last(rs.getString(2), rs.getTimestamp(3).toInstant(), rs.getString(4), rs.getString(5), rs.getString(6),
                    eb == null ? null : ((Number) eb).doubleValue()));
        }, session);
        double medWeek = Learning.median(weekRet.values());
        Map<Instant, Map<Integer, Double>> eqAt = new HashMap<>();
        Set<String> taken = new HashSet<>();
        for (Judgment j : js.values()) taken.add(j.key());
        List<Learning.Change> changes = new ArrayList<>();
        for (Inv i : invs.values()) {
            int a = i.agent();
            Judgment j = i.judgment();
            Instant since = i.judgedAt() != null ? i.judgedAt() : i.born();
            Learning.Last l = last.get(a);
            Double excessAfter = null;
            if (l != null && l.kind().equals("learn")) {
                Map<Integer, Double> base = eqAt.computeIfAbsent(l.at(), t -> equityAt(session, t));
                Map<Integer, Double> r = new HashMap<>();
                for (int b : js.keySet()) r.put(b, now.getOrDefault(b, CAPITAL) / base.getOrDefault(b, CAPITAL) - 1);
                excessAfter = r.get(a) - Learning.median(r.values());
            }
            Learning.Change c = Learning.check(a, j, l, at, excessAfter, taken);
            if (c != null) {
                changes.add(c);
                if (c.kind().equals("revert")) { taken.remove(j.key()); taken.add(c.after().key()); continue; }
            }
            Learning.Change n = Learning.learn(a, j, since, at, received.getOrDefault(a, List.of()), ev, taken, weekRet.get(a) - medWeek);
            if (n != null) { changes.add(n); taken.remove(j.key()); taken.add(n.after().key()); }
        }

        Date d = Date.valueOf(day);
        Timestamp ts = Timestamp.from(at);
        Integer done = tx.execute(st -> {
            if (db.update("insert into roundtable (session_id, day, at, reports, feedback, learned, kept, reverted) values (?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing",
                    session, d, ts, ranked.size(), fb.size(), (int) changes.stream().filter(c -> c.kind().equals("learn")).count(),
                    (int) changes.stream().filter(c -> c.kind().equals("keep")).count(), (int) changes.stream().filter(c -> c.kind().equals("revert")).count()) == 0) return 0;
            List<Object[]> rr = new ArrayList<>();
            for (Report r : ranked) rr.add(new Object[]{session, d, r.agent(), r.rank(), json.writeValueAsString(reportJson(r))});
            db.batchUpdate("insert into roundtable_report (session_id, day, agent_id, rank, report) values (?, ?, ?, ?, ?::jsonb)", rr);
            List<Object[]> fr = new ArrayList<>();
            for (Fb f : fb) fr.add(new Object[]{session, d, f.from(), f.to(), f.role(), f.text(), f.s() == null ? null : json.writeValueAsString(f.s())});
            db.batchUpdate("insert into roundtable_feedback (session_id, day, from_id, to_id, role, text, suggestion) values (?, ?, ?, ?, ?, ?, ?::jsonb)", fr);
            for (Learning.Change c : changes) {
                db.update("""
                        insert into investor_learning (session_id, agent_id, day, at, kind, dim, old_value, new_value, old_key, new_key, evidence)
                        values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb)""",
                        session, c.agent(), d, ts, c.kind(), c.dim(), c.oldValue(), c.newValue(), c.before().key(), c.after().key(), json.writeValueAsString(c.evidence()));
            }
            // judgment changes: free the old keys first so a swap between two investors cannot hit the unique key
            for (Learning.Change c : changes) if (!c.kind().equals("keep"))
                db.update("update investor set judgment_key = ? where session_id = ? and agent_id = ?", "~" + c.agent(), session, c.agent());
            for (Learning.Change c : changes) if (!c.kind().equals("keep"))
                db.update("update investor set judgment_key = ?, judgment = ?::jsonb, judged_at = ? where session_id = ? and agent_id = ?",
                        c.after().key(), json.writeValueAsString(c.after().values()), ts, session, c.agent());
            return 1;
        });
        return done == 1 ? new Result(day, ranked.size(), fb.size(), changes) : null;
    }

    private static Learning.Suggestion suggestionOf(Map<?, ?> m) {
        return new Learning.Suggestion((String) m.get("dim"), (String) m.get("from"), (String) m.get("to"), ((Number) m.get("gap")).doubleValue(),
                group((Map<?, ?>) m.get("with")), group((Map<?, ?>) m.get("without")));
    }
    private static Learning.Group group(Map<?, ?> m) { return new Learning.Group(((Number) m.get("n")).intValue(), ((Number) m.get("ret")).doubleValue()); }

    private Map<Integer, Double> equityAt(long session, Instant t) {
        Map<Integer, Double> out = new HashMap<>();
        db.query("select distinct on (agent_id) agent_id, equity from investor_equity where session_id = ? and at <= ? order by agent_id, at desc",
                rs -> { out.put(rs.getInt(1), rs.getDouble(2)); }, session, Timestamp.from(t));
        return out;
    }

    private static Map<String, Object> reportJson(Report r) {
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("rank", r.rank()); m.put("equity", r.equity()); m.put("ret", r.ret()); m.put("dayRet", r.dayRet()); m.put("weekRet", r.weekRet());
        m.put("cash", r.cash()); m.put("trades", r.trades()); m.put("wins", r.wins()); m.put("avgRet", r.avgRet()); m.put("realized", r.realized());
        m.put("maxDd", r.maxDd()); m.put("holdings", r.holdings()); m.put("bought", r.bought()); m.put("sold", r.sold());
        m.put("picks", r.picks()); m.put("judgment", r.judgment().values());
        return m;
    }

    // ── feedback text (giver = 나, receiver = 너) ──────────────────────────────

    static String pct(double x) { return pct(x, 1); }
    static String pct(double x, int digits) { return (x >= 0 ? "+" : "−") + String.format("%." + digits + "f", Math.abs(x * 100)) + "%"; }
    private static String won(double x) { return (x >= 0 ? "+" : "−") + new DecimalFormat("#,##0").format(Math.abs(Math.round(x))) + "원"; }
    private static String coin(String market) { return market.replace("KRW-", ""); }
    private static String record(Report r) {
        return r.trades() == 0 ? "아직 0건" : r.trades() + "건 · 승률 " + Math.round(r.winRate() * 100) + "% · 거래당 " + pct(r.avgRet(), 2) + " · 실현 " + won(r.realized());
    }

    /**
     * Detailed feedback from g to me, one point per line. gp = g's first technique, rank = its place in me's own ranking
     * (0 = not a candidate for me), of = number of techniques, pc = me's numbers for it, s = suggestion (may be null).
     */
    static String text(Report g, Report me, String gp, int rank, int of, TechniqueChooser.Choice pc, Learning.Suggestion s, String weekLabel) {
        List<String> out = new ArrayList<>();
        out.add("계좌: 나 " + pct(g.ret()) + " (오늘 " + pct(g.dayRet()) + ", " + weekLabel + " " + pct(g.weekRet()) + ") · 너 " + pct(me.ret())
                + " (오늘 " + pct(me.dayRet()) + ", " + weekLabel + " " + pct(me.weekRet()) + ") — 순위 나 " + g.rank() + "위, 너 " + me.rank() + "위.");
        out.add("끝난 거래: 나 " + record(g) + " / 너 " + record(me) + ".");
        out.add(weekLabel + " 최대 낙폭: 나 " + dd(g.maxDd()) + ", 너 " + dd(me.maxDd()) + ". 현금 비중: 나 " + Math.round(g.cash() / g.equity() * 100)
                + "%, 너 " + Math.round(me.cash() / me.equity() * 100) + "%.");
        out.add("보유 중: 나 " + holding(g) + " · 너 " + holding(me) + ".");
        out.add(today("나", g) + " " + today("너", me));
        if (gp == null) out.add("나는 지금 고른 기법 없이 현금으로 기다리는 중이야.");
        else if (rank == 0) out.add("내 1순위 기법 '" + Labels.tech(gp) + "'은 네 기준(" + Labels.criteria(me.judgment()) + ")으로는 후보에도 못 들어 (조건 밖이거나 성적 미달).");
        else out.add("내 1순위 기법 '" + Labels.tech(gp) + "'은 네 기준(" + Labels.criteria(me.judgment()) + ")으로 보면 " + String.format("%,d", of) + "개 중 "
                + String.format("%,d", rank) + "위야 (승률 " + String.format("%.1f", pc.win() * 100) + "%, 거래당 " + pct(pc.mean(), 2) + ", 거래 " + String.format("%,.0f", pc.n()) + "건)."
                + (me.picks().isEmpty() ? " 너는 지금 고른 기법이 없고." : me.picks().get(0).equals(gp) ? " 너도 같은 기법을 1순위로 쓰고 있어." : " 네 1순위는 '" + Labels.tech(me.picks().get(0)) + "'."));
        List<String> diff = new ArrayList<>();
        Map<String, Object> mv = me.judgment().values(), gv = g.judgment().values();
        for (String d : Judgment.SPACE.keySet())
            if (!mv.get(d).equals(gv.get(d))) diff.add(Labels.DIM.get(d) + "(너 " + Labels.value(d, mv.get(d)) + " · 나 " + Labels.value(d, gv.get(d)) + ")");
        out.add("판단이 다른 곳 " + diff.size() + "개: " + String.join(", ", diff) + ".");
        if (s != null) out.add("제안: '" + Labels.DIM.get(s.dim()) + "' 항목은 '" + Labels.value(s.dim(), s.from()) + "' 대신 '" + Labels.value(s.dim(), s.to())
                + "'을(를) 써 봐. 리그 전체 수익(" + weekLabel + ")으로 보면 '" + Labels.value(s.dim(), s.to()) + "'인 투자자 " + s.with().n() + "명은 평균 "
                + pct(s.with().ret(), 2) + ", '" + Labels.value(s.dim(), s.from()) + "'인 " + s.without().n() + "명은 평균 " + pct(s.without().ret(), 2)
                + " — " + String.format("%.2f", s.gap() * 100) + "%p 차이야.");
        else out.add("제안은 없어: 우리 판단 차이 중 리그 전체 수익(" + weekLabel + ")으로 " + String.format("%.1f", Learning.GAP * 100) + "%p 이상 앞서는 쪽이 아직 없어.");
        List<String> both = me.holdings().stream().map(Held::market).filter(m -> g.holdings().stream().anyMatch(h -> h.market().equals(m))).distinct().map(RoundTable::coin).toList();
        if (!both.isEmpty()) out.add("우리 둘 다 " + String.join(", ", both) + "을(를) 들고 있어.");
        return String.join("\n", out);
    }

    private static String dd(double x) { return x > -0.0005 ? "없음" : pct(x); }

    /** "3종목(PIEVERSE +0.8%, BTC −0.3%, XRP +0.1%)" (at most 5 named) or "없음". */
    private static String holding(Report r) {
        if (r.holdings().isEmpty()) return "없음";
        return r.holdings().size() + "종목(" + String.join(", ", r.holdings().stream().limit(5).map(h -> coin(h.market()) + " " + pct(h.ret())).toList())
                + (r.holdings().size() > 5 ? " 등" : "") + ")";
    }

    /** "오늘 나는 2건 팔고(KAVA +3.0% 목표 이익 도달 (익절) 등) 1건 샀어." */
    private static String today(String who, Report r) {
        if (r.sold().isEmpty() && r.bought().isEmpty()) return "오늘 " + who + "는 매매가 없었어.";
        StringBuilder b = new StringBuilder("오늘 " + who + "는 ");
        if (!r.sold().isEmpty()) {
            Sold best = r.sold().stream().max((p, q) -> Double.compare(p.ret(), q.ret())).orElseThrow();
            Sold worst = r.sold().stream().min((p, q) -> Double.compare(p.ret(), q.ret())).orElseThrow();
            b.append(r.sold().size()).append("건 팔았고(가장 좋은 건 ").append(coin(best.market())).append(' ').append(pct(best.ret())).append(" ").append(best.reason());
            if (r.sold().size() > 1) b.append(", 가장 나쁜 건 ").append(coin(worst.market())).append(' ').append(pct(worst.ret())).append(" ").append(worst.reason());
            b.append(") ");
        }
        b.append(r.bought().isEmpty() ? "새로 산 건 없어." : r.bought().size() + "건 샀어(" + String.join(", ", r.bought().stream().map(RoundTable::coin).limit(5).toList())
                + (r.bought().size() > 5 ? " 등" : "") + ").");
        return b.toString();
    }
}
