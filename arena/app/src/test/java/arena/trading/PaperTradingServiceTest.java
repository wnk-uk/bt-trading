package arena.trading;

import arena.common.ReplayClock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;

import static org.assertj.core.api.Assertions.assertThat;

/** Runs against the real PostgreSQL test database (arena_test). Each test uses its own session. */
@SpringBootTest
class PaperTradingServiceTest {
    static final Instant T0 = Instant.parse("2026-12-01T00:00:00Z");
    static final BigDecimal M = new BigDecimal("1000000");
    static final BigDecimal BIG = new BigDecimal("30000000000"); // 24h value 300억 -> slippage 0.1%
    static final BigDecimal SMALL = new BigDecimal("100000000"); // 1억 -> 0.5%

    @TestConfiguration
    static class Cfg { @Bean @org.springframework.context.annotation.Primary ReplayClock replayClock() { return new ReplayClock(T0); } }

    @Autowired PaperTradingService svc;
    @Autowired TradingMapper mapper;
    @Autowired ReplayClock clock;
    @Autowired JdbcTemplate jdbc;
    long session;

    @BeforeEach void open() { session = svc.openSession("replay", "test", M, 3, 1); }

    Quote quote(String market, String price, BigDecimal value) { return new Quote(market, new BigDecimal(price), clock.instant(), value); }
    BigDecimal cash(int agent) { return mapper.lockCash(session, agent); }
    BigDecimal bd(String s) { return new BigDecimal(s); }

    @Test void buyFillsWithFeeAndSlippageRoundedAgainstInvestor() {
        OrderResult r = svc.place(OrderRequest.buy(session, 0, "d1", "KRW-ETH", bd("100000"), clock.instant()), quote("KRW-ETH", "3000", BIG));
        assertThat(r.filled()).isTrue();
        assertThat(r.fillPrice()).isEqualByComparingTo("3003");                // 3000 * 1.001
        assertThat(r.feeKrw()).isEqualByComparingTo("49.97501250");             // 100000/1.0005*0.0005, rounded up at 8dp
        assertThat(r.grossKrw()).isEqualByComparingTo("99950.02498750");
        assertThat(r.qty()).isEqualByComparingTo("33.28339160");                // gross/3003 rounded down
        assertThat(cash(0)).isEqualByComparingTo("900000");
        assertThat(mapper.ledgerMismatches(session)).isEmpty();
    }

    @Test void buyThenSellAllConservesCashMinusCosts() {
        svc.place(OrderRequest.buy(session, 0, "d1", "KRW-XRP", bd("200000"), clock.instant()), quote("KRW-XRP", "1000", SMALL));
        BigDecimal qty = mapper.positionQty(session, 0, "KRW-XRP");
        clock.advanceTo(T0.plusSeconds(3600));
        OrderResult s = svc.place(OrderRequest.sell(session, 0, "d2", "KRW-XRP", qty, clock.instant()), quote("KRW-XRP", "1000", SMALL));
        assertThat(s.filled()).isTrue();
        assertThat(mapper.positionQty(session, 0, "KRW-XRP")).isEqualByComparingTo("0");
        assertThat(mapper.positionCost(session, 0, "KRW-XRP")).isEqualByComparingTo("0");
        // flat price round trip loses exactly fees + 2x0.5% slippage: about 1.1% of 200,000
        BigDecimal loss = M.subtract(cash(0));
        assertThat(loss).isBetween(bd("2180"), bd("2220"));
        BigDecimal fees = jdbc.queryForObject("select -sum(amount) from ledger_entry where session_id=? and kind='FEE'", BigDecimal.class, session);
        assertThat(fees).isEqualByComparingTo(s.feeKrw().add(bd("99.95002499")));
        assertThat(mapper.ledgerMismatches(session)).isEmpty();
    }

    @Test void duplicateRequestFillsOnce() {
        OrderRequest req = OrderRequest.buy(session, 1, "same", "KRW-BTC", bd("50000"), clock.instant());
        OrderResult a = svc.place(req, quote("KRW-BTC", "100000000", BIG));
        OrderResult b = svc.place(req, quote("KRW-BTC", "120000000", BIG));
        assertThat(b.duplicate()).isTrue();
        assertThat(b.orderId()).isEqualTo(a.orderId());
        assertThat(b.fillPrice()).isEqualByComparingTo(a.fillPrice());
        assertThat(cash(1)).isEqualByComparingTo("950000");
        assertThat(jdbc.queryForObject("select count(*) from trade_fill f join trade_order o on o.id=f.order_id where o.session_id=?", Long.class, session)).isEqualTo(1);
    }

