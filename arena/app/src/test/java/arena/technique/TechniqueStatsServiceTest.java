package arena.technique;

import arena.common.ReplayClock;
import arena.market.Candle;
import arena.market.UpbitApi;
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
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;

/** Daily refresh against the PostgreSQL test DB: synthetic KRW-BTC hourly bars + a fake exchange for BTC daily bars. */
@SpringBootTest
class TechniqueStatsServiceTest {
    static final Instant T = Instant.parse("2026-12-01T10:30:00Z");

    static class FakeUpbit implements UpbitApi {
        final AtomicInteger dayCalls = new AtomicInteger();
        @Override public List<String> krwMarkets() { return List.of(); }
        @Override public List<Candle> hourCandles(String market, Instant to) { return List.of(); }
        @Override public List<Candle> minuteCandles(String market, Instant to) { return List.of(); }
        /** One bar per UTC day up to and including today (in progress); close rises by 1 a day. */
        @Override public List<Candle> dayCandles(String market, Instant to) {
            dayCalls.incrementAndGet();
            List<Candle> out = new ArrayList<>();
            Instant today = T.truncatedTo(ChronoUnit.DAYS);
            for (Instant d = today; out.size() < 200; d = d.minus(1, ChronoUnit.DAYS))
                if (d.isBefore(to)) out.add(bar(market, d, 1000 + d.getEpochSecond() / 86_400 % 1000));
            return out;
        }
    }

    static Candle bar(String market, Instant t, double close) {
        BigDecimal c = BigDecimal.valueOf(close);
        return new Candle(market, t, c, c, c, c, BigDecimal.ONE, new BigDecimal("1000000000"));
    }

    @TestConfiguration
    static class Cfg {
        @Bean @Primary ReplayClock replayClock() { return new ReplayClock(T); }
        @Bean @Primary FakeUpbit fakeUpbit() { return new FakeUpbit(); }
    }

    @Autowired TechniqueStatsService service;
    @Autowired FakeUpbit upbit;
    @Autowired JdbcTemplate db;

    @BeforeEach void reset() {
        db.update("delete from market_candle where market = 'KRW-BTC'");
        db.update("delete from technique_stat");
        // 600 hourly bars ending 09:00 (the last completed hour at T): a wave that crosses its averages often
        for (int k = 600; k >= 1; k--) {
            Instant t = T.truncatedTo(ChronoUnit.HOURS).minus(k, ChronoUnit.HOURS);
            double p = 100 + 10 * Math.sin(k / 9.0) + k % 7;
            db.update("""
                    insert into market_candle (market, interval, open_time, open, high, low, close, volume, value, source)
                    values ('KRW-BTC', '1h', ?, ?, ?, ?, ?, 1, 2000000000, 'test')""",
                    Timestamp.from(t), p, p * 1.02, p * 0.98, p * 1.001);
        }
    }

    @Test void refreshStoresEveryTechniqueOncePerDataDay() {
        TechniqueStatsService.Result r = service.refreshIfStale();
        assertThat(r.computed()).isTrue();
        assertThat(r.asOf()).isEqualTo(Instant.parse("2026-12-01T09:00:00Z"));
        assertThat(r.trades()).isPositive();
        assertThat(db.queryForObject("select count(*) from technique_stat", Integer.class)).isEqualTo(Tech.CATALOG.size());
        // weekly cells add up to the whole-period numbers
        assertThat(db.queryForObject("""
                select count(*) from technique_stat s where n <> coalesce((select sum((w->>1)::int) from jsonb_array_elements(s.weekly) w), 0)""",
                Integer.class)).isZero();
        assertThat(db.queryForObject("select count(*) from technique_stat where n > 0 and win is null", Integer.class)).isZero();
        // only completed UTC days are stored, and enough of them for the 280-day average over a year of hours
        assertThat(db.queryForObject("select max(open_time) from market_candle where market = 'KRW-BTC' and interval = '1d'", Timestamp.class).toInstant())
                .isEqualTo(Instant.parse("2026-11-30T00:00:00Z"));
        assertThat(db.queryForObject("select count(*) from market_candle where market = 'KRW-BTC' and interval = '1d'", Integer.class))
                .isEqualTo(TechniqueStatsService.DAILY_HISTORY);

        int calls = upbit.dayCalls.get();
        assertThat(service.refreshIfStale().computed()).isFalse(); // same data day: nothing to do
        assertThat(upbit.dayCalls.get()).isEqualTo(calls);
    }

    @Test void btcConditionUsesOnlyEarlierClosedDays() {
        long d0 = Instant.parse("2026-01-01T00:00:00Z").getEpochSecond();
        long[] days = new long[300];
        double[] close = new double[300];
        for (int i = 0; i < 300; i++) { days[i] = d0 + i * 86_400L; close[i] = i < 290 ? 100 : 50; } // falls on day 290
        boolean[][] bull = TechniqueStatsService.bullByDay(close);
        assertThat(TechniqueStatsService.bullBefore(days, bull, days[100] + 3600)).isNull();          // no 280-day average yet
        assertThat(TechniqueStatsService.bullBefore(days, bull, days[290] + 23 * 3600)).isTrue();     // day 290 not closed yet: uses 289
        assertThat(TechniqueStatsService.bullBefore(days, bull, days[291])).isFalse();                // first hour of 291: day 290 closed
        assertThat(TechniqueStatsService.bullBefore(days, bull, days[0])).isNull();
    }
}
