package arena.market;

import arena.common.ReplayClock;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** Collector against a fake exchange and the real PostgreSQL test DB. Test markets are named KRW-T*. */
@SpringBootTest
class CandleCollectorTest {
    static final Instant T = Instant.parse("2026-12-01T10:30:00Z"); // bar 10:00 is still in progress

    /** Fake Upbit: same paging contract as the real API (newest first, max 200, strictly before `to`, includes the open bar). */
    static class FakeUpbit implements UpbitApi {
        final Map<String, List<Instant>> bars = new ConcurrentHashMap<>();
        final List<String> listed = new ArrayList<>();
        final AtomicInteger calls = new AtomicInteger();
        volatile int failOnCall = -1;
        ReplayClock clock;

        @Override public List<String> krwMarkets() { return listed; }

        @Override public List<Candle> hourCandles(String market, Instant to) {
            if (calls.incrementAndGet() == failOnCall) throw new IllegalStateException("Upbit 500 (injected)");
            Instant limit = to != null ? to : clock.instant();
            return bars.getOrDefault(market, List.of()).stream()
                    .filter(t -> t.isBefore(limit) && !t.isAfter(clock.instant()))
                    .sorted((a, b) -> b.compareTo(a)).limit(200)
                    .map(t -> candle(market, t)).toList();
        }

        @Override public List<Candle> dayCandles(String market, Instant to) { return List.of(); }

        @Override public List<Candle> minuteCandles(String market, Instant to) { return List.of(); }

        void hours(String market, Instant fromInclusive, Instant toInclusive) {
            List<Instant> l = bars.computeIfAbsent(market, k -> new ArrayList<>());
            for (Instant t = fromInclusive; !t.isAfter(toInclusive); t = t.plus(1, ChronoUnit.HOURS)) l.add(t);
        }
    }

    static Candle candle(String market, Instant t) {
        BigDecimal p = new BigDecimal(1000 + t.getEpochSecond() / 3600 % 100);
        return new Candle(market, t, p, p.add(BigDecimal.TEN), p.subtract(BigDecimal.TEN), p, new BigDecimal("1.5"), new BigDecimal("123456.7"));
    }

    @TestConfiguration
    static class Cfg {
        @Bean @Primary ReplayClock replayClock() { return new ReplayClock(T); }
        @Bean @Primary FakeUpbit fakeUpbit(ReplayClock c) { FakeUpbit f = new FakeUpbit(); f.clock = c; return f; }
    }

    @Autowired CandleCollector collector;
    @Autowired FakeUpbit upbit;
    @Autowired ReplayClock clock;
    @Autowired JdbcTemplate db;

    @BeforeEach void reset() {
        db.update("delete from market_candle where market like 'KRW-T%' or market = 'KRW-USDT'");
        upbit.bars.clear();
        upbit.listed.clear();
        upbit.failOnCall = -1;
        upbit.calls.set(0);
    }

    int count(String m) { return db.queryForObject("select count(*) from market_candle where market = ?", Integer.class, m); }
    /** Relative to the current bar; the clock is shared by the tests in this context and only moves forward. */
    Instant hour(int h) { return clock.instant().truncatedTo(ChronoUnit.HOURS).plus(h, ChronoUnit.HOURS); }

    @Test void newMarketStoresOnlyCompletedBarsAcrossPages() {
        upbit.hours("KRW-TA", hour(-499), hour(0)); // 499 completed + 1 in progress -> 3 pages
        assertThat(collector.collect("KRW-TA")).isEqualTo(499);
        assertThat(count("KRW-TA")).isEqualTo(499);
        Timestamp max = db.queryForObject("select max(open_time) from market_candle where market = 'KRW-TA'", Timestamp.class);
        assertThat(max.toInstant()).isEqualTo(hour(-1));
        assertThat(db.queryForObject("select count(*) from market_candle where market = 'KRW-TA' and source <> 'upbit-rest'", Integer.class)).isZero();
    }

    @Test void rerunIsIdempotentAndNextRunFetchesOnlyNewBars() {
        upbit.hours("KRW-TB", hour(-50), hour(0));
        assertThat(collector.collect("KRW-TB")).isEqualTo(50);
        assertThat(collector.collect("KRW-TB")).isZero();
        assertThat(count("KRW-TB")).isEqualTo(50);

        upbit.hours("KRW-TB", hour(1), hour(2));
        clock.advanceTo(clock.instant().plus(2, ChronoUnit.HOURS));
        int before = upbit.calls.get();
        assertThat(collector.collect("KRW-TB")).isEqualTo(2); // the two bars closed meanwhile; the new current bar is still open
        assertThat(upbit.calls.get() - before).isEqualTo(1);  // stopped at the stored floor, no deep paging
        assertThat(count("KRW-TB")).isEqualTo(52);
    }

    @Test void failureMidFetchStoresNothingThenRecovers() {
        upbit.hours("KRW-TC", hour(-450), hour(0));
        upbit.failOnCall = 2;
        assertThatThrownBy(() -> collector.collect("KRW-TC")).hasMessageContaining("injected");
        assertThat(count("KRW-TC")).isZero(); // no newest-page-only write that would hide the older hours
        upbit.failOnCall = -1;
        assertThat(collector.collect("KRW-TC")).isEqualTo(450);
    }

    @Test void gapBackfillRestoresMissingHoursOnly() {
        upbit.hours("KRW-TD", hour(-300), hour(0));
        collector.collect("KRW-TD");
        db.update("delete from market_candle where market = 'KRW-TD' and open_time in (?, ?, ?)",
                Timestamp.from(hour(-5)), Timestamp.from(hour(-40)), Timestamp.from(hour(-100)));
        assertThat(collector.backfillGaps("KRW-TD")).isEqualTo(3);
        assertThat(count("KRW-TD")).isEqualTo(300);
        assertThat(collector.backfillGaps("KRW-TD")).isZero();
        assertThat(db.queryForObject("select count(*) - count(distinct open_time) from market_candle where market = 'KRW-TD'", Integer.class)).isZero();
    }

    @Test void newListingInsideGapWindowIsNotTreatedAsGap() {
        upbit.hours("KRW-TE", hour(-20), hour(0));
        collector.collect("KRW-TE");
        int before = upbit.calls.get();
        assertThat(collector.backfillGaps("KRW-TE")).isZero();
        assertThat(upbit.calls.get()).isEqualTo(before);
    }

    @Test void collectAllSkipsStablecoinsAndIsolatesFailures() {
        upbit.listed.addAll(List.of("KRW-TF", "KRW-USDT", "KRW-TG"));
        upbit.hours("KRW-TF", hour(-10), hour(0));
        upbit.hours("KRW-USDT", hour(-10), hour(0));
        upbit.hours("KRW-TG", hour(-10), hour(0));
        upbit.failOnCall = 1; // first market fails, the next one still runs
        CandleCollector.Result r = collector.collectAll();
        assertThat(r.markets()).isEqualTo(2);
        assertThat(r.failed()).containsExactly("KRW-TF");
        assertThat(r.inserted()).isEqualTo(10);
        assertThat(count("KRW-USDT")).isZero();
        assertThat(count("KRW-TG")).isEqualTo(10);
    }
}
