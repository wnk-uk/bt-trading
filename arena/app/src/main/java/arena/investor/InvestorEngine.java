package arena.investor;

import arena.technique.Tech;
import arena.trading.OrderRequest;
import arena.trading.OrderResult;
import arena.trading.PaperTradingService;
import arena.trading.Quote;
import arena.trading.TradingMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;

/**
 * Runs the rule-based investors on the paper ledger (port of bt lib/live.mts): an hourly close = picks → close-time sells
 * → buys, all in one transaction and at most once per (session, bar); price exits (take-profit / stop-loss) between
 * closes. Decisions come from {@link InvestorRules}; money moves only through {@link PaperTradingService} (BigDecimal).
 */
@Service
public class InvestorEngine {
    private static final Logger log = LoggerFactory.getLogger(InvestorEngine.class);
    public static final BigDecimal CAPITAL = new BigDecimal("1000000");
    private static final BigDecimal FEE = new BigDecimal("0.0005");
    private static final Map<String, Tech> CATALOG = new HashMap<>();
    static { for (Tech t : Tech.CATALOG) CATALOG.put(t.key(), t); }

    private final PaperTradingService trading;
    private final TradingMapper ledger;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final JsonMapper json = JsonMapper.builder().build();

    public InvestorEngine(PaperTradingService trading, TradingMapper ledger, JdbcTemplate db, TransactionTemplate tx, Clock clock) {
        this.trading = trading;
        this.ledger = ledger;
        this.db = db;
        this.tx = tx;
        this.clock = clock;
    }

    /** `missed` = investors whose decider did not answer: their close-time sells still run (rules), no new pick or buys. */
    public record CloseResult(boolean done, int picks, int sells, int buys, int rejected, int missed) {}

    /** New session with one 1,000,000 KRW account per judgment (agent id = list index). */
    public long openSession(String kind, String name, List<Judgment> judgments) {
        return tx.execute(s -> {
            long session = trading.openSession(kind, name, CAPITAL, judgments.size(), 1);
            Instant now = clock.instant();
            for (int a = 0; a < judgments.size(); a++)
                db.update("insert into investor (session_id, agent_id, judgment_key, judgment, generation, born) values (?, ?, ?, ?::jsonb, 1, ?)",
                        session, a, judgments.get(a).key(), json.writeValueAsString(judgments.get(a).values()), Timestamp.from(now));
            return session;
        });
    }

    /** Active investors of a session and their judgments, by agent id. */
    public Map<Integer, Judgment> judgments(long session) {
        Map<Integer, Judgment> out = new TreeMap<>();
        for (Inv i : investors(session)) out.put(i.agent(), i.judgment());
        return out;
    }

    private record Inv(int agent, Judgment judgment) {}
    private record Open(InvestorRules.Holding h, BigDecimal qty, BigDecimal tp, BigDecimal sl, BigDecimal slip) {}
    private record Plan(InvestorRules.Pick pick, List<InvestorRules.Sell> sells) {}

    public CloseResult close(long session, MarketSnapshot snap, TechniqueChooser chooser) { return close(session, snap, chooser, Decider.DIRECT); }

