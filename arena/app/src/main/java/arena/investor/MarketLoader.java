package arena.investor;

import arena.signal.SignalContext;
import arena.technique.TechniqueStatsService;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;

/** Loads stored hourly bars (up to a time) with the BTC 280-day flag per bar, as {@link MarketSnapshot.Market}s. */
@Component
public class MarketLoader {
    private final JdbcTemplate db;

    public MarketLoader(JdbcTemplate db) { this.db = db; }

    /** Every stored market accepted by `include`, bars opened at or before `upTo`; markets with no such bar are left out. */
    public Map<String, MarketSnapshot.Market> load(Instant upTo, Predicate<String> include) {
        List<Long> dayOpen = new ArrayList<>();
        List<Double> dayClose = new ArrayList<>();
        db.query("select open_time, close from market_candle where market = ? and interval = '1d' order by open_time", rs -> {
            dayOpen.add(rs.getTimestamp(1).toInstant().getEpochSecond());
            dayClose.add(rs.getDouble(2));
        }, TechniqueStatsService.BTC);
        long[] days = dayOpen.stream().mapToLong(Long::longValue).toArray();
        boolean[][] bullDaily = TechniqueStatsService.bullByDay(dayClose.stream().mapToDouble(Double::doubleValue).toArray());

        Map<String, MarketSnapshot.Market> out = new LinkedHashMap<>();
        List<String> markets = db.queryForList("select distinct market from market_candle where interval = '1h'", String.class)
                .stream().filter(include).sorted().toList();
        for (String m : markets) {
            List<SignalContext.Bar> bars = db.query("""
                    select open_time, open, high, low, close, value from market_candle
                    where market = ? and interval = '1h' and open_time <= ? order by open_time""",
                    (rs, i) -> new SignalContext.Bar(rs.getTimestamp(1).toInstant().getEpochSecond(), rs.getDouble(2), rs.getDouble(3),
                            rs.getDouble(4), rs.getDouble(5), rs.getDouble(6)), m, Timestamp.from(upTo));
            if (bars.isEmpty()) continue;
            Boolean[] bull = new Boolean[bars.size()];
            for (int i = 0; i < bull.length; i++) bull[i] = TechniqueStatsService.bullBefore(days, bullDaily, bars.get(i).time());
            out.put(m, new MarketSnapshot.Market(new SignalContext(m, bars), bull));
        }
        return out;
    }
}
