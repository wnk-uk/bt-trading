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

/** 1-minute collector against a fake exchange and the real PostgreSQL test DB, 3-day backfill window. Test markets are KRW-M*. */
@SpringBootTest(properties = {"arena.market.minute-backfill=P3D", "arena.collector.minute-workers=1", "arena.collector.minute-chunk=P1D"})
class MinuteCollectorTest {
    static final Instant T = Instant.parse("2026-12-01T10:30:20Z"); // minute 10:30 in progress; outside the quiet minutes

    static class FakeUpbit implements UpbitApi {
        final Map<String, List<Instant>> bars = new ConcurrentHashMap<>();
        final List<String> listed = new ArrayList<>();
        final AtomicInteger calls = new AtomicInteger();
        volatile int failOnCall = -1;
        ReplayClock clock;

        @Override public List<String> krwMarkets() { return listed; }
        @Override public List<Candle> hourCandles(String market, Instant to) { return List.of(); }

        @Override public List<Candle> dayCandles(String market, Instant to) { return List.of(); }

        @Override public List<Candle> minuteCandles(String market, Instant to) {
            if (calls.incrementAndGet() == failOnCall) throw new IllegalStateException("Upbit 500 (injected)");
            Instant limit = to != null ? to : clock.instant();
            return bars.getOrDefault(market, List.of()).stream()
                    .filter(t -> t.isBefore(limit) && !t.isAfter(clock.instant()))
                    .sorted((a, b) -> b.compareTo(a)).limit(200)
                    .map(t -> candle(market, t)).toList();
        }

        void minutes(String market, Instant fromInclusive, Instant toInclusive, int every) {
            List<Instant> l = bars.computeIfAbsent(market, k -> new ArrayList<>());
            for (Instant t = fromInclusive; !t.isAfter(toInclusive); t = t.plus(every, ChronoUnit.MINUTES)) l.add(t);
        }
    }

    static Candle candle(String market, Instant t) {
        BigDecimal p = new BigDecimal(500 + t.getEpochSecond() / 60 % 50);
        return new Candle(market, t, p, p.add(BigDecimal.ONE), p.subtract(BigDecimal.ONE), p, new BigDecimal("0.25"), new BigDecimal("1234.5"));
    }

    @TestConfiguration
    static class Cfg {
        @Bean @Primary ReplayClock replayClock() { return new ReplayClock(T); }
        @Bean @Primary FakeUpbit fakeUpbit(ReplayClock c) { FakeUpbit f = new FakeUpbit(); f.clock = c; return f; }
    }

    @Autowired MinuteCollector collector;
    @Autowired FakeUpbit upbit;
    @Autowired ReplayClock clock;
    @Autowired JdbcTemplate db;
    @Autowired MarketProperties props;

    @BeforeEach void reset() {
        db.update("delete from candle_1m where market like 'KRW-M%' or market = 'KRW-USDT'");
        upbit.bars.clear();
        upbit.listed.clear();
        upbit.failOnCall = -1;
        upbit.calls.set(0);
    }

    int count(String m) { return db.queryForObject("select count(*) from candle_1m where market = ?", Integer.class, m); }
    Instant latest(String m) { return db.queryForObject("select max(open_time) from candle_1m where market = ?", Timestamp.class, m).toInstant(); }
    /** Relative to the current minute; the clock is shared by the tests in this context and only moves forward. */
    Instant minute(long m) { return clock.instant().truncatedTo(ChronoUnit.MINUTES).plus(m, ChronoUnit.MINUTES); }
    static final int DAY = 1440;

    @Test void newMarketBackfillsWindowOldestFirstAndSkipsOpenMinute() {
        upbit.minutes("KRW-MA", minute(-3 * DAY - 30), minute(0), 1); // 30 minutes older than the window + the open minute
        int n = collector.collect("KRW-MA");
        assertThat(n).isEqualTo(3 * DAY);       // after = now - 3d - 1m, so minutes now-3d .. now-1
        assertThat(count("KRW-MA")).isEqualTo(3 * DAY);
        assertThat(latest("KRW-MA")).isEqualTo(minute(-1));
        assertThat(db.queryForObject("select min(open_time) from candle_1m where market = 'KRW-MA'", Timestamp.class).toInstant()).isEqualTo(minute(-3 * DAY));
    }

    @Test void rerunIsIdempotentAndNextRunIsOneRequest() {
        upbit.minutes("KRW-MB", minute(-120), minute(0), 1);
        collector.collect("KRW-MB");
        assertThat(collector.collect("KRW-MB")).isZero();
        int stored = count("KRW-MB");

        upbit.minutes("KRW-MB", minute(1), minute(5), 1);
        clock.advanceTo(clock.instant().plus(5, ChronoUnit.MINUTES));
        int before = upbit.calls.get();
        assertThat(collector.collect("KRW-MB")).isEqualTo(5); // 4 closed + the minute that was open last time
        assertThat(upbit.calls.get() - before).isEqualTo(1);
        assertThat(count("KRW-MB")).isEqualTo(stored + 5);
    }