    /**
     * Processes the close of bar `snap.barTime` (trade hour = bar + 1 h) at the clock's current time. Repeated calls do nothing.
     * Two asks to the decider: pick + close-time sells, then buys with the ledger cash after the sells; answers applied in agent order.
     */
    public CloseResult close(long session, MarketSnapshot snap, TechniqueChooser chooser, Decider decider) {
        Instant bar = Instant.ofEpochSecond(snap.barTime), tradeHour = bar.plusSeconds(3600);
        return tx.execute(s -> {
            if (db.update("insert into investor_close (session_id, bar, done_at, picks, sells, buys) values (?, ?, ?, 0, 0, 0) on conflict do nothing",
                    session, Timestamp.from(bar), Timestamp.from(clock.instant())) == 0) return new CloseResult(false, 0, 0, 0, 0, 0);
            Instant now = clock.instant();
            Map<Integer, Judgment> js = judgments(session);
            Map<Integer, InvestorRules.Pick> lastPick = lastPicks(session);
            Map<Integer, Set<String>> lost = lost(session, now);
            Map<Integer, List<Open>> open = openHoldings(session);
            Map<Integer, Double> peak = new HashMap<>();
            db.query("select agent_id, max(equity) from investor_equity where session_id = ? group by agent_id",
                    rs -> { peak.put(rs.getInt(1), Math.max(CAPITAL.doubleValue(), rs.getDouble(2))); }, session);

            Map<Integer, Function<Judgment, Plan>> planWork = new TreeMap<>();
            for (int a : js.keySet()) {
                InvestorRules.Pick prev = lastPick.get(a);
                Set<String> lostTechs = lost.getOrDefault(a, Set.of());
                List<InvestorRules.Holding> held = open.getOrDefault(a, List.of()).stream().map(Open::h).toList();
                planWork.put(a, j -> new Plan(InvestorRules.pick(j, prev, chooser, tradeHour, lostTechs), InvestorRules.sells(held, snap)));
            }
            Map<Integer, Plan> plans = decider.ask(session, js, planWork);

            int picks = 0, sells = 0, buys = 0, rejected = 0, missed = 0;
            Map<Integer, Function<Judgment, List<InvestorRules.Buy>>> buyWork = new TreeMap<>();
            for (int a : js.keySet()) {
                List<Open> mine = open.getOrDefault(a, List.of());
                Plan plan = plans.get(a);
                if (plan == null) {      // no answer: deterministic close-time sells only, previous pick kept, no buys
                    missed++;
                    plan = new Plan(null, InvestorRules.sells(mine.stream().map(Open::h).toList(), snap));
                } else if (plan.pick().from().equals(tradeHour)) {
                    db.update("insert into investor_pick (session_id, agent_id, picked_at, techs) values (?, ?, ?, ?::jsonb)",
                            session, a, Timestamp.from(tradeHour), json.writeValueAsString(plan.pick().keys()));
                    picks++;
                }
                Map<Long, Open> byId = new HashMap<>();
                for (Open o : mine) byId.put(o.h().id(), o);
                Set<Long> soldIds = new HashSet<>();
                Set<String> soldMarkets = new HashSet<>();
                for (InvestorRules.Sell x : plan.sells()) {
                    Open o = byId.get(x.holding().id());
                    if (sell(session, a, o, "close:" + bar, BigDecimal.valueOf(x.quote()), o.slip(), x.reason(), now)) {
                        soldIds.add(o.h().id());
                        soldMarkets.add(o.h().market());
                        sells++;
                    } else rejected++;
                }
                if (plan.pick() == null) continue;
                InvestorRules.Pick pick = plan.pick();
                List<InvestorRules.Holding> held = mine.stream().map(Open::h).filter(h -> !soldIds.contains(h.id())).toList();
                double cash = ledger.lockCash(session, a).doubleValue(), pk = peak.getOrDefault(a, CAPITAL.doubleValue());
                buyWork.put(a, j -> InvestorRules.buys(j, cash, held, soldMarkets, pk, InvestorRules.candidates(pick, snap), snap, tradeHour));
            }
            Map<Integer, List<InvestorRules.Buy>> bought = decider.ask(session, js, buyWork);
            for (int a : buyWork.keySet()) {
                List<InvestorRules.Buy> bs = bought.get(a);
                if (bs == null) { missed++; continue; }
                for (InvestorRules.Buy b : bs) if (buy(session, a, bar, tradeHour, b, now)) buys++; else rejected++;
            }
            snapshotEquity(session, snap, now);
            db.update("update investor_close set picks = ?, sells = ?, buys = ? where session_id = ? and bar = ?", picks, sells, buys, session, Timestamp.from(bar));
            return new CloseResult(true, picks, sells, buys, rejected, missed);
        });
    }

