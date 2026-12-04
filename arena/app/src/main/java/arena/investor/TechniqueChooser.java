package arena.investor;

import arena.technique.Tech;
import arena.technique.TechniqueStats;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/**
 * Which techniques an investor uses at a given hour (port of bt prefixer + choose). Reads only weekly stats of weeks
 * before the hour's week, i.e. trades already closed then. Arithmetic follows bt's order so results are bit-equal.
 */
public final class TechniqueChooser {
    public record Choice(int k, double n, double win, double mean) {}

    private final List<Tech> techs;
    private final List<String> keys;
    private final long w0;
    private final int width;
    private final double[][] n, win, sum; // per technique: running totals up to (excluding) week w0 - 1 + index

    /** stats in catalog order (index = k). */
    public TechniqueChooser(List<TechniqueStats.Stat> stats) {
        techs = stats.stream().map(TechniqueStats.Stat::tech).toList();
        keys = techs.stream().map(Tech::key).toList();
        long lo = Long.MAX_VALUE, hi = Long.MIN_VALUE;
        for (TechniqueStats.Stat s : stats) for (TechniqueStats.Week w : s.weekly()) { lo = Math.min(lo, w.week()); hi = Math.max(hi, w.week()); }
        if (lo == Long.MAX_VALUE) { lo = 0; hi = 0; }
        w0 = lo;
        width = (int) (hi - lo + 2);
        n = new double[stats.size()][];
        win = new double[stats.size()][];
        sum = new double[stats.size()][];
        for (int k = 0; k < stats.size(); k++) {
            double[] a = new double[width], b = new double[width], c = new double[width];
            for (TechniqueStats.Week w : stats.get(k).weekly()) {
                int i = (int) (w.week() - w0 + 1);
                a[i] += w.n(); b[i] += w.wins(); c[i] += w.sum();
            }
            for (int i = 1; i < width; i++) { a[i] += a[i - 1]; b[i] += b[i - 1]; c[i] += c[i - 1]; }
            n[k] = a; win[k] = b; sum[k] = c;
        }
    }

    public Tech tech(int k) { return techs.get(k); }
    public String key(int k) { return keys.get(k); }
    public int size() { return techs.size(); }

    /**
     * Cumulative index of weeks before w. bt computes clamp(w - w0 + 1, 0, width - 1) - 1, which for an hour past the last
     * stats week (e.g. the first hours of a new week before stats are refreshed) also drops the last week. Same value as bt
     * otherwise; here the upper clamp keeps every earlier week.
     */
    private int at(long w) { return (int) Math.max(0, Math.min(width - 1, w - w0)); }
    private static double g(double[] a, int i) { return i < 0 ? 0 : a[i]; } // index 0 is the empty week before w0
    /** bt weekOf: floor(ms / day / 7). */
    private static long week(Instant t) { return (long) Math.floor(t.getEpochSecond() * 1000L / 86_400_000d / 7); }
    /** bt addDays: the UTC date of t + days (time of day dropped). */
    private static Instant addDays(Instant t, int days) { return t.plus(days, ChronoUnit.DAYS).truncatedTo(ChronoUnit.DAYS); }

    private record Perf(double n, double win, double mean) {}

    /** Trades closed in weeks [week(from), week(to)) (from null = from the start); null when none. */
    private Perf perf(int k, Instant from, Instant to) {
        int hi = at(week(to)), lo = from != null ? at(week(from)) : -1;
        double cnt = g(n[k], hi) - g(n[k], lo);
        return cnt > 0 ? new Perf(cnt, (g(win[k], hi) - g(win[k], lo)) / cnt, (g(sum[k], hi) - g(sum[k], lo)) / cnt) : null;
    }

    /**
     * bt choose: techniques judgment j picks at hour `date`, best first, at most topK.
     * exclude = technique keys the investor recently lost money on (used only when j.memory is yes).
     */
    public List<Choice> choose(Judgment j, Instant date, Set<String> exclude) { return choose(j, date, exclude, j.topK()); }

    /** Same as {@link #choose(Judgment, Instant, Set)} with a different number of results (bt passes a large topK for rankings). */
    public List<Choice> choose(Judgment j, Instant date, Set<String> exclude, int topK) {
        int days = j.window() != 0 ? j.window() : 365;
        Instant from = j.window() != 0 ? addDays(date, -j.window()) : null;
        Instant tail = addDays(date, -(int) Math.max(7, Math.round(days / 4d))); // last quarter of the window
        boolean mean = j.metric().equals("mean");
        record Cand(int k, double n, double win, double mean, double score) {}
        List<Cand> cand = new ArrayList<>();
        for (int k = 0; k < techs.size(); k++) {
            Tech t = techs.get(k);
            if (!j.exit().equals("any") && !exitKind(t.exit()).equals(j.exit())) continue;
            if (j.btc().equals("bull") && !t.bullOnly()) continue;
            if (j.memory().equals("yes") && exclude != null && exclude.contains(keys.get(k))) continue;
            Perf p = perf(k, from, date);
            if (p == null || p.n() < j.minTrades()) continue;
            Perf q = j.recency().equals("recent") || j.stable().equals("yes") ? perf(k, tail, date) : null;
            if (j.stable().equals("yes") && (q == null || val(q, mean) < val(p, mean) - (mean ? 0.005 : 0.05))) continue; // last quarter is worse
            double m = j.recency().equals("recent") && q != null ? (p.mean() + q.mean()) / 2 : p.mean();
            double w = j.recency().equals("recent") && q != null ? (p.win() + q.win()) / 2 : p.win();
            if (j.metric().equals("safe") && m <= 0) continue;
            cand.add(new Cand(k, p.n(), w, m, mean ? m : w));
        }
        // bt: (a, b) => b.score - a.score || b.mean - a.mean || b.n - a.n  (stable sort: ties keep catalog order)
        cand.sort((a, b) -> {
            double d = b.score() - a.score();
            if (d == 0 || Double.isNaN(d)) d = b.mean() - a.mean();
            if (d == 0 || Double.isNaN(d)) d = b.n() - a.n();
            return d > 0 ? 1 : d < 0 ? -1 : 0;
        });
        return cand.stream().limit(topK).map(c -> new Choice(c.k(), c.n(), c.win(), c.mean())).toList();
    }

    private static double val(Perf p, boolean mean) { return mean ? p.mean() : p.win(); }

    static String exitKind(Tech.Exit e) {
        return switch (e) {
            case Tech.Hold h -> "hold";
            case Tech.TpSl s -> "tpsl";
            case Tech.Ma20 m -> "ma20";
        };
    }
}
