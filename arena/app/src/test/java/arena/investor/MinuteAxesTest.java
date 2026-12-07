package arena.investor;

import arena.common.ReplayClock;
import arena.trading.CostModel;
import arena.trading.PaperTradingService;
import arena.trading.TradingMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The minute-bar judgment dimensions on the bt fixture (2026-12-08): gen0 with entry / trail spread like the live league
 * (V6). Replay: delayed buys fill on the next hourly bar by their trigger or expire, direct buys only for entry = now, the
 * trail flag follows the judgment, and two runs give the same ledger. 1-minute bars: a trailing stop sells after +3% and a
 * 3% give-back; a dip buy fills at its trigger, an untouched one expires once the stored minutes pass its window and stays
 * pending before that.
 */
@SpringBootTest
class MinuteAxesTest {
    static final Instant TO = BtFixture.asOf, FROM = TO.minusSeconds(48 * 3600);

    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;

    /** gen0 with the V6 spread: entry by index mod 3, trail alternating every 3. */
    static List<Judgment> spread() {
        List<Judgment> out = new ArrayList<>();
        List<Judgment> g = Population.gen0();
        for (int a = 0; a < g.size(); a++)
            out.add(Learning.with(Learning.with(g.get(a), "entry", List.of("now", "dip", "breakout").get(a % 3)), "trail", (a / 3) % 2 == 0 ? "no" : "yes"));
        return out;
    }

    record Run(long session, InvestorEngine engine, ReplayClock clock) {}

