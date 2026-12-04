package arena.technique;

import arena.signal.SignalContext;
import arena.signal.Signals;

import java.util.ArrayList;
import java.util.List;

/**
 * One technique on one market without money limits (ported from bt lib/investors.mts detector / signalArray /
 * simulateInvestor and lib/exits.mts tpslCheck). Arithmetic is plain double in bt's operation order, so results
 * match bt bit for bit; it is research statistics, not account money (accounts use BigDecimal in arena.trading).
 * One position per market at a time; entry = next bar open after the signal close; bar i only uses bars ≤ i to decide.
 */
public final class TechniqueBacktest {
    private TechniqueBacktest() {}

    /** Signals only count on markets with at least 5억 KRW traded in the last 24 bars (bt SIGNAL_MIN_ADV). */
    public static final double SIGNAL_MIN_ADV = 500_000_000;
    static final double FEE = 0.0005;
    private static final long DAY_MS = 86_400_000L;

    /** Bar indexes; open = still held at the last bar (valued at its close, not counted in statistics). */
    public record Trade(int signal, int entry, int exit, double ret, boolean open) {}

    /** Bars where the signal fires on a liquid enough market. */
    public static boolean[] detect(SignalContext x, Signals.Signal sg) {
        boolean[] out = new boolean[x.size()];
        for (int i = 1; i < out.length; i++) out[i] = x.avgValue24h[i] >= SIGNAL_MIN_ADV && sg.at(x, i); // NaN fails >=
        return out;
    }

    /**
     * @param bull per bar: BTC at/above its 280-day average on the previous daily close (null = not enough history,
     *             does not block, as in bt)
     */
    public static boolean[] withBtc(boolean[] main, Boolean[] bull, boolean bullOnly) {
        if (!bullOnly) return main;
        boolean[] out = new boolean[main.length];
        for (int i = 0; i < out.length; i++) out[i] = main[i] && !Boolean.FALSE.equals(bull[i]);
        return out;
    }

    /** One-way slippage by 24h traded value (same tiers as {@link arena.trading.CostModel}). */
    static double slipFor(double adv) {
        double a = Double.isNaN(adv) ? 0 : adv;
        return a >= 20_000_000_000d ? 0.001 : a >= 500_000_000d ? 0.003 : 0.005;
    }

    static double netReturn(double buy, double sell) { return (sell * (1 - FEE)) / (buy * (1 + FEE)) - 1; }

    public static List<Trade> simulate(SignalContext x, boolean[] signals, Tech.Exit exit) {
        int n = x.size();
        List<Trade> out = new ArrayList<>();
        // hold = tp/sl that can never trigger, closed by time only (bt exitSpec)
        double tp = Double.NaN, sl = Double.NaN, maxDays = Double.NaN;
        boolean byPrice = true;
        switch (exit) {
            case Tech.TpSl t -> { tp = t.tp(); sl = t.sl(); maxDays = Tech.TPSL_MAX_HOURS / 24.0; }
            case Tech.Hold h -> { tp = Double.POSITIVE_INFINITY; sl = 1; maxDays = h.hours() / 24.0; }
            case Tech.Ma20 m -> byPrice = false;
        }
        int i = 0;
        while (i < n - 1) {
            if (!signals[i]) { i++; continue; }
            int sig = i, ent = i + 1;
            double slip = slipFor(x.avgValue24h[sig]);
            double entryPrice = x.o[ent] * (1 + slip);
            boolean done = false;
            double tpPx = x.o[ent] * (1 + tp), slPx = x.o[ent] * (1 - sl);
            for (int j = ent; j < n; j++) {
                if (byPrice) {
                    boolean gap = j > ent; // bought at this bar's open, so no opening gap on the entry bar
                    double px;
                    if (gap && x.o[j] <= slPx) px = x.o[j];
                    else if (gap && x.o[j] >= tpPx) px = x.o[j];
                    else if (x.l[j] <= slPx) px = slPx;      // both touched in one bar: stop-loss first
                    else if (x.h[j] >= tpPx) px = tpPx;
                    else {
                        if ((double) ((x.time[j] - x.time[ent]) * 1000) / DAY_MS < maxDays || j + 1 >= n) continue;
                        out.add(new Trade(sig, ent, j + 1, netReturn(entryPrice, x.o[j + 1] * (1 - slip)), false));
                        i = j + 1;
                        done = true;
                        break;
                    }
                    out.add(new Trade(sig, ent, j, netReturn(entryPrice, px * (1 - slip)), false));
                    i = j;
                } else {
                    if (j + 1 >= n || !(x.c[j] < x.sma20[j])) continue; // NaN average never sells
                    out.add(new Trade(sig, ent, j + 1, netReturn(entryPrice, x.o[j + 1] * (1 - slip)), false));
                    i = j + 1;
                }
                done = true;
                break;
            }
            if (!done) {
                int last = n - 1;
                out.add(new Trade(sig, ent, last, netReturn(entryPrice, x.c[last] * (1 - slip)), true));
                break;
            }
        }
        return out;
    }
}
