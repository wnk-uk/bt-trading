package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;

/**
 * 1-minute bar ingestion from Upbit REST into candle_1m. Only completed minutes are stored.
 * History is fetched oldest-first in one-day chunks, each chunk written in its own transaction: the latest stored
 * minute only advances after everything before it is stored, so an interrupted backfill resumes where it stopped
 * without leaving a hole. Minutes without trades have no Upbit bar, so missing minutes are normal (no gap check).
 */
@Service
public class MinuteCollector {
    private static final Logger log = LoggerFactory.getLogger(MinuteCollector.class);
    static final Duration CHUNK = Duration.ofDays(1);
    /** Backfill pauses in minutes 0..QUIET-1 of each hour, when the hourly collectors (this app and bt) run. */
    static final int QUIET = 5;
    private static final String INSERT = "insert into candle_1m (market, open_time, open, high, low, close, volume, value) "
            + "values (?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing";
    private final UpbitApi upbit;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final MarketProperties props;
    private final Clock clock;

    public MinuteCollector(UpbitApi upbit, JdbcTemplate db, TransactionTemplate tx, MarketProperties props, Clock clock) {
        this.upbit = upbit;
        this.db = db;
        this.tx = tx;
        this.props = props;
        this.clock = clock;
    }

    public interface Progress { void at(int done, int total, String market, long inserted); }

    /** Every listed, non-excluded KRW market; one market failing does not stop the rest. */
    public CandleCollector.Result collectAll(Progress progress) {
        List<String> markets = upbit.krwMarkets().stream().filter(m -> !props.isExcluded(m)).toList();
        List<String> failed = new ArrayList<>();
        long inserted = 0;
        for (int i = 0; i < markets.size(); i++) {
            String m = markets.get(i);
            progress.at(i, markets.size(), m, inserted);
            try { inserted += collect(m); }
            catch (RuntimeException e) { failed.add(m); log.warn("1m collect {} failed: {}", m, e.getMessage()); }
        }
        return new CandleCollector.Result(markets.size(), (int) inserted, failed);
    }

    /** Fetches minutes after the latest stored one (or the backfill window for a new market). Returns rows inserted. */
    public int collect(String market) {
        Instant now = currentMinute();
        Timestamp latest = db.queryForObject("select max(open_time) from candle_1m where market = ?", Timestamp.class, market);
        Instant after = latest != null ? latest.toInstant() : now.minus(props.minuteBackfill()).minus(1, ChronoUnit.MINUTES);
        int total = 0;
        while (after.plus(1, ChronoUnit.MINUTES).isBefore(now)) { // some completed minute after `after` may exist
            Instant end = after.plus(CHUNK).plus(1, ChronoUnit.MINUTES);
            if (end.isAfter(now)) end = now;
            boolean backfill = Duration.between(after, now).toHours() >= 1;
            total += store(market, after, end, fetch(market, after, end, backfill));
            after = end.minus(1, ChronoUnit.MINUTES);
        }
        return total;
    }

    /** Bars with after < openTime < before, paging backwards from before (Upbit `to` is exclusive). */
    List<Candle> fetch(String market, Instant after, Instant before, boolean backfill) {
        List<Candle> out = new ArrayList<>();
        Instant to = before;
        while (true) {
            if (backfill) waitOutQuietMinutes();
            List<Candle> page = upbit.minuteCandles(market, to);
            boolean reachedFloor = false;
            for (Candle c : page) {
                if (!c.openTime().isAfter(after)) { reachedFloor = true; break; }
                if (c.openTime().isBefore(before)) out.add(c);
            }
            if (reachedFloor || page.size() < 200) return out;
            to = page.get(page.size() - 1).openTime();
        }
    }

    private void waitOutQuietMinutes() {
        int minute = clock.instant().atZone(ZoneOffset.UTC).getMinute();
        if (minute >= QUIET) return;
        Instant resume = clock.instant().truncatedTo(ChronoUnit.HOURS).plus(QUIET, ChronoUnit.MINUTES);
        long ms = Duration.between(clock.instant(), resume).toMillis();
        try { Thread.sleep(Math.max(ms, 0)); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException("interrupted", e); }
    }

    /** Inserts one chunk in one transaction; returns rows actually added (counted inside the chunk's time range). */
    private int store(String market, Instant after, Instant before, List<Candle> bars) {
        if (bars.isEmpty()) return 0;
        List<Object[]> rows = bars.stream().map(c -> new Object[]{c.market(), Timestamp.from(c.openTime()),
                c.open(), c.high(), c.low(), c.close(), c.volume(), c.value()}).toList();
        String count = "select count(*) from candle_1m where market = ? and open_time > ? and open_time < ?";
        Object[] args = {market, Timestamp.from(after), Timestamp.from(before)};
        Integer n = tx.execute(s -> {
            int was = db.queryForObject(count, Integer.class, args);
            db.batchUpdate(INSERT, rows, 1000, (ps, r) -> { for (int i = 0; i < r.length; i++) ps.setObject(i + 1, r[i]); });
            return db.queryForObject(count, Integer.class, args) - was;
        });
        return n == null ? 0 : n;
    }

    private Instant currentMinute() { return clock.instant().truncatedTo(ChronoUnit.MINUTES); }
}