    Run replay(String name) {
        ReplayClock clock = new ReplayClock(FROM);
        InvestorEngine e = new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock);
        long s = e.openSession("replay", name, spread());
        InvestorReplay.run(e, clock, s, BtFixture.markets, BtFixture.chooser, FROM, TO);
        return new Run(s, e, clock);
    }

    @Test void judgmentKeysKeepBtFormatAtDefaults() {
        Judgment j = Population.gen0().get(0);
        assertThat(j.entry()).isEqualTo("now");
        assertThat(j.trail()).isEqualTo("no");
        assertThat(j.key()).doesNotContain("entry").doesNotContain("trail");
        assertThat(Learning.with(Learning.with(j, "entry", "dip"), "trail", "yes").key()).isEqualTo(j.key() + "|entry=dip|trail=yes");
        Map<String, Object> old = new java.util.HashMap<>(j.values());     // a stored judgment from before V6
        old.remove("entry");
        old.remove("trail");
        assertThat(Judgment.of(old::get)).isEqualTo(j);
        assertThat(spread().stream().map(Judgment::key).distinct()).hasSize(Population.SIZE);
    }

    @Test void replayFillsDelayedBuysByTriggerAndIsDeterministic() {
        Run a = replay("axes-a"), b = replay("axes-b");
        long s = a.session();
        List<Map<String, Object>> entries = db.queryForList("""
                select e.agent_id, e.kind, e.status, e.trigger_px, e.trail, e.entry_bar, h.base_price, h.trail as htrail, f.slippage_rate, e.slip
                from investor_entry e left join investor_holding h on h.id = e.holding_id left join trade_fill f on f.order_id = h.buy_order_id
                where e.session_id = ?""", s);
        assertThat(entries).isNotEmpty();
        Instant lastTrade = TO;   // the last replayed close (bar TO − 1 h) placed buys for trade hour TO, not checked yet
        for (Map<String, Object> e : entries) {
            int agent = (Integer) e.get("agent_id");
            assertThat(e.get("kind")).isEqualTo(List.of("now", "dip", "breakout").get(agent % 3));
            assertThat(e.get("trail")).isEqualTo((agent / 3) % 2 == 1);
            Instant bar = ((Timestamp) e.get("entry_bar")).toInstant();
            if (bar.equals(lastTrade)) { assertThat(e.get("status")).isEqualTo("pending"); continue; }
            assertThat(e.get("status")).isIn("filled", "expired");
            if (e.get("status").equals("filled")) {
                BigDecimal base = (BigDecimal) e.get("base_price"), trig = (BigDecimal) e.get("trigger_px");
                if (e.get("kind").equals("dip")) {
                    assertThat(base).isLessThanOrEqualTo(trig);
                    assertThat((BigDecimal) e.get("slippage_rate")).isZero();          // limit order
                } else {
                    assertThat(base).isGreaterThanOrEqualTo(trig.setScale(8, RoundingMode.HALF_UP));
                    assertThat((BigDecimal) e.get("slippage_rate")).isEqualByComparingTo((BigDecimal) e.get("slip"));
                }
                assertThat(e.get("htrail")).isEqualTo(e.get("trail"));
            }
        }
        assertThat(entries.stream().map(e -> e.get("status")).distinct().toList()).contains("filled", "expired");
        // direct buys at a close only for entry = now
        List<Integer> direct = db.queryForList("select distinct agent_id from trade_order where session_id = ? and side = 'BUY' and idempotency_key like '%:close:%'", Integer.class, s);
        assertThat(direct).isNotEmpty().allMatch(x -> x % 3 == 0);
        // holdings carry their investor's trail flag; every sell reason is a known one
        assertThat(db.queryForObject("select count(*) from investor_holding where session_id = ? and trail <> ((agent_id / 3) % 2 = 1)", Integer.class, s)).isZero();
        assertThat(db.queryForList("select distinct reason from investor_holding where session_id = ? and reason is not null", String.class, s))
                .allMatch(r -> r.equals(PriceRules.STOP) || r.equals(PriceRules.TARGET) || r.equals(PriceRules.TRAIL) || r.contains("보유 끝")
                        || r.contains("정리") || r.contains("20시간선"));
        assertThat(mapper.ledgerMismatches(s)).isEmpty();
        assertThat(BtFixture.orders(db, b.session())).isEqualTo(BtFixture.orders(db, s));
        assertThat(BtFixture.balances(db, b.session())).isEqualTo(BtFixture.balances(db, s));
    }

    @Test void minuteBarsDriveTrailingStopsAndDelayedBuys() {
        Run r = replay("axes-minutes");
        long s = r.session();
        db.update("update investor_entry set status = 'expired' where session_id = ? and status = 'pending'", s);   // start clean
        // a trailing holding without price levels
        Map<String, Object> h = db.queryForList("""
                select h.id, h.market, h.base_price, coalesce(h.peak_px, h.base_price) peak, coalesce(h.checked_to, date_trunc('minute', f.filled_at)) checked
                from investor_holding h join trade_fill f on f.order_id = h.buy_order_id
                where h.session_id = ? and h.exit_at is null and h.trail and h.tp_px is null order by h.id limit 1""", s).getFirst();
        String m = (String) h.get("market");
        BigDecimal base = (BigDecimal) h.get("base_price"), peak0 = (BigDecimal) h.get("peak");
        BigDecimal p = peak0.max(base.multiply(new BigDecimal("1.05"))).setScale(8, RoundingMode.HALF_UP);
        Instant t0 = ((Timestamp) h.get("checked")).toInstant();
        // a richest investor without a holding in another market gets three delayed buys placed by hand
        List<String> free = BtFixture.markets.keySet().stream().filter(x -> !x.equals(m)).sorted().toList();
        String other = free.get(0), late = free.get(1), w = free.get(2);   // one market per case
        int agent = db.queryForObject("""
                select p.agent_id from portfolio p where p.session_id = ? and not exists (select 1 from investor_holding h where h.session_id = p.session_id
                and h.agent_id = p.agent_id and h.exit_at is null) order by p.cash desc, p.agent_id limit 1""", Integer.class, s);
        String tech = "box-breakout|tp0.05sl0.03|any";
        Instant c = TO.plus(Duration.ofHours(2));                    // after the replay clock
        long filled = entry(s, agent, other, tech, "dip", c, c.plus(PriceRules.ENTRY_WINDOW), Instant.parse("2001-01-01T00:00:00Z"));
        long expired = entry(s, agent, late, tech, "breakout", c, c.plus(PriceRules.ENTRY_WINDOW), Instant.parse("2001-01-01T01:00:00Z"));
        Instant cw = c.plus(Duration.ofMinutes(20));
        long waiting = entry(s, agent, w, tech, "dip", cw, cw.plus(PriceRules.ENTRY_WINDOW), Instant.parse("2001-01-01T02:00:00Z"));
        Instant upTo = c.plus(Duration.ofMinutes(60));
        List<Object[]> rows = new ArrayList<>();
        BigDecimal x99 = p.multiply(new BigDecimal("0.99")).setScale(8, RoundingMode.HALF_UP), x90 = p.multiply(new BigDecimal("0.90")).setScale(8, RoundingMode.HALF_UP);
        rows.add(row(m, t0.plusSeconds(60), x99, p, x99));          // new peak, nothing sold
        rows.add(row(m, t0.plusSeconds(120), x99, x99, x90));        // 10% off the peak: trailing stop at peak × 0.97
        rows.add(row(other, c, bd(100), bd(100), bd(50)));           // the placing minute: ignored
        rows.add(row(other, c.plusSeconds(180), bd(100), bd(100), bd(98)));   // reaches the dip trigger 99
        rows.add(row(late, c.plusSeconds(120), bd(100), bd(100.4), bd(99)));                       // under the breakout trigger
        rows.add(row(late, c.plus(PriceRules.ENTRY_WINDOW).minusSeconds(60), bd(100), bd(100.4), bd(99)));   // last window minute stored
        rows.add(row(w, cw.plusSeconds(300), bd(100), bd(100), bd(99.5)));      // not at the trigger yet
        for (Object[] x : rows) db.update("insert into candle_1m (market, open_time, open, high, low, close, volume, value) values (?, ?, ?, ?, ?, ?, 1, 1)", x);
        try {
            r.clock().advanceTo(upTo.plusSeconds(40));
            assertThat(r.engine().minuteExits(s, upTo)).isGreaterThanOrEqualTo(1);
            Map<String, Object> sold = db.queryForMap("select h.reason, f.fill_price, h.slip from investor_holding h join trade_fill f on f.order_id = h.sell_order_id where h.id = ?", h.get("id"));
            assertThat(sold.get("reason")).isEqualTo(PriceRules.TRAIL);
            BigDecimal level = p.multiply(new BigDecimal("0.97"));
            assertThat((BigDecimal) sold.get("fill_price")).isEqualByComparingTo(level.multiply(BigDecimal.ONE.subtract((BigDecimal) sold.get("slip"))).setScale(8, RoundingMode.DOWN));

            Map<String, Object> f = db.queryForMap("""
                    select e.status, h.base_price, h.tp_px, h.sl_px, h.checked_to, h.trail, x.slippage_rate from investor_entry e join investor_holding h on h.id = e.holding_id
                    join trade_fill x on x.order_id = h.buy_order_id where e.id = ?""", filled);
            assertThat(f.get("status")).isEqualTo("filled");
            assertThat((BigDecimal) f.get("base_price")).isEqualByComparingTo("99");
            assertThat((BigDecimal) f.get("tp_px")).isEqualByComparingTo("103.95");
            assertThat((BigDecimal) f.get("sl_px")).isEqualByComparingTo("96.03");
            assertThat((BigDecimal) f.get("slippage_rate")).isZero();
            assertThat(((Timestamp) f.get("checked_to")).toInstant()).isEqualTo(c.plusSeconds(180));
            assertThat(db.queryForObject("select status from investor_entry where id = ?", String.class, expired)).isEqualTo("expired");
            Map<String, Object> wt = db.queryForMap("select status, checked_to from investor_entry where id = ?", waiting);
            assertThat(wt.get("status")).isEqualTo("pending");
            assertThat(((Timestamp) wt.get("checked_to")).toInstant()).isEqualTo(cw.plusSeconds(300));
            assertThat(r.engine().minuteExits(s, upTo)).isZero();                  // nothing more on the same minutes
            assertThat(mapper.ledgerMismatches(s)).isEmpty();
            assertThat(r.engine().watchMarkets(s)).contains(w);                    // still watched by the price poll
        } finally {
            for (Object[] x : rows) db.update("delete from candle_1m where market = ? and open_time = ?", x[0], x[1]);
        }
    }

    static BigDecimal bd(double v) { return BigDecimal.valueOf(v); }
    static Object[] row(String m, Instant t, BigDecimal o, BigDecimal hi, BigDecimal lo) { return new Object[]{m, Timestamp.from(t), o, hi, lo, o}; }

    /** A pending delayed buy placed by hand (quote 100, so dip = 99, breakout = 100.5). entryBar only keeps rows unique. */
    long entry(long s, int agent, String market, String tech, String kind, Instant created, Instant expires, Instant entryBar) {
        BigDecimal quote = bd(100);
        return db.queryForObject("""
                insert into investor_entry (session_id, agent_id, market, tech, kind, signal_bar, entry_bar, stake, quote, trigger_px, slip, trail, created_at, expires_at)
                values (?, ?, ?, ?, ?, ?, ?, 50000, ?, ?, 0.003, false, ?, ?) returning id""", Long.class,
                s, agent, market, tech, kind, Timestamp.from(entryBar), Timestamp.from(entryBar), quote, PriceRules.trigger(kind, quote),
                Timestamp.from(created), Timestamp.from(expires));
    }
}
