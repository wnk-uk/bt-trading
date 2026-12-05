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

import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Replays the 204 first-generation investors over the last 120 hours of the bt fixture markets (techniques-bt.json.gz) on
 * the PostgreSQL test DB, twice with fresh clocks: both runs give the same orders, fills and balances, and the ledger holds.
 */
@SpringBootTest
class InvestorReplayTest {
    static final Map<String, MarketSnapshot.Market> markets = BtFixture.markets;
    static final TechniqueChooser chooser = BtFixture.chooser;
    static final Instant to = BtFixture.asOf, from = to.minusSeconds(120 * 3600); // the last close needs the next bar's open

    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;

    record Run(long session, InvestorReplay.Summary summary, InvestorEngine engine) {}

    Run replay(String name) {
        ReplayClock clock = new ReplayClock(from);
        InvestorEngine engine = new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock);
        long session = engine.openSession("replay", name, Population.gen0());
        return new Run(session, InvestorReplay.run(engine, clock, session, markets, chooser, from, to), engine);
    }

    List<String> orders(long session) { return BtFixture.orders(db, session); }
    List<String> balances(long session) { return BtFixture.balances(db, session); }

    @Test void sameInputsGiveTheSameLedgerAndRulesHold() {
        Run a = replay("replay-a"), b = replay("replay-b");
        assertThat(a.summary().closes()).isEqualTo(120);
        assertThat(a.summary().buys()).isPositive();
        assertThat(a.summary().sells() + a.summary().priceExits()).isPositive();
        assertThat(a.summary().picks()).isGreaterThanOrEqualTo(204);
        assertThat(a.summary().rejected()).isZero();
        assertThat(b.summary()).isEqualTo(a.summary());
        assertThat(orders(b.session())).isEqualTo(orders(a.session()));
        assertThat(balances(b.session())).isEqualTo(balances(a.session()));

        for (long s : List.of(a.session(), b.session())) {
            assertThat(mapper.ledgerMismatches(s)).isEmpty();
            // never more open holdings than the investor's slots
            assertThat(db.queryForObject("""
                    select count(*) from (select h.agent_id, count(*) n, max((i.judgment->>'slots')::int) slots from investor_holding h
                    join investor i using (session_id, agent_id) where h.session_id = ? and h.exit_at is null group by h.agent_id) x where n > slots""",
                    Integer.class, s)).isZero();
            // holdings = ledger positions
            assertThat(db.queryForObject("""
                    select count(*) from position p full join (select agent_id, market, sum(qty) q from investor_holding
                    where session_id = ? and exit_at is null group by agent_id, market) h using (agent_id, market)
                    where p.session_id = ? and coalesce(p.qty, 0) <> coalesce(h.q, 0)""", Integer.class, s, s)).isZero();
            // a market sold at a close is not bought back at that close
            assertThat(db.queryForObject("""
                    select count(*) from investor_holding x join investor_holding y on x.session_id = y.session_id and x.agent_id = y.agent_id
                    and x.market = y.market and y.entry_bar = x.exit_at and x.reason not like '%(%'
                    where x.session_id = ?""", Integer.class, s)).isZero();
            // a buy only reads bars up to its signal bar: the signal bar is the hour before the entry bar
            assertThat(db.queryForObject("select count(*) from investor_holding where session_id = ? and entry_bar <> signal_bar + interval '1 hour'",
                    Integer.class, s)).isZero();
        }
        // the same close again does nothing
        List<String> before = orders(a.session());
        assertThat(a.engine().close(a.session(), new MarketSnapshot(from.getEpochSecond(), markets, Map.of(), null), chooser).done()).isFalse();
        assertThat(orders(a.session())).isEqualTo(before);
        assertThat(db.queryForObject("select count(*) from investor_close where session_id = ?", Integer.class, a.session())).isEqualTo(120);
    }
}