    @Test void concurrentOrdersNeverOverspend() throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(16);
        List<Callable<OrderResult>> jobs = new ArrayList<>();
        for (int i = 0; i < 20; i++) {
            String d = "c" + i;
            jobs.add(() -> svc.place(OrderRequest.buy(session, 2, d, "KRW-SOL", bd("100000"), T0), quote("KRW-SOL", "200000", BIG)));
        }
        for (int i = 0; i < 10; i++) // same key from many threads
            jobs.add(() -> svc.place(OrderRequest.buy(session, 0, "dup", "KRW-SOL", bd("100000"), T0), quote("KRW-SOL", "200000", BIG)));
        int insufficient = 0;
        for (Future<OrderResult> f : pool.invokeAll(jobs)) if ("insufficient cash".equals(f.get().rejectReason())) insufficient++;
        pool.shutdown();
        String fills = "select count(*) from trade_fill f join trade_order o on o.id=f.order_id where o.session_id=? and o.agent_id=?";
        assertThat(jdbc.queryForObject(fills, Long.class, session, 2)).isEqualTo(10);
        assertThat(insufficient).isEqualTo(10);
        assertThat(jdbc.queryForObject(fills, Long.class, session, 0)).isEqualTo(1);
        assertThat(cash(2)).isEqualByComparingTo("0");
        assertThat(cash(0)).isEqualByComparingTo("900000");
        assertThat(mapper.ledgerMismatches(session)).isEmpty();
    }

    @Test void rejectsInvalidOrdersWithoutTouchingBalances() {
        Instant now = clock.instant();
        assertThat(svc.place(OrderRequest.buy(session, 0, "r1", "KRW-ETH", bd("1000001"), now), quote("KRW-ETH", "3000", BIG)).rejectReason()).isEqualTo("insufficient cash");
        assertThat(svc.place(OrderRequest.buy(session, 0, "r2", "KRW-ETH", bd("4999"), now), quote("KRW-ETH", "3000", BIG)).rejectReason()).isEqualTo("below minimum order");
        assertThat(svc.place(OrderRequest.buy(session, 0, "r3", "KRW-ETH", bd("-5"), now), quote("KRW-ETH", "3000", BIG)).rejectReason()).isEqualTo("nonpositive amount");
        assertThat(svc.place(OrderRequest.sell(session, 0, "r4", "KRW-ETH", bd("1"), now), quote("KRW-ETH", "3000", BIG)).rejectReason()).isEqualTo("exceeds held quantity");
        assertThat(svc.place(OrderRequest.buy(session, 0, "r5", "KRW-ETH", bd("10000"), now), quote("KRW-BTC", "3000", BIG)).rejectReason()).isEqualTo("quote market mismatch");

        Quote old = quote("KRW-ETH", "3000", BIG);
        clock.advanceTo(now.plus(Duration.ofMinutes(5)));
        assertThat(svc.place(OrderRequest.buy(session, 0, "r6", "KRW-ETH", bd("10000"), now), old).rejectReason()).isEqualTo("stale quote");
        // decided after the quote was observed -> filling at that price would be look-ahead in reverse
        assertThat(svc.place(OrderRequest.buy(session, 0, "r7", "KRW-ETH", bd("10000"), clock.instant()), old).rejectReason()).startsWith("quote older than decision");
        Quote future = new Quote("KRW-ETH", bd("3000"), clock.instant().plusSeconds(60), BIG);
        assertThat(svc.place(OrderRequest.buy(session, 0, "r8", "KRW-ETH", bd("10000"), clock.instant()), future).rejectReason()).isEqualTo("quote from the future");

        assertThat(cash(0)).isEqualByComparingTo(M);
        assertThat(jdbc.queryForObject("select count(*) from trade_fill f join trade_order o on o.id=f.order_id where o.session_id=?", Long.class, session)).isZero();
        assertThat(mapper.ledgerMismatches(session)).isEmpty();
    }

    @Test void partialSellReducesCostProRata() {
        svc.place(OrderRequest.buy(session, 1, "b", "KRW-ADA", bd("100000"), clock.instant()), quote("KRW-ADA", "500", BIG));
        BigDecimal qty = mapper.positionQty(session, 1, "KRW-ADA");
        BigDecimal half = qty.divide(bd("2"), 8, java.math.RoundingMode.DOWN);
        svc.place(OrderRequest.sell(session, 1, "s", "KRW-ADA", half, clock.instant()), quote("KRW-ADA", "600", BIG));
        BigDecimal remain = mapper.positionQty(session, 1, "KRW-ADA");
        assertThat(remain).isEqualByComparingTo(qty.subtract(half));
        assertThat(mapper.positionCost(session, 1, "KRW-ADA")).isBetween(bd("49999"), bd("50001"));
        assertThat(mapper.ledgerMismatches(session)).isEmpty();
    }
}