    @Test void failureMidBackfillKeepsFinishedDaysAndResumesWithoutHole() {
        upbit.minutes("KRW-MC", minute(-3 * DAY), minute(0), 1);
        upbit.failOnCall = 12; // a day is 8 pages: day 1 stored, day 2 fails
        assertThatThrownBy(() -> collector.collect("KRW-MC")).hasMessageContaining("injected");
        int kept = count("KRW-MC");
        assertThat(kept).isEqualTo(DAY);
        assertThat(latest("KRW-MC")).isEqualTo(minute(-2 * DAY - 1)); // stored part is a contiguous prefix

        upbit.failOnCall = -1;
        assertThat(collector.collect("KRW-MC")).isEqualTo(3 * DAY - kept);
        assertThat(count("KRW-MC")).isEqualTo(3 * DAY);
        assertThat(db.queryForObject("""
                select count(*) from generate_series(?::timestamptz, ?::timestamptz, interval '1 minute') m
                where not exists (select 1 from candle_1m where market = 'KRW-MC' and open_time = m)""",
                Integer.class, Timestamp.from(minute(-3 * DAY)), Timestamp.from(minute(-1)))).isZero();
    }

    @Test void sparseMarketNeedsAboutOneRequestPerDay() {
        upbit.minutes("KRW-MD", minute(-3 * DAY + 7), minute(-1), 97); // a trade every ~1.6 hours
        int expected = upbit.bars.get("KRW-MD").size();
        assertThat(collector.collect("KRW-MD")).isEqualTo(expected);
        assertThat(upbit.calls.get()).isLessThanOrEqualTo(4); // 3 day-chunks + the remainder
    }

    @Test void longChunkCoversManyQuietDaysPerRequest() {
        MinuteCollector month = new MinuteCollector(upbit, db, new org.springframework.transaction.support.TransactionTemplate(
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(db.getDataSource())), props, clock, 1, java.time.Duration.ofDays(30));
        upbit.minutes("KRW-ML", minute(-3 * DAY + 7), minute(-1), 97); // ~44 bars in the 3-day window
        upbit.minutes("KRW-MM", minute(-3 * DAY), minute(0), 1);         // busy market in the same window
        assertThat(month.collect("KRW-ML")).isEqualTo(upbit.bars.get("KRW-ML").size());
        assertThat(upbit.calls.get()).isEqualTo(1); // one page instead of one per day
        assertThat(month.collect("KRW-MM")).isEqualTo(3 * DAY);
        assertThat(latest("KRW-MM")).isEqualTo(minute(-1));
    }

    @Test void collectAllSkipsStablecoinsReportsProgressAndIsolatesFailures() {
        upbit.listed.addAll(List.of("KRW-ME", "KRW-USDT", "KRW-MF"));
        upbit.minutes("KRW-ME", minute(-30), minute(0), 1);
        upbit.minutes("KRW-USDT", minute(-30), minute(0), 1);
        upbit.minutes("KRW-MF", minute(-30), minute(0), 1);
        upbit.failOnCall = 1;
        List<String> seen = new ArrayList<>();
        CandleCollector.Result r = collector.collectAll((done, total, market, inserted) -> seen.add(done + "/" + total + " " + market));
        assertThat(seen).containsExactly("0/2 KRW-ME", "1/2 KRW-MF");
        assertThat(r.failed()).containsExactly("KRW-ME");
        assertThat(r.inserted()).isEqualTo(30);
        assertThat(count("KRW-USDT")).isZero();
    }

    @Test void parallelWorkersStoreEveryMarketCompletely() {
        MinuteCollector two = new MinuteCollector(upbit, db, new org.springframework.transaction.support.TransactionTemplate(
                new org.springframework.jdbc.datasource.DataSourceTransactionManager(db.getDataSource())), props, clock, 2, java.time.Duration.ofDays(1));
        List<String> ms = List.of("KRW-MG", "KRW-MH", "KRW-MI", "KRW-MJ", "KRW-MK");
        upbit.listed.addAll(ms);
        for (String m : ms) upbit.minutes(m, minute(-DAY - 100), minute(0), 1);
        CandleCollector.Result r = two.collectAll((done, total, market, inserted) -> {});
        assertThat(r.failed()).isEmpty();
        assertThat(r.inserted()).isEqualTo(5 * (DAY + 100));
        for (String m : ms) assertThat(count(m)).as(m).isEqualTo(DAY + 100);
    }
}
