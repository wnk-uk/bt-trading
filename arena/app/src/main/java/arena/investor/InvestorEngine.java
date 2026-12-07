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
import java.time.temporal.ChronoUnit;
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

    /**
     * `missed` = investors whose decider did not answer: their close-time sells still run (rules), no new pick or buys.
     * `entries` = delayed buys placed (Judgment.entry dip / breakout), filled later by price or dropped.
     */
    public record CloseResult(boolean done, int picks, int sells, int buys, int rejected, int missed, int entries) {}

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
    /** peak = highest price seen since the buy; checkedTo = last 1-minute bar checked (else the buy's minute). */
    private record Open(InvestorRules.Holding h, BigDecimal qty, BigDecimal tp, BigDecimal sl, BigDecimal slip, boolean trail,
                        BigDecimal peak, Instant checkedTo) {
        boolean watched() { return tp != null || trail; }
        BigDecimal base() { return BigDecimal.valueOf(h.basePrice()); }
    }
    /** A pending delayed buy (investor_entry). */
    private record Entry(long id, int agent, String market, String tech, String kind, Instant signalBar, Instant entryBar, BigDecimal stake,
                         BigDecimal trigger, BigDecimal slip, boolean trail, Instant expires, Instant checkedTo) {}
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
                    session, Timestamp.from(bar), Timestamp.from(clock.instant())) == 0) return new CloseResult(false, 0, 0, 0, 0, 0, 0);
            Instant now = clock.instant();
            expireEntries(session, now);   // last hour's delayed buys that never reached their price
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

            int picks = 0, sells = 0, buys = 0, rejected = 0, missed = 0, entries = 0;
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
                Judgment j = js.get(a);
                for (InvestorRules.Buy b : bs) {
                    if (!j.entry().equals("now")) { entry(session, a, bar, tradeHour, b, j, now); entries++; }
                    else if (buy(session, a, bar, tradeHour, b, j.trail().equals("yes"), now)) buys++;
                    else rejected++;
                }
            }
            snapshotEquity(session, snap, now);
            db.update("update investor_close set picks = ?, sells = ?, buys = ? where session_id = ? and bar = ?", picks, sells, buys, session, Timestamp.from(bar));
            return new CloseResult(true, picks, sells, buys, rejected, missed, entries);
        });
    }

    /**
     * Price decisions on one completed hourly bar (replay; live uses prices and 1-minute bars): exits of holdings by
     * {@link PriceRules#exit} (the buy's own bar has no opening gap), then delayed buys placed at the previous close fill on
     * this bar or expire. Sells and buys at the clock's time.
     */
    public int priceExits(long session, long barTime, Map<String, MarketSnapshot.Market> markets) {
        return tx.execute(s -> {
            Instant now = clock.instant();
            int done = 0;
            for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet()) {
                for (Open o : e.getValue()) {
                    if (!o.watched() || o.h().entryBar() > barTime) continue;
                    PriceRules.Bar b = hourBar(markets.get(o.h().market()), barTime);
                    if (b == null) continue;
                    if (exit(session, e.getKey(), o, o.peak(), b, o.h().entryBar() < barTime, "price:" + Instant.ofEpochSecond(barTime), now)) done++;
                    else if (b.high().compareTo(o.peak()) > 0) db.update("update investor_holding set peak_px = ? where id = ?", b.high(), o.h().id());
                }
            }
            for (Entry e : pendingEntries(session)) {
                if (e.entryBar().getEpochSecond() != barTime) continue;
                PriceRules.Bar b = hourBar(markets.get(e.market()), barTime);
                PriceRules.Fill f = b == null ? null : PriceRules.entry(e.kind(), e.trigger(), b);
                if (f != null) fillEntry(session, e, f, Instant.ofEpochSecond(barTime + 3600), now);
            }
            expireEntries(session, now);
            return done;
        });
    }

    private static PriceRules.Bar hourBar(MarketSnapshot.Market m, long barTime) {
        int i = m == null ? -1 : m.indexAt(barTime);
        if (i < 0 || m.x.time[i] != barTime) return null;
        return new PriceRules.Bar(BigDecimal.valueOf(m.x.o[i]), BigDecimal.valueOf(m.x.h[i]), BigDecimal.valueOf(m.x.l[i]));
    }

    /** Sells `o` when {@link PriceRules#exit} says so on bar `b` (peak = highest price before it). */
    private boolean exit(long session, int agent, Open o, BigDecimal peak, PriceRules.Bar b, boolean gap, String decision, Instant now) {
        PriceRules.Exit x = PriceRules.exit(o.tp(), o.sl(), o.trail(), o.base(), peak, b, gap);
        return x != null && sell(session, agent, o, decision, x.price(), x.limit() ? BigDecimal.ZERO : o.slip(), x.reason(), now);
    }

    /** Markets watched between closes: holdings with take-profit / stop-loss or a trailing stop, and pending delayed buys. */
    public List<String> watchMarkets(long session) {
        return db.queryForList("""
                select market from investor_holding where session_id = ? and exit_at is null and (tp_px is not null or trail)
                union select market from investor_entry where session_id = ? and status = 'pending' order by market""", String.class, session, session);
    }

    /**
     * Live prices between closes (bt onTick), each price as a bar of one price: holdings sell by {@link PriceRules#exit}
     * (a stop at that price with the entry slippage, a target as a limit at the target); the peak for the trailing stop is
     * the one from the checked 1-minute bars (raising it from live prices would let later prices judge earlier minutes); pending delayed buys inside their window fill when the price reaches the trigger. At the clock's time.
     */
    public int priceTicks(long session, Map<String, BigDecimal> price) {
        return tx.execute(s -> {
            Instant now = clock.instant();
            int done = 0;
            for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet())
                for (Open o : e.getValue()) {
                    BigDecimal px = price.get(o.h().market());
                    if (!o.watched() || px == null) continue;
                    if (exit(session, e.getKey(), o, o.peak(), PriceRules.Bar.of(px), true, "tick", now)) done++;
                }
            for (Entry e : pendingEntries(session)) {
                BigDecimal px = price.get(e.market());
                if (px == null || !now.isBefore(e.expires())) continue;
                PriceRules.Fill f = PriceRules.entry(e.kind(), e.trigger(), PriceRules.Bar.of(px));
                if (f != null) fillEntry(session, e, f, now.truncatedTo(ChronoUnit.MINUTES), now);
            }
            return done;
        });
    }

    /**
     * Stored 1-minute bars completed before `upTo` (2026-12-07: the 5 s price poll misses levels touched for a moment; bt
     * sees every trade). Holdings: minutes after the last checked one (else after the buy minute), in order, by
     * {@link PriceRules#exit}, the peak rising with each minute's high after it is checked. Pending delayed buys: minutes
     * after the placing minute and before the window ends fill by {@link PriceRules#entry}; once the stored minutes pass the
     * window, unfilled ones expire. A market's minutes count as checked only up to its latest stored minute. Runs after
     * each 1-minute collection, so a fill is booked (at the clock's time, at the bar's price) a few minutes after the touch.
     */
    public int minuteExits(long session, Instant upTo) {
        return tx.execute(s -> {
            Instant now = clock.instant(), last = upTo.minus(Duration.ofMinutes(1));
            int done = 0;
            Map<String, Instant> stored = new HashMap<>();
            for (Map.Entry<Integer, List<Open>> e : openHoldings(session).entrySet())
                for (Open o : e.getValue()) {
                    if (!o.watched()) continue;
                    Instant to = coverage(stored, o.h().market(), last);
                    BigDecimal peak = o.peak();
                    boolean sold = false;
                    for (Map.Entry<Instant, PriceRules.Bar> m : minutes(o.h().market(), o.checkedTo(), to).entrySet()) {
                        if (exit(session, e.getKey(), o, peak, m.getValue(), true, "minute:" + m.getKey(), now)) { sold = true; done++; break; }
                        peak = peak.max(m.getValue().high());
                    }
                    if (!sold && to.isAfter(o.checkedTo()))
                        db.update("update investor_holding set peak_px = ?, checked_to = ? where id = ?", peak, Timestamp.from(to), o.h().id());
                }
            for (Entry e : pendingEntries(session)) {
                Instant to = coverage(stored, e.market(), last);
                Instant end = to.isBefore(e.expires()) ? to : e.expires().minusNanos(1);
                boolean filled = false;
                for (Map.Entry<Instant, PriceRules.Bar> m : minutes(e.market(), e.checkedTo(), end).entrySet()) {
                    PriceRules.Fill f = PriceRules.entry(e.kind(), e.trigger(), m.getValue());
                    if (f != null) { fillEntry(session, e, f, m.getKey(), now); filled = true; break; }
                }
                if (filled) continue;
                if (!to.plus(Duration.ofMinutes(1)).isBefore(e.expires()))
                    db.update("update investor_entry set status = 'expired', done_at = ? where id = ?", Timestamp.from(now), e.id());
                else if (to.isAfter(e.checkedTo())) db.update("update investor_entry set checked_to = ? where id = ?", Timestamp.from(to), e.id());
            }
            return done;
        });
    }

    /** Last minute of `market` that counts as checked: `last`, or its latest stored minute if older (collection behind). */
    private Instant coverage(Map<String, Instant> cache, String market, Instant last) {
        return cache.computeIfAbsent(market, m -> {
            Timestamp t = db.queryForObject("select max(open_time) from candle_1m where market = ? and open_time <= ?", Timestamp.class, m, Timestamp.from(last));
            return t == null ? Instant.EPOCH : t.toInstant();
        });
    }

    /** 1-minute bars with after < open time <= to, oldest first. */
    private Map<Instant, PriceRules.Bar> minutes(String market, Instant after, Instant to) {
        Map<Instant, PriceRules.Bar> out = new TreeMap<>();
        if (!to.isAfter(after)) return out;
        db.query("select open_time, open, high, low from candle_1m where market = ? and open_time > ? and open_time <= ? order by open_time",
                rs -> { out.put(rs.getTimestamp(1).toInstant(), new PriceRules.Bar(rs.getBigDecimal(2), rs.getBigDecimal(3), rs.getBigDecimal(4))); },
                market, Timestamp.from(after), Timestamp.from(to));
        return out;
    }

    private boolean sell(long session, int agent, Open o, String decision, BigDecimal quote, BigDecimal slip, String reason, Instant now) {
        OrderResult r = trading.place(OrderRequest.sell(session, agent, decision + ":" + o.h().id(), o.h().market(), o.qty(), now).withSlippage(slip),
                new Quote(o.h().market(), quote, now, BigDecimal.ZERO));
        if (!r.filled()) { log.warn("sell rejected: session {} agent {} {} {}", session, agent, o.h().market(), r.rejectReason()); return false; }
        db.update("update investor_holding set sell_order_id = ?, exit_at = ?, exit_value = ?, reason = ? where id = ? and exit_at is null",
                r.orderId(), Timestamp.from(now), r.grossKrw().subtract(r.feeKrw()), reason, o.h().id());
        return true;
    }

    private boolean buy(long session, int agent, Instant bar, Instant tradeHour, InvestorRules.Buy b, boolean trail, Instant now) {
        BigDecimal krw = BigDecimal.valueOf(b.stake()).setScale(8, RoundingMode.DOWN);
        BigDecimal quote = BigDecimal.valueOf(b.quote()), slip = BigDecimal.valueOf(b.slip());
        return holding(session, agent, "close:" + bar + ":" + b.market(), b.market(), b.tech(), bar, tradeHour, krw, quote, slip, slip,
                b.tpPx() == null ? null : BigDecimal.valueOf(b.tpPx()), b.slPx() == null ? null : BigDecimal.valueOf(b.slPx()), trail, null, now) != null;
    }

    /**
     * Buys and records the holding. fillSlip = slippage of this buy (0 for a limit fill); slip = the holding's slippage for
     * its sells. checkedTo = 1-minute bars up to here are already behind the buy (null = the buy's minute). Returns its id.
     */
    private Long holding(long session, int agent, String decision, String market, String tech, Instant bar, Instant tradeHour, BigDecimal krw,
                         BigDecimal quote, BigDecimal fillSlip, BigDecimal slip, BigDecimal tp, BigDecimal sl, boolean trail, Instant checkedTo, Instant now) {
        OrderResult r = trading.place(OrderRequest.buy(session, agent, decision, market, krw, now).withSlippage(fillSlip),
                new Quote(market, quote, now, BigDecimal.ZERO));
        if (!r.filled()) { log.warn("buy rejected: session {} agent {} {} {}", session, agent, market, r.rejectReason()); return null; }
        return db.queryForObject("""
                insert into investor_holding (session_id, agent_id, market, tech, signal_bar, entry_bar, base_price, slip, tp_px, sl_px, qty, stake,
                                              buy_order_id, trail, peak_px, checked_to)
                values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) returning id""", Long.class,
                session, agent, market, tech, Timestamp.from(bar), Timestamp.from(tradeHour), quote, slip, tp, sl, r.qty(), krw, r.orderId(),
                trail, quote, checkedTo == null ? null : Timestamp.from(checkedTo));
    }

    /**
     * Fills a pending delayed buy at `fill` (stake capped by the cash now; tp / sl from the fill price, like a direct buy from
     * its quote). checkedTo = the bar that filled it (later bars are checked for exits). Returns false when rejected.
     */
    private boolean fillEntry(long session, Entry e, PriceRules.Fill fill, Instant checkedTo, Instant now) {
        BigDecimal cash = ledger.lockCash(session, e.agent());
        BigDecimal krw = e.stake().min(cash).setScale(8, RoundingMode.DOWN);
        Long id = null;
        boolean held = db.queryForObject("select count(*) from investor_holding where session_id = ? and agent_id = ? and market = ? and exit_at is null",
                Integer.class, session, e.agent(), e.market()) > 0;
        if (!held && krw.compareTo(BigDecimal.valueOf(InvestorRules.MIN_ORDER)) >= 0) {
            Tech.Exit x = CATALOG.get(e.tech()).exit();
            BigDecimal tp = x instanceof Tech.TpSl t ? fill.price().multiply(BigDecimal.valueOf(1 + t.tp())) : null;
            BigDecimal sl = x instanceof Tech.TpSl t ? fill.price().multiply(BigDecimal.valueOf(1 - t.sl())) : null;
            id = holding(session, e.agent(), "entry:" + e.id(), e.market(), e.tech(), e.signalBar(), e.entryBar(), krw, fill.price(),
                    fill.limit() ? BigDecimal.ZERO : e.slip(), e.slip(), tp, sl, e.trail(), checkedTo, now);
        }
        db.update("update investor_entry set status = ?, holding_id = ?, done_at = ? where id = ?", id != null ? "filled" : "rejected", id, Timestamp.from(now), e.id());
        return id != null;
    }

    private void entry(long session, int agent, Instant bar, Instant tradeHour, InvestorRules.Buy b, Judgment j, Instant now) {
        BigDecimal quote = BigDecimal.valueOf(b.quote());
        db.update("""
                insert into investor_entry (session_id, agent_id, market, tech, kind, signal_bar, entry_bar, stake, quote, trigger_px, slip, trail, created_at, expires_at)
                values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                session, agent, b.market(), b.tech(), j.entry(), Timestamp.from(bar), Timestamp.from(tradeHour),
                BigDecimal.valueOf(b.stake()).setScale(8, RoundingMode.DOWN), quote, PriceRules.trigger(j.entry(), quote), BigDecimal.valueOf(b.slip()),
                j.trail().equals("yes"), Timestamp.from(now), Timestamp.from(now.plus(PriceRules.ENTRY_WINDOW)));
    }

    private List<Entry> pendingEntries(long session) {
        return db.query("""
                select id, agent_id, market, tech, kind, signal_bar, entry_bar, stake, trigger_px, slip, trail, expires_at,
                       coalesce(checked_to, date_trunc('minute', created_at))
                from investor_entry where session_id = ? and status = 'pending' order by id""", (rs, i) -> new Entry(rs.getLong(1), rs.getInt(2),
                rs.getString(3), rs.getString(4), rs.getString(5), rs.getTimestamp(6).toInstant(), rs.getTimestamp(7).toInstant(), rs.getBigDecimal(8),
                rs.getBigDecimal(9), rs.getBigDecimal(10), rs.getBoolean(11), rs.getTimestamp(12).toInstant(), rs.getTimestamp(13).toInstant()), session);
    }

    private int expireEntries(long session, Instant now) {
        return db.update("update investor_entry set status = 'expired', done_at = ? where session_id = ? and status = 'pending'", Timestamp.from(now), session);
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
                select h.id, h.agent_id, h.market, h.tech, h.entry_bar, h.base_price, h.qty, h.slip, h.tp_px, h.sl_px, h.trail,
                       coalesce(h.peak_px, h.base_price), coalesce(h.checked_to, date_trunc('minute', f.filled_at))
                from investor_holding h join trade_fill f on f.order_id = h.buy_order_id
                where h.session_id = ? and h.exit_at is null order by h.agent_id, h.id""", rs -> {
            BigDecimal qty = rs.getBigDecimal(7), slip = rs.getBigDecimal(8);
            String tech = rs.getString(4);
            InvestorRules.Holding h = new InvestorRules.Holding(rs.getLong(1), rs.getString(3), tech, CATALOG.get(tech).exit(),
                    rs.getTimestamp(5).toInstant().getEpochSecond(), rs.getBigDecimal(6).doubleValue(), qty.doubleValue(), slip.doubleValue());
            out.computeIfAbsent(rs.getInt(2), k -> new ArrayList<>()).add(new Open(h, qty, rs.getBigDecimal(9), rs.getBigDecimal(10), slip,
                    rs.getBoolean(11), rs.getBigDecimal(12), rs.getTimestamp(13).toInstant()));
        }, session);
        return out;
    }
}
