package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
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
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * 1-minute bar ingestion from Upbit REST into candle_1m. Only completed minutes are stored.
 * History is fetched oldest-first in chunks (default 30 days), each chunk written in its own transaction: the latest stored
 * minute only advances after everything before it is stored, so an interrupted backfill resumes where it stopped
 * without leaving a hole. Minutes without trades have no Upbit bar, so missing minutes are normal (no gap check).
 */
@Service
public class MinuteCollector {
    private static final Logger log = LoggerFactory.getLogger(MinuteCollector.class);
    /** Backfill pauses in minutes 0..QUIET-1 of each hour, when the hourly collectors (this app and bt) run. */
    static final int QUIET = 5;
    private static final String INSERT = "insert into candle_1m (market, open_time, open, high, low, close, volume, value) "
            + "values (?, ?, ?, ?, ?, ?, ?, ?) on conflict do nothing";
    private final UpbitApi upbit;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final MarketProperties props;
    private final Clock clock;
    private final int workers;
    private final Duration chunk;

    /**
     * @param workers markets fetched at the same time, so the shared request pace (under Upbit's 10 req/s) stays busy
     *                while another market is being written to the DB
     * @param chunk   history window fetched and stored per transaction. Every chunk costs at least one request, so a
     *                long chunk lets one 200-bar page cover many days of a thinly traded market (1 day measured ~85 bars/request)
     */
    public MinuteCollector(UpbitApi upbit, JdbcTemplate db, TransactionTemplate tx, MarketProperties props, Clock clock,
                           @Value("${arena.collector.minute-workers:2}") int workers,
                           @Value("${arena.collector.minute-chunk:P30D}") Duration chunk) {
        this.workers = workers;
        this.chunk = chunk;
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
        List<String> failed = Collections.synchronizedList(new ArrayList<>());
        AtomicInteger done = new AtomicInteger();
        AtomicLong inserted = new AtomicLong();
        ExecutorService pool = Executors.newFixedThreadPool(workers);
        for (String m : markets) pool.submit(() -> {
            progress.at(done.get(), markets.size(), m, inserted.get());
            try { inserted.addAndGet(collect(m)); }
            catch (RuntimeException e) { failed.add(m); log.warn("1m collect {} failed: {}", m, e.getMessage()); }
            done.incrementAndGet();
        });
        pool.shutdown();
        try { while (!pool.awaitTermination(1, TimeUnit.MINUTES)) progress.at(done.get(), markets.size(), null, inserted.get()); }
        catch (InterruptedException e) { pool.shutdownNow(); Thread.currentThread().interrupt(); throw new IllegalStateException("interrupted", e); }
        List<String> failedInOrder = markets.stream().filter(failed::contains).toList();
        return new CandleCollector.Result(markets.size(), (int) inserted.get(), failedInOrder);
    }

    /** Fetches minutes after the latest stored one (or the backfill window for a new market). Returns rows inserted. */
    public int collect(String market) {
        Instant now = currentMinute();
        Timestamp latest = db.queryForObject("select max(open_time) from candle_1m where market = ?", Timestamp.class, market);
        Instant after = latest != null ? latest.toInstant() : now.minus(props.minuteBackfill()).minus(1, ChronoUnit.MINUTES);
        int total = 0;
        while (after.plus(1, ChronoUnit.MINUTES).isBefore(now)) { // some completed minute after `after` may exist
            Instant end = after.plus(chunk).plus(1, ChronoUnit.MINUTES);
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
