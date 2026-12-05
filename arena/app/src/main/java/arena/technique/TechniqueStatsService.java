package arena.technique;

import arena.market.Candle;
import arena.market.MarketProperties;
import arena.market.UpbitApi;
import arena.signal.Indicators;
import arena.signal.SignalContext;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Computes {@link TechniqueStats} over every stored market's hourly bars and replaces table technique_stat (port of bt
 * refreshTechniqueStats). Runs once per UTC day of the latest BTC hourly bar, like bt. The BTC 280-day condition uses
 * KRW-BTC daily bars (interval '1d', completed UTC days only), fetched from Upbit as needed.
 * Unlike bt, stablecoins (arena.market.excluded) are left out, matching what arena collects.
 */
@Service
public class TechniqueStatsService {
    private static final Logger log = LoggerFactory.getLogger(TechniqueStatsService.class);
    public static final String BTC = "KRW-BTC";
    static final int REGIME_DAYS = 280;
    /** Daily history to keep: the 280-day average must exist for the first stored hour (1 year back). */
    static final int DAILY_HISTORY = 365 + REGIME_DAYS + 30;
    private static final String INSERT_DAY = "insert into market_candle (market, interval, open_time, open, high, low, close, volume, value, source) "
            + "values (?, '1d', ?, ?, ?, ?, ?, ?, ?, 'upbit-rest') on conflict do nothing";

    private final UpbitApi upbit;
    private final JdbcTemplate db;
    private final TransactionTemplate tx;
    private final MarketProperties props;
    private final Clock clock;
    private final JsonMapper json = JsonMapper.builder().build();

    public TechniqueStatsService(UpbitApi upbit, JdbcTemplate db, TransactionTemplate tx, MarketProperties props, Clock clock) {
        this.upbit = upbit;
        this.db = db;
        this.tx = tx;
        this.props = props;
        this.clock = clock;
    }

    public record Result(boolean computed, Instant asOf, int markets, long trades, long millis) {}

    /** Recomputes when the stored stats are from an earlier UTC day of BTC data (or missing); otherwise does nothing. */
    public Result refreshIfStale() {
        Timestamp latest = db.queryForObject("select max(open_time) from market_candle where market = ? and interval = '1h'", Timestamp.class, BTC);
        if (latest == null) return new Result(false, null, 0, 0, 0);
        Instant asOf = latest.toInstant();
        Integer fresh = db.queryForObject("select count(*) from technique_stat where date_trunc('day', as_of, 'UTC') = date_trunc('day', ?::timestamptz, 'UTC')",
                Integer.class, latest);
        if (fresh != null && fresh == Tech.CATALOG.size()) return new Result(false, asOf, 0, 0, 0);
        return refresh(asOf);
    }

    Result refresh(Instant asOf) {
        long t0 = System.currentTimeMillis();
        updateBtcDaily();
        List<long[]> dayOpen = new ArrayList<>();
        List<Double> dayClose = new ArrayList<>();
        db.query("select open_time, close from market_candle where market = ? and interval = '1d' order by open_time", rs -> {
            dayOpen.add(new long[]{rs.getTimestamp(1).toInstant().getEpochSecond()});
            dayClose.add(rs.getDouble(2));
        }, BTC);
        long[] days = dayOpen.stream().mapToLong(a -> a[0]).toArray();
        boolean[][] bullDaily = bullByDay(dayClose.stream().mapToDouble(Double::doubleValue).toArray());

        TechniqueStats stats = new TechniqueStats(asOf);
        List<String> markets = db.queryForList("select distinct market from market_candle where interval = '1h'", String.class)
                .stream().filter(m -> !props.isExcluded(m)).sorted().toList(); // code-point order, like bt
        int used = 0;
        for (String m : markets) {
            List<SignalContext.Bar> bars = db.query("""
                    select open_time, open, high, low, close, value from market_candle
                    where market = ? and interval = '1h' and open_time <= ? order by open_time""",
                    (rs, i) -> new SignalContext.Bar(rs.getTimestamp(1).toInstant().getEpochSecond(), rs.getDouble(2), rs.getDouble(3),
                            rs.getDouble(4), rs.getDouble(5), rs.getDouble(6)), m, Timestamp.from(asOf));
            if (bars.size() < 30) continue;
            Boolean[] bull = new Boolean[bars.size()];
            for (int i = 0; i < bull.length; i++) bull[i] = bullBefore(days, bullDaily, bars.get(i).time());
            stats.add(new SignalContext(m, bars), bull);
            used++;
        }
        List<TechniqueStats.Stat> result = stats.result();
        store(result, asOf);
        long trades = result.stream().mapToLong(r -> r.all().n()).sum();
        Result r = new Result(true, asOf, used, trades, System.currentTimeMillis() - t0);
        log.info("technique stats: {} techniques, {} markets, {} closed trades, as of {} ({} s)", result.size(), used, trades, asOf, r.millis() / 1000);
        return r;
    }

