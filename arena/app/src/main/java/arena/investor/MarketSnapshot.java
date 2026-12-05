package arena.investor;

import arena.signal.SignalContext;
import arena.signal.Signals;
import arena.technique.TechniqueBacktest;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.SortedMap;
import java.util.TreeMap;
import java.util.concurrent.ConcurrentHashMap;

/**
 * What every investor sees at one hourly close: each market's bars up to the closed bar (`barTime`), the BTC condition
 * per bar, and the current price of listed markets. Signals are computed once per market and shared by all investors.
 * A {@link Market} may hold bars after the close (historical replay); only indexes ≤ {@link #last(String)} are read.
 */
public final class MarketSnapshot {
    /** Bars and per-bar BTC flags of one market; signal arrays are cached (they only use bars up to each index). */
    public static final class Market {
        final SignalContext x;
        final Boolean[] bull;
        private final Map<String, boolean[]> detected = new ConcurrentHashMap<>(); // investors run in parallel (JADE)

        public Market(SignalContext x, Boolean[] bull) { this.x = x; this.bull = bull; }

        boolean[] detect(String signal) { return detected.computeIfAbsent(signal, k -> TechniqueBacktest.detect(x, Signals.byKey(k))); }

        /** Index of the last bar opened at or before t (-1 = none). */
        int indexAt(long t) {
            int lo = 0, hi = x.size() - 1, at = -1;
            while (lo <= hi) { int mid = (lo + hi) >>> 1; if (x.time[mid] <= t) { at = mid; lo = mid + 1; } else hi = mid - 1; }
            return at;
        }
    }

    final long barTime;                       // the bar that just closed (open time, epoch seconds)
    private final SortedMap<String, Market> markets;
    private final Map<String, Integer> last = new HashMap<>();
    final Map<String, Double> price;          // current price, listed markets only
    private final java.util.Set<String> listed; // null = every market is listed
    private final Map<String, List<String>> signalMemo = new ConcurrentHashMap<>();
    private final Map<String, java.util.Set<String>> recentMemo = new ConcurrentHashMap<>();

    public MarketSnapshot(long barTime, Map<String, Market> markets, Map<String, Double> price, java.util.Set<String> listed) {
        this.barTime = barTime;
        this.markets = new TreeMap<>(markets); // code-point order = bt universe order
        this.price = price;
        this.listed = listed;
        this.markets.forEach((m, d) -> last.put(m, d.indexAt(barTime)));
    }

    Market market(String m) { return markets.get(m); }
    int last(String m) { Integer i = last.get(m); return i == null ? -1 : i; }
    boolean listed(String m) { return listed == null || listed.contains(m); }

    /** bt avgValue20 of the latest bar (24h traded KRW), 0 when unknown. */
    double adv(String m) {
        int i = last(m);
        double v = i < 0 ? Double.NaN : markets.get(m).x.avgValue24h[i];
        return Double.isNaN(v) ? 0 : v;
    }

    /** bt ret24: latest close vs 24 bars earlier (0 with 24 bars or fewer). */
    double ret24(String m) {
        int n = last(m) + 1;
        if (n <= 24) return 0;
        double[] c = markets.get(m).x.c;
        return c[n - 1] / c[n - 25] - 1;
    }

    /** Markets whose closed bar has the signal (bt signalsOn): ≥ 30 bars, a bar at barTime, liquidity floor, BTC condition. */
    List<String> signalsOn(String signal, boolean bullOnly) {
        return signalMemo.computeIfAbsent(signal + "|" + bullOnly, k -> {
            List<String> hit = new ArrayList<>();
            markets.forEach((m, d) -> {
                int i = last(m);
                if (i + 1 < 30 || d.x.time[i] != barTime) return;
                if (d.detect(signal)[i] && (!bullOnly || !Boolean.FALSE.equals(d.bull[i]))) hit.add(m);
            });
            return hit;
        });
    }

    /** bt confirmed: another signal (not `main`) fired on the market in the last CONFIRM_BARS bars. */
    boolean confirmed(String m, String main) {
        java.util.Set<String> hit = recentMemo.computeIfAbsent(m, k -> {
            Market d = markets.get(m);
            int n = last(m) + 1;
            java.util.Set<String> s = new java.util.LinkedHashSet<>();
            for (Signals.Signal sg : Signals.ALL) {
                boolean[] a = d.detect(sg.key());
                for (int i = Math.max(0, n - Judgment.CONFIRM_BARS); i < n; i++) if (a[i]) { s.add(sg.key()); break; }
            }
            return s;
        });
        return hit.stream().anyMatch(k -> !k.equals(main));
    }

    /** bt exitSignal at the closed bar: close below its 20-bar average (only when the market has a bar at barTime). */
    boolean belowMa20(String m) {
        int j = last(m);
        if (j < 0) return false;
        SignalContext x = markets.get(m).x;
        return x.time[j] == barTime && x.c[j] < x.sma20[j]; // NaN average never sells
    }

    /** Last stored close at or before the closed bar (for delisted markets). */
    Double lastClose(String m) {
        int j = last(m);
        return j < 0 ? null : markets.get(m).x.c[j];
    }
    Long lastTime(String m) {
        int j = last(m);
        return j < 0 ? null : markets.get(m).x.time[j];
    }
}
