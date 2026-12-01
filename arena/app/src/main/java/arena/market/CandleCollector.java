package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;

/**
 * Hourly bar ingestion from Upbit REST. Only completed bars are stored (the bar still in progress is dropped).
 * Dedup: primary key (market, interval, open_time) + on conflict do nothing, so re-running never duplicates.
 * Each market is fetched completely before anything is written, and written in one transaction: a failure
 * mid-way stores nothing, so the latest stored bar never jumps past a hole. Holes from any other cause are
 * re-fetched by {@link #backfillGaps}.
 */
@Service
public class CandleCollector {
    private static final Logger log = LoggerFactory.getLogger(CandleCollector.class);
    private static final String INSERT = "insert into market_candle (market, interval, open_time, open, high, low, close, volume, value, source) "
            + "values (?, '1h', ?, ?, ?, ?, ?, ?, ?, 'upbit-rest') on conflict do nothing";
    private final UpbitApi upbit;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final MarketProperties props;
    private final Clock clock;

    public CandleCollector(UpbitApi upbit, JdbcTemplate db, TransactionTemplate tx, MarketProperties props, Clock clock) {
        this.upbit = upbit;
        this.db = db;
        this.tx = tx;
        this.props = props;
        this.clock = clock;
    }

    public record Result(int markets, int inserted, List<String> failed) {}

    /** Incremental collection of every listed, non-excluded KRW market. One market failing does not stop the rest. */
    public Result collectAll() {
        int inserted = 0;
        List<String> markets = markets(), failed = new ArrayList<>();
        for (String m : markets) {
            try { inserted += collect(m); }
            catch (RuntimeException e) { failed.add(m); log.warn("collect {} failed: {}", m, e.getMessage()); }
        }
        return new Result(markets.size(), inserted, failed);
    }

    /** Fetches bars after the latest stored one (or the backfill window for a new market). Returns rows inserted. */
    public int collect(String market) {
        Instant now = currentHour();
        Timestamp latest = db.queryForObject("select max(open_time) from market_candle where market = ? and interval = '1h'", Timestamp.class, market);
        Instant after = latest != null ? latest.toInstant() : now.minus(props.backfill()).minus(1, ChronoUnit.HOURS);
        return store(market, fetch(market, after, now));
    }

    /** Re-fetches the recent window for every market that has missing hours in it. */
    public Result backfillGaps() {
        int inserted = 0;
        List<String> markets = markets(), failed = new ArrayList<>();
        for (String m : markets) {
            try { inserted += backfillGaps(m); }
            catch (RuntimeException e) { failed.add(m); log.warn("gap backfill {} failed: {}", m, e.getMessage()); }
        }
        return new Result(markets.size(), inserted, failed);
    }

    /**
     * Hours with no trades have no Upbit bar, so a missing hour may be legitimate; it is simply asked for again.
     * Only markets whose history starts before the window are checked (a new listing is not a gap).
     */
    public int backfillGaps(String market) {
        Instant now = currentHour(), from = now.minus(props.gapWindow());
        Integer missing = db.queryForObject("""
                select count(*) from generate_series(?::timestamptz, ?::timestamptz - interval '1 hour', interval '1 hour') h
                where exists (select 1 from market_candle where market = ? and interval = '1h' and open_time <= ?)
                  and not exists (select 1 from market_candle c where c.market = ? and c.interval = '1h' and c.open_time = h)""",
                Integer.class, Timestamp.from(from), Timestamp.from(now), market, Timestamp.from(from), market);
        if (missing == null || missing == 0) return 0;
        int n = store(market, fetch(market, from.minus(1, ChronoUnit.HOURS), now));
        if (n > 0) log.info("gap backfill {}: {} of {} missing hours restored", market, n, missing);
        return n;
    }

    /** Bars with after < openTime < before, paging backwards from now. */
    List<Candle> fetch(String market, Instant after, Instant before) {
        List<Candle> out = new ArrayList<>();
        Instant to = null;
        while (true) {
            List<Candle> page = upbit.hourCandles(market, to);
            boolean reachedFloor = false;
            for (Candle c : page) {
                if (!c.openTime().isAfter(after)) { reachedFloor = true; break; }
                if (c.openTime().isBefore(before)) out.add(c);
            }
            if (reachedFloor || page.size() < 200) return out;
            to = page.get(page.size() - 1).openTime();
        }
    }

    /** Inserts in one transaction; returns rows actually added (the driver's batch counts are not reliable with rewritten batches). */
    private int store(String market, List<Candle> bars) {
        if (bars.isEmpty()) return 0;
        List<Object[]> rows = bars.stream().map(c -> new Object[]{c.market(), Timestamp.from(c.openTime()),
                c.open(), c.high(), c.low(), c.close(), c.volume(), c.value()}).toList();
        String count = "select count(*) from market_candle where market = ? and interval = '1h'";
        Integer n = tx.execute(s -> {
            int before = db.queryForObject(count, Integer.class, market);
            db.batchUpdate(INSERT, rows, 1000, (ps, r) -> { for (int i = 0; i < r.length; i++) ps.setObject(i + 1, r[i]); });
            return db.queryForObject(count, Integer.class, market) - before;
        });
        return n == null ? 0 : n;
    }

    private List<String> markets() { return upbit.krwMarkets().stream().filter(m -> !props.isExcluded(m)).toList(); }

    private Instant currentHour() { return clock.instant().truncatedTo(ChronoUnit.HOURS); }
}
