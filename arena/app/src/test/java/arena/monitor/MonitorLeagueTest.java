package arena.monitor;

import arena.common.ReplayClock;
import arena.investor.BtFixture;
import arena.investor.InvestorEngine;
import arena.investor.InvestorReplay;
import arena.investor.Population;
import arena.trading.CostModel;
import arena.trading.PaperTradingService;
import arena.trading.TradingMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/** The monitor's league section on a 48 h replay of the bt fixture: numbers agree with the ledger tables they summarize. */
@SpringBootTest
class MonitorLeagueTest {
    @Autowired MonitorService monitor;
    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;

    @SuppressWarnings("unchecked")
    @Test void leagueSectionSummarizesTheSession() {
        Instant from = BtFixture.asOf.minusSeconds(48 * 3600);
        ReplayClock clock = new ReplayClock(from);
        InvestorEngine e = new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock);
        long s = e.openSession("replay", "monitor", Population.gen0());
        InvestorReplay.run(e, clock, s, BtFixture.markets, BtFixture.chooser, from, BtFixture.asOf);

        Map<String, Object> l = monitor.league(s);
        long closes = db.queryForObject("select count(*) from investor_close where session_id = ?", Long.class, s);
        assertThat(l.get("closeCount")).isEqualTo(closes);
        List<Map<String, Object>> list = (List<Map<String, Object>>) l.get("closes");
        assertThat(list).hasSize((int) Math.min(12, closes));
        assertThat((String) list.get(0).get("bar")).isGreaterThan((String) list.get(1).get("bar"));   // newest first

        Map<String, Object> open = (Map<String, Object>) l.get("open"), closed = (Map<String, Object>) l.get("closed");
        long total = db.queryForObject("select count(*) from investor_holding where session_id = ?", Long.class, s);
        assertThat((Long) open.get("holdings") + (Long) closed.get("holdings")).isEqualTo(total);
        assertThat((Long) closed.get("holdings")).isPositive();

        Map<String, Object> eq = (Map<String, Object>) l.get("equity");
        assertThat(eq.get("investors")).isEqualTo(Population.SIZE);
        assertThat((BigDecimal) eq.get("best")).isGreaterThanOrEqualTo((BigDecimal) eq.get("median"));
        assertThat((BigDecimal) eq.get("median")).isGreaterThanOrEqualTo((BigDecimal) eq.get("worst"));
        List<Map<String, Object>> rank = (List<Map<String, Object>>) l.get("ranking");
        assertThat(rank).extracting(r -> r.get("rank")).containsExactly(1, 2, 3, 4, 5, Population.SIZE - 2, Population.SIZE - 1, Population.SIZE);
        assertThat(rank.get(0).get("equity")).isEqualTo(eq.get("best"));
        assertThat(rank.get(7).get("equity")).isEqualTo(eq.get("worst"));

        List<Map<String, Object>> fills = (List<Map<String, Object>>) l.get("fills");
        assertThat(fills).hasSize(15);
        for (Map<String, Object> f : fills) {
            assertThat(f.get("side")).isIn("BUY", "SELL");
            assertThat(f.get("pnl") == null).isEqualTo("BUY".equals(f.get("side")));   // profit only on a sell
        }
    }
}
