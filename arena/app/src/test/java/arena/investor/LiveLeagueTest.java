package arena.investor;

import arena.agent.InvestorAgents;
import arena.common.ReplayClock;
import arena.market.Candle;
import arena.market.UpbitApi;
import arena.technique.TechniqueStatsService;
import arena.trading.CostModel;
import arena.trading.PaperTradingService;
import arena.trading.TradingMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Live league on the bt fixture markets with a fake exchange: stats round-trip through technique_stat, the close of the
 * latest bar runs once on the agents with current prices of listed markets only, and price checks between closes sell
 * take-profit / stop-loss holdings like bt onTick.
 */
@SpringBootTest
class LiveLeagueTest {
    static final Instant BAR = BtFixture.asOf;

    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @Autowired InvestorAgents agents;
    @Autowired TechniqueStatsService stats;
    @Autowired RoundTable roundTable;

    /** Listed = fixture markets except KRW-AXL; tickers = last fixture close (or `override`), requests recorded. */
    static class FakeUpbit implements UpbitApi {
        final List<List<String>> asked = new ArrayList<>();
        final Map<String, BigDecimal> override = new HashMap<>();
        public List<String> krwMarkets() { return BtFixture.markets.keySet().stream().filter(m -> !m.equals("KRW-AXL")).toList(); }
        public List<Candle> hourCandles(String market, Instant to) { throw new UnsupportedOperationException(); }
        public List<Candle> minuteCandles(String market, Instant to) { throw new UnsupportedOperationException(); }
        public List<Candle> dayCandles(String market, Instant to) { throw new UnsupportedOperationException(); }
        @Override public Map<String, BigDecimal> tickers(List<String> markets) {
            asked.add(markets);
            Map<String, BigDecimal> out = new HashMap<>();
            for (String m : markets) {
                MarketSnapshot.Market d = BtFixture.markets.get(m);
                out.put(m, override.getOrDefault(m, BigDecimal.valueOf(d.x.c[d.indexAt(BAR.getEpochSecond())])));
            }
            return out;
        }
    }

