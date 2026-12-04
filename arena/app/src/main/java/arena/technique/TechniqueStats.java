package arena.technique;

import arena.signal.SignalContext;
import arena.signal.Signals;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;

/**
 * Past results of every catalog technique over many markets (ported from bt refreshTechniqueStats): closed trades only,
 * whole period / signals in the last 90 and 30 days (from the UTC day of asOf) / per week of the exit. Investors read
 * the weekly cells to see only trades already finished at the time they choose. Feed markets in a fixed order
 * (sorted by market code, like bt) — sums are added in feed order.
 */
public final class TechniqueStats {
    public record Agg(int n, Double win, Double mean, Double trim) {
        static Agg of(List<Double> rets) {
            int n = rets.size();
            if (n == 0) return new Agg(0, null, null, null);
            double[] s = rets.stream().mapToDouble(Double::doubleValue).toArray();
            double sum = 0;
            int wins = 0;
            for (double r : s) { sum += r; if (r > 0) wins++; }
            Arrays.sort(s);
            int keep = n - (int) Math.floor(n * 0.01); // drop the best 1%
            double kept = 0;
            for (int i = 0; i < keep; i++) kept += s[i];
            return new Agg(n, (double) wins / n, sum / n, kept / keep);
        }
    }
    /** week = floor(exit epoch day / 7), sum = sum of net returns. */
    public record Week(long week, int n, int wins, double sum) {}
    public record Stat(Tech tech, Agg all, Agg test, Agg recent, List<Week> weekly) {}

    private static final Map<String, Signals.Signal> SIGNALS = new HashMap<>();
    static { for (Signals.Signal s : Signals.ALL) SIGNALS.put(s.key(), s); }

    private final Instant testFrom, recentFrom;
    private final List<Acc> acc = new ArrayList<>();

    private static final class Acc {
        final List<Double> all = new ArrayList<>(), test = new ArrayList<>(), recent = new ArrayList<>();
        final TreeMap<Long, double[]> weekly = new TreeMap<>(); // n, wins, sum
    }

    /** @param asOf open time of the latest bar (bt: BTC's last bar) */
    public TechniqueStats(Instant asOf) {
        Instant day = asOf.truncatedTo(ChronoUnit.DAYS);
        testFrom = day.minus(90, ChronoUnit.DAYS);
        recentFrom = day.minus(30, ChronoUnit.DAYS);
        for (int k = 0; k < Tech.CATALOG.size(); k++) acc.add(new Acc());
    }

    /** Runs every technique on one market. bull: see {@link TechniqueBacktest#withBtc}. */
    public void add(SignalContext x, Boolean[] bull) {
        Map<String, boolean[]> main = new HashMap<>();
        for (int k = 0; k < Tech.CATALOG.size(); k++) {
            Tech t = Tech.CATALOG.get(k);
            boolean[] m = main.computeIfAbsent(t.signal(), key -> TechniqueBacktest.detect(x, SIGNALS.get(key)));
            boolean[] sig = TechniqueBacktest.withBtc(m, bull, t.bullOnly());
            Acc a = acc.get(k);
            for (TechniqueBacktest.Trade tr : TechniqueBacktest.simulate(x, sig, t.exit())) {
                if (tr.open()) continue;
                Instant signalAt = Instant.ofEpochSecond(x.time[tr.signal()]);
                a.all.add(tr.ret());
                if (!signalAt.isBefore(testFrom)) a.test.add(tr.ret());
                if (!signalAt.isBefore(recentFrom)) a.recent.add(tr.ret());
                double[] cell = a.weekly.computeIfAbsent(weekOf(x.time[tr.exit()]), w -> new double[3]);
                cell[0]++;
                if (tr.ret() > 0) cell[1]++;
                cell[2] += tr.ret();
            }
        }
    }

    static long weekOf(long epochSecond) { return (long) Math.floor(epochSecond * 1000L / 86_400_000d / 7); }

    public List<Stat> result() {
        List<Stat> out = new ArrayList<>();
        for (int k = 0; k < acc.size(); k++) {
            Acc a = acc.get(k);
            List<Week> w = new ArrayList<>();
            a.weekly.forEach((week, c) -> w.add(new Week(week, (int) c[0], (int) c[1], c[2])));
            out.add(new Stat(Tech.CATALOG.get(k), Agg.of(a.all), Agg.of(a.test), Agg.of(a.recent), w));
        }
        return out;
    }
}