    /**
     * Price exits on one completed hourly bar (replay; live uses trade ticks): stop-loss first, a gap through a level fills at
     * the open (stop) or the level (take-profit limit). The entry bar has no opening gap. Sells at the clock's time.
     */
    public int priceExits(long session, long barTime, Map<String, MarketSnapshot.Market> markets) {
        return tx.execute(s -> {
            Instant now = clock.instant();
            int done = 0;
            for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet()) {
                for (Open o : e.getValue()) {
                    if (o.tp() == null || o.h().entryBar() > barTime) continue;
                    MarketSnapshot.Market m = markets.get(o.h().market());
                    int i = m == null ? -1 : m.indexAt(barTime);
                    if (i < 0 || m.x.time[i] != barTime) continue;
                    double tp = o.tp().doubleValue(), sl = o.sl().doubleValue();
                    boolean gap = o.h().entryBar() < barTime;
                    BigDecimal px = null, slip = o.slip();
                    String reason = null;
                    if (gap && m.x.o[i] <= sl) { px = BigDecimal.valueOf(m.x.o[i]); reason = "손절선 도달 (손절)"; }
                    else if (gap && m.x.o[i] >= tp) { px = o.tp(); slip = BigDecimal.ZERO; reason = "목표 이익 도달 (익절)"; }
                    else if (m.x.l[i] <= sl) { px = o.sl(); reason = "손절선 도달 (손절)"; }
                    else if (m.x.h[i] >= tp) { px = o.tp(); slip = BigDecimal.ZERO; reason = "목표 이익 도달 (익절)"; }
                    if (px != null && sell(session, e.getKey(), o, "price:" + Instant.ofEpochSecond(barTime), px, slip, reason, now)) done++;
                }
            }
            return done;
        });
    }

    /** Markets with open take-profit / stop-loss holdings (watched between closes). */
    public List<String> tpslMarkets(long session) {
        return db.queryForList("select distinct market from investor_holding where session_id = ? and exit_at is null and tp_px is not null order by market",
                String.class, session);
    }

    /**
     * Live price check between closes (bt onTick): at or below the stop → market sell at that price with the entry slippage;
     * at or above the target → limit sell at the target, no slippage. Sells at the clock's time.
     */
    public int priceTicks(long session, Map<String, BigDecimal> price) {
        return tx.execute(s -> {
            Instant now = clock.instant();
            int done = 0;
            for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet())
                for (Open o : e.getValue()) {
                    BigDecimal px = price.get(o.h().market());
                    if (o.tp() == null || px == null) continue;
                    boolean ok = false;
                    if (px.compareTo(o.sl()) <= 0) ok = sell(session, e.getKey(), o, "tick", px, o.slip(), "손절선 도달 (손절)", now);
                    else if (px.compareTo(o.tp()) >= 0) ok = sell(session, e.getKey(), o, "tick", o.tp(), BigDecimal.ZERO, "목표 이익 도달 (익절)", now);
                    if (ok) done++;
                }
            return done;
        });
    }

    private boolean sell(long session, int agent, Open o, String decision, BigDecimal quote, BigDecimal slip, String reason, Instant now) {
        OrderResult r = trading.place(OrderRequest.sell(session, agent, decision + ":" + o.h().id(), o.h().market(), o.qty(), now).withSlippage(slip),
                new Quote(o.h().market(), quote, now, BigDecimal.ZERO));
        if (!r.filled()) { log.warn("sell rejected: session {} agent {} {} {}", session, agent, o.h().market(), r.rejectReason()); return false; }
        db.update("update investor_holding set sell_order_id = ?, exit_at = ?, exit_value = ?, reason = ? where id = ? and exit_at is null",
                r.orderId(), Timestamp.from(now), r.grossKrw().subtract(r.feeKrw()), reason, o.h().id());
        return true;
    }

    private boolean buy(long session, int agent, Instant bar, Instant tradeHour, InvestorRules.Buy b, Instant now) {
        BigDecimal krw = BigDecimal.valueOf(b.stake()).setScale(8, RoundingMode.DOWN);
        BigDecimal quote = BigDecimal.valueOf(b.quote()), slip = BigDecimal.valueOf(b.slip());
        OrderResult r = trading.place(OrderRequest.buy(session, agent, "close:" + bar + ":" + b.market(), b.market(), krw, now).withSlippage(slip),
                new Quote(b.market(), quote, now, BigDecimal.ZERO));
        if (!r.filled()) { log.warn("buy rejected: session {} agent {} {} {}", session, agent, b.market(), r.rejectReason()); return false; }
        db.update("""
                insert into investor_holding (session_id, agent_id, market, tech, signal_bar, entry_bar, base_price, slip, tp_px, sl_px, qty, stake, buy_order_id)
                values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                session, agent, b.market(), b.tech(), Timestamp.from(bar), Timestamp.from(tradeHour), quote, slip,
                b.tpPx() == null ? null : BigDecimal.valueOf(b.tpPx()), b.slPx() == null ? null : BigDecimal.valueOf(b.slPx()), r.qty(), krw, r.orderId());
        return true;
    }

    /** bt snapshotEquity: cash + holdings at the current price (else the buy quote) after fee. */
    private void snapshotEquity(long session, MarketSnapshot snap, Instant now) {
        Map<Integer, BigDecimal> eq = new TreeMap<>();
        db.query("select agent_id, cash from portfolio where session_id = ?", rs -> { eq.put(rs.getInt(1), rs.getBigDecimal(2)); }, session);
        Set<Integer> alive = new HashSet<>(db.queryForList("select agent_id from investor where session_id = ? and retired is null", Integer.class, session));
        for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet())
            for (Open o : e.getValue()) {
                Double p = snap.price.get(o.h().market());
                BigDecimal px = p != null ? BigDecimal.valueOf(p) : BigDecimal.valueOf(o.h().basePrice());
                eq.merge(e.getKey(), o.qty().multiply(px).multiply(BigDecimal.ONE.subtract(FEE)).setScale(8, RoundingMode.DOWN), BigDecimal::add);
            }
        List<Object[]> rows = new ArrayList<>();
        eq.forEach((a, v) -> { if (alive.contains(a)) rows.add(new Object[]{session, a, Timestamp.from(now), v}); });
        db.batchUpdate("insert into investor_equity (session_id, agent_id, at, equity) values (?, ?, ?, ?) on conflict do nothing", rows);
    }

    private List<Inv> investors(long session) {
        return db.query("select agent_id, judgment::text from investor where session_id = ? and retired is null order by agent_id", (rs, i) -> {
            Map<?, ?> v = json.readValue(rs.getString(2), Map.class);
            return new Inv(rs.getInt(1), Judgment.of(d -> v.get(d)));
        }, session);
    }

    private Map<Integer, InvestorRules.Pick> lastPicks(long session) {
        Map<Integer, InvestorRules.Pick> out = new HashMap<>();
        // picks made before the investor's judgment last changed (round-table learning) are not reused: it re-chooses
        db.query("""
                select distinct on (p.agent_id) p.agent_id, p.picked_at, p.techs::text from investor_pick p
                join investor i on i.session_id = p.session_id and i.agent_id = p.agent_id
                where p.session_id = ? and (i.judged_at is null or p.picked_at > i.judged_at) order by p.agent_id, p.picked_at desc""", rs -> {
            List<String> keys = new ArrayList<>();
            for (Object k : json.readValue(rs.getString(3), List.class)) keys.add((String) k);
            out.put(rs.getInt(1), new InvestorRules.Pick(rs.getTimestamp(2).toInstant(), keys));
        }, session);
        return out;
    }

    /** bt memory: techniques with negative realized P&L over the last MEMORY_DAYS (per investor). */
    private Map<Integer, Set<String>> lost(long session, Instant now) {
        Map<Integer, Set<String>> out = new HashMap<>();
        db.query("""
                select agent_id, tech from investor_holding where session_id = ? and exit_at >= ?
                group by agent_id, tech having sum(exit_value - stake) < 0""",
                rs -> { out.computeIfAbsent(rs.getInt(1), k -> new HashSet<>()).add(rs.getString(2)); },
                session, Timestamp.from(now.minus(Duration.ofDays(Judgment.MEMORY_DAYS))));
        return out;
    }

    private Map<Integer, List<Open>> openHoldings(long session) {
        Map<Integer, List<Open>> out = new TreeMap<>();
        db.query("""
                select id, agent_id, market, tech, entry_bar, base_price, qty, slip, tp_px, sl_px from investor_holding
                where session_id = ? and exit_at is null order by agent_id, id""", rs -> {
            BigDecimal qty = rs.getBigDecimal(7), slip = rs.getBigDecimal(8);
            String tech = rs.getString(4);
            InvestorRules.Holding h = new InvestorRules.Holding(rs.getLong(1), rs.getString(3), tech, CATALOG.get(tech).exit(),
                    rs.getTimestamp(5).toInstant().getEpochSecond(), rs.getBigDecimal(6).doubleValue(), qty.doubleValue(), slip.doubleValue());
            out.computeIfAbsent(rs.getInt(2), k -> new ArrayList<>()).add(new Open(h, qty, rs.getBigDecimal(9), rs.getBigDecimal(10), slip));
        }, session);
        return out;
    }
}
