package arena.investor;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * An investor's judgment style (port of bt Judgment): 17 dimensions, each a choice from {@link #SPACE}.
 * Technique choice: metric, window, minTrades, exit, btc, topK, every, recency, stable, memory.
 * Buying (market, time, money): liq, pumped, hours, btcTrend, confirm, slots, pause.
 * Values keep bt's spelling so {@link #key()} equals bt judgmentKey.
 */
public record Judgment(
        String metric,    // win | mean | safe (mean > 0, then best win rate)
        int window,       // days of stats to read; 0 = all stored
        int minTrades,    // trust a technique only with this many trades in the window
        String exit,      // any | hold | tpsl | ma20
        String btc,       // any | bull (only techniques with the BTC 280-day condition)
        int topK,         // techniques used at once
        int every,        // re-choose every N days
        String recency,   // flat | recent (blend the last quarter of the window at half weight)
        String stable,    // no | yes (drop techniques whose last quarter is worse than the window)
        String memory,    // no | yes (drop techniques it lost money on in the last 7 days)
        String liq,       // any | big (24h value >= 10bn) | small (< 5bn)
        String pumped,    // ok | avoid (skip markets up > 15% in 24h)
        String hours,     // all | day (09-21 KST) | night
        String btcTrend,  // any | notDown (skip when BTC fell > 3% in 24h)
        String confirm,   // no | yes (another signal on the same market in the last 3 bars)
        int slots,        // max markets held; one market = equity / slots
        String pause      // no | yes (no new buys while 10% below the account's peak)
) {
    /** Dimension order and choices, as bt J_SPACE (order matters: key format and gen0 draws). */
    public static final Map<String, List<Object>> SPACE = new LinkedHashMap<>();
    static {
        SPACE.put("metric", List.of("win", "mean", "safe"));
        SPACE.put("window", List.of(0, 90, 30, 7));
        SPACE.put("minTrades", List.of(30, 100));
        SPACE.put("exit", List.of("any", "hold", "tpsl", "ma20"));
        SPACE.put("btc", List.of("any", "bull"));
        SPACE.put("topK", List.of(1, 3));
        SPACE.put("every", List.of(1, 7));
        SPACE.put("recency", List.of("flat", "recent"));
        SPACE.put("stable", List.of("no", "yes"));
        SPACE.put("memory", List.of("no", "yes"));
        SPACE.put("liq", List.of("any", "big", "small"));
        SPACE.put("pumped", List.of("ok", "avoid"));
        SPACE.put("hours", List.of("all", "day", "night"));
        SPACE.put("btcTrend", List.of("any", "notDown"));
        SPACE.put("confirm", List.of("no", "yes"));
        SPACE.put("slots", List.of(3, 5, 10));
        SPACE.put("pause", List.of("no", "yes"));
    }

    public static final double LIQ_BIG = 10_000_000_000d, LIQ_SMALL = 5_000_000_000d;
    public static final double PUMP_LIMIT = 0.15, BTC_DROP = -0.03, PAUSE_DD = -0.1;
    public static final int MEMORY_DAYS = 7, CONFIRM_BARS = 3;

    public Judgment {
        Object[] v = {metric, window, minTrades, exit, btc, topK, every, recency, stable, memory, liq, pumped, hours, btcTrend, confirm, slots, pause};
        int i = 0;
        for (Map.Entry<String, List<Object>> d : SPACE.entrySet())
            if (!d.getValue().contains(v[i++])) throw new IllegalArgumentException(d.getKey() + "=" + v[i - 1] + " is not one of " + d.getValue());
    }

    /** Value per dimension, in SPACE order. */
    public Map<String, Object> values() {
        Object[] v = {metric, window, minTrades, exit, btc, topK, every, recency, stable, memory, liq, pumped, hours, btcTrend, confirm, slots, pause};
        Map<String, Object> out = new LinkedHashMap<>();
        int i = 0;
        for (String d : SPACE.keySet()) out.put(d, v[i++]);
        return out;
    }

    /** Builds a judgment from a value per dimension (missing dimension = error). */
    public static Judgment of(Function<String, Object> value) {
        return new Judgment((String) value.apply("metric"), (Integer) value.apply("window"), (Integer) value.apply("minTrades"),
                (String) value.apply("exit"), (String) value.apply("btc"), (Integer) value.apply("topK"), (Integer) value.apply("every"),
                (String) value.apply("recency"), (String) value.apply("stable"), (String) value.apply("memory"), (String) value.apply("liq"),
                (String) value.apply("pumped"), (String) value.apply("hours"), (String) value.apply("btcTrend"), (String) value.apply("confirm"),
                (Integer) value.apply("slots"), (String) value.apply("pause"));
    }

    /** bt judgmentKey: "metric=win|window=0|...". */
    public String key() {
        StringBuilder b = new StringBuilder();
        values().forEach((d, v) -> b.append(b.isEmpty() ? "" : "|").append(d).append('=').append(v));
        return b.toString();
    }
}