    /** Replaces table technique_stat with `result` (one transaction). */
    public void store(List<TechniqueStats.Stat> result, Instant asOf) {
        Instant now = clock.instant();
        tx.executeWithoutResult(s -> {
            db.update("delete from technique_stat");
            db.batchUpdate("""
                    insert into technique_stat (key, signal, exit_rule, bull_only, n, win, mean, trim, test_n, test_win, test_mean,
                        recent_n, recent_win, recent_mean, weekly, as_of, computed_at)
                    values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?)""", result, 500, (ps, r) -> {
                String[] parts = r.tech().key().split("\\|");
                List<Object> weekly = new ArrayList<>();
                for (TechniqueStats.Week w : r.weekly()) weekly.add(List.of(w.week(), w.n(), w.wins(), w.sum()));
                Object[] v = {r.tech().key(), r.tech().signal(), parts[1], r.tech().bullOnly(),
                        r.all().n(), r.all().win(), r.all().mean(), r.all().trim(),
                        r.test().n(), r.test().win(), r.test().mean(),
                        r.recent().n(), r.recent().win(), r.recent().mean(),
                        json.writeValueAsString(weekly), Timestamp.from(asOf), Timestamp.from(now)};
                for (int i = 0; i < v.length; i++) ps.setObject(i + 1, v[i]);
            });
        });
    }

    /** The stored stats in catalog order (index = technique number); empty unless every catalog technique is stored. */
    public List<TechniqueStats.Stat> load() {
        Map<String, TechniqueStats.Stat> byKey = new HashMap<>();
        Map<String, Tech> catalog = new HashMap<>();
        for (Tech t : Tech.CATALOG) catalog.put(t.key(), t);
        db.query("""
                select key, n, win, mean, trim, test_n, test_win, test_mean, recent_n, recent_win, recent_mean, weekly::text from technique_stat""", rs -> {
            Tech t = catalog.get(rs.getString(1));
            if (t == null) return;
            List<TechniqueStats.Week> weekly = new ArrayList<>();
            for (List<?> w : (List<List<?>>) json.readValue(rs.getString(12), List.class))
                weekly.add(new TechniqueStats.Week(((Number) w.get(0)).longValue(), ((Number) w.get(1)).intValue(), ((Number) w.get(2)).intValue(), ((Number) w.get(3)).doubleValue()));
            byKey.put(t.key(), new TechniqueStats.Stat(t,
                    new TechniqueStats.Agg(rs.getInt(2), dbl(rs, 3), dbl(rs, 4), dbl(rs, 5)),
                    new TechniqueStats.Agg(rs.getInt(6), dbl(rs, 7), dbl(rs, 8), null),
                    new TechniqueStats.Agg(rs.getInt(9), dbl(rs, 10), dbl(rs, 11), null), weekly));
        });
        if (byKey.size() != Tech.CATALOG.size()) return List.of();
        return Tech.CATALOG.stream().map(t -> byKey.get(t.key())).toList();
    }

    private static Double dbl(java.sql.ResultSet rs, int i) throws java.sql.SQLException { double v = rs.getDouble(i); return rs.wasNull() ? null : v; }

    /** Stores completed KRW-BTC UTC days not yet stored (first time: DAILY_HISTORY days). */
    void updateBtcDaily() {
        Instant today = clock.instant().truncatedTo(ChronoUnit.DAYS);
        Timestamp latest = db.queryForObject("select max(open_time) from market_candle where market = ? and interval = '1d'", Timestamp.class, BTC);
        Instant after = latest != null ? latest.toInstant() : today.minus(DAILY_HISTORY + 1, ChronoUnit.DAYS);
        List<Candle> got = new ArrayList<>();
        Instant to = today; // `to` is exclusive: today's bar is still in progress
        while (true) {
            List<Candle> page = upbit.dayCandles(BTC, to);
            boolean floor = false;
            for (Candle c : page) {
                if (!c.openTime().isAfter(after)) { floor = true; break; }
                if (c.openTime().isBefore(today)) got.add(c);
            }
            if (floor || page.size() < 200) break;
            to = page.get(page.size() - 1).openTime();
        }
        if (got.isEmpty()) return;
        db.batchUpdate(INSERT_DAY, got, 500, (ps, c) -> {
            ps.setString(1, c.market()); ps.setTimestamp(2, Timestamp.from(c.openTime()));
            ps.setBigDecimal(3, c.open()); ps.setBigDecimal(4, c.high()); ps.setBigDecimal(5, c.low()); ps.setBigDecimal(6, c.close());
            ps.setBigDecimal(7, c.volume()); ps.setBigDecimal(8, c.value());
        });
    }

    /** Per day: {known, close ≥ 280-day average} (bt btcBullByDate; not enough history = unknown). */
    public static boolean[][] bullByDay(double[] close) {
        double[] ma = Indicators.sma(close, REGIME_DAYS);
        boolean[][] out = new boolean[close.length][];
        for (int i = 0; i < close.length; i++) out[i] = Double.isNaN(ma[i]) ? new boolean[]{false, false} : new boolean[]{true, close[i] >= ma[i]};
        return out;
    }

    /** Flag of the last daily bar of an earlier UTC day than the hour (bt prevBull): only days already closed at that hour. */
    public static Boolean bullBefore(long[] dayOpen, boolean[][] bull, long hourOpen) {
        long dayStart = Math.floorDiv(hourOpen, 86_400L) * 86_400L;
        int lo = 0, hi = dayOpen.length - 1, at = -1;
        while (lo <= hi) { int mid = (lo + hi) >>> 1; if (dayOpen[mid] < dayStart) { at = mid; lo = mid + 1; } else hi = mid - 1; }
        if (at < 0 || !bull[at][0]) return null;
        return bull[at][1];
    }
}