    InvestorEngine engine(ReplayClock clock) { return new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock); }

    @Test void statsRoundTripThroughTheTable() {
        stats.store(BtFixture.stats, BAR);
        List<arena.technique.TechniqueStats.Stat> back = stats.load();
        assertThat(back).hasSize(BtFixture.stats.size());
        for (int k = 0; k < back.size(); k++) {                     // the table keeps no trimmed mean for the 90/30-day parts
            var a = back.get(k); var b = BtFixture.stats.get(k);
            assertThat(a.tech()).isEqualTo(b.tech());
            assertThat(a.weekly()).isEqualTo(b.weekly());
            assertThat(a.all()).isEqualTo(b.all());
            assertThat(List.of(a.test().n(), String.valueOf(a.test().win()), String.valueOf(a.test().mean()), a.recent().n(), String.valueOf(a.recent().win()), String.valueOf(a.recent().mean())))
                    .isEqualTo(List.of(b.test().n(), String.valueOf(b.test().win()), String.valueOf(b.test().mean()), b.recent().n(), String.valueOf(b.recent().win()), String.valueOf(b.recent().mean())));
        }
        TechniqueChooser c = new TechniqueChooser(back);
        for (Judgment j : Population.gen0())
            assertThat(c.choose(j, BAR, java.util.Set.of())).isEqualTo(BtFixture.chooser.choose(j, BAR, java.util.Set.of()));
    }

    @Test void latestCloseRunsOnceWithListedPrices() {
        stats.store(BtFixture.stats, BAR);
        boolean added = db.update("""
                insert into market_candle (market, interval, open_time, open, high, low, close, volume, value, source)
                values ('KRW-BTC', '1h', ?, 1, 1, 1, 1, 1, 1, 'test') on conflict do nothing""", Timestamp.from(BAR)) == 1;
        ReplayClock clock = new ReplayClock(BAR.plusSeconds(3600 + 10));     // 10 s after bar BAR closed
        FakeUpbit upbit = new FakeUpbit();
        MarketLoader loader = new MarketLoader(db) {
            @Override public Map<String, MarketSnapshot.Market> load(Instant upTo, Predicate<String> include) { return BtFixture.markets; }
        };
        LiveLeague league = new LiveLeague(engine(clock), agents, upbit, loader, stats, db, roundTable, clock);
        league.name = "league-test-" + System.nanoTime();
        try {
            long s = league.session();
            InvestorEngine.CloseResult r = league.closeLatest();
            assertThat(r.done()).isTrue();
            assertThat(r.picks()).isEqualTo(Population.SIZE);                 // first close: everyone picks
            assertThat(r.missed()).isZero();
            assertThat(upbit.asked).containsExactly(List.of("KRW-BTC", "KRW-CAP", "KRW-PIEVERSE", "KRW-XRP")); // delisted AXL not asked
            assertThat(db.queryForObject("select count(*) from investor_close where session_id = ? and bar = ?", Integer.class, s, Timestamp.from(BAR))).isEqualTo(1);
            assertThat(league.closeLatest()).isNull();                          // once per bar
            // the day's first close also held the round table: everyone reported, the leader got nothing, #2 one, the rest two
            Map<String, Object> rt = db.queryForMap("select reports, feedback, learned from roundtable where session_id = ?", s);
            assertThat(rt).containsEntry("reports", Population.SIZE).containsEntry("feedback", 1 + 2 * (Population.SIZE - 2)).containsEntry("learned", 0);
            assertThat(mapper.ledgerMismatches(s)).isEmpty();
            // a restart finds the same session
            LiveLeague again = new LiveLeague(engine(clock), agents, upbit, loader, stats, db, roundTable, clock);
            again.name = league.name;
            assertThat(again.session()).isEqualTo(s);
        } finally {
            agents.stop(league.session());
            if (added) db.update("delete from market_candle where market = 'KRW-BTC' and interval = '1h' and open_time = ? and source = 'test'", Timestamp.from(BAR));
        }
    }

    @Test void priceChecksSellTakeProfitAndStopLoss() {
        Instant from = BAR.minusSeconds(48 * 3600);
        ReplayClock clock = new ReplayClock(from);
        InvestorEngine e = engine(clock);
        long s = e.openSession("replay", "ticks", Population.gen0());
        InvestorReplay.run(e, clock, s, BtFixture.markets, BtFixture.chooser, from, BAR);
        List<String> watch = e.tpslMarkets(s);
        assertThat(watch).isNotEmpty();
        record H(long id, String market, BigDecimal tp, BigDecimal sl, BigDecimal slip) {}
        List<H> open = db.query("select id, market, tp_px, sl_px, slip from investor_holding where session_id = ? and exit_at is null and tp_px is not null",
                (rs, i) -> new H(rs.getLong(1), rs.getString(2), rs.getBigDecimal(3), rs.getBigDecimal(4), rs.getBigDecimal(5)), s);
        // first watched market far below every stop, the others far above every target; nothing else moves
        Map<String, BigDecimal> px = new HashMap<>();
        for (H h : open)
            px.merge(h.market(), h.market().equals(watch.get(0)) ? h.sl().divide(BigDecimal.TWO) : h.tp().multiply(BigDecimal.TWO),
                    h.market().equals(watch.get(0)) ? BigDecimal::min : BigDecimal::max);
        clock.advanceTo(BAR.plusSeconds(3600 + 30));
        assertThat(e.priceTicks(s, px)).isEqualTo(open.size());
        for (H h : open) {
            Map<String, Object> row = db.queryForMap("""
                    select h.reason, f.fill_price from investor_holding h join trade_fill f on f.order_id = h.sell_order_id where h.id = ?""", h.id());
            if (h.market().equals(watch.get(0))) {
                assertThat(row.get("reason")).isEqualTo("손절선 도달 (손절)");
            } else {
                assertThat(row.get("reason")).isEqualTo("목표 이익 도달 (익절)");
                assertThat((BigDecimal) row.get("fill_price")).isEqualByComparingTo(h.tp());   // limit at the target, no slippage
            }
        }
        assertThat(e.tpslMarkets(s)).isEmpty();
        assertThat(e.priceTicks(s, px)).isZero();                               // nothing left to sell
        assertThat(mapper.ledgerMismatches(s)).isEmpty();
    }
}
