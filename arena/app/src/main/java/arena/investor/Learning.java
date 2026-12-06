package arena.investor;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

/**
 * Learning from the round table (2026-12-06 user: each investor learns from the round-table feedback). Pure rules, no I/O:
 * <ul>
 * <li>Evidence: per judgment dimension and choice, the mean return of investors with that choice over the evidence window
 * (investors whose judgment changed inside the window are left out, their return belongs to two judgments).</li>
 * <li>Suggestion (giver ahead → receiver): among the dimensions where they differ, the one whose giver choice leads the
 * receiver choice league-wide by at least {@link #GAP}, with {@link #MIN_GROUP}+ investors on both sides.</li>
 * <li>Learn: at most one dimension per day, only {@link #WAIT} after birth or the last change, only a suggestion received
 * on {@link #MIN_DAYS}+ days since then that still holds today, and never into a judgment another investor already has.</li>
 * <li>Check: {@link #WAIT} after a learn, the change is reverted when the investor's return against the league median got
 * worse than in the same length of time before it; otherwise kept.</li>
 * </ul>
 * Everything reads only data up to the round-table time (no future data). Ties go to {@link Judgment#SPACE} order.
 */
public final class Learning {
    private Learning() {}

    public static final double GAP = 0.005;
    public static final int MIN_GROUP = 10, MIN_DAYS = 3;
    public static final Duration WAIT = Duration.ofDays(7);

    public record Group(int n, double ret) {}

    /** Evidence: dim → choice (as text) → investors with it and their mean return. */
    public static Map<String, Map<String, Group>> evidence(Map<Integer, Judgment> judgments, Map<Integer, Double> ret, Set<Integer> leaveOut) {
        Map<String, Map<String, double[]>> acc = new LinkedHashMap<>();
        judgments.forEach((a, j) -> {
            Double r = ret.get(a);
            if (r == null || leaveOut.contains(a)) return;
            j.values().forEach((d, v) -> {
                double[] s = acc.computeIfAbsent(d, k -> new LinkedHashMap<>()).computeIfAbsent(String.valueOf(v), k -> new double[2]);
                s[0]++; s[1] += r;
            });
        });
        Map<String, Map<String, Group>> out = new LinkedHashMap<>();
        acc.forEach((d, m) -> {
            Map<String, Group> g = new LinkedHashMap<>();
            m.forEach((v, s) -> g.put(v, new Group((int) s[0], s[1] / s[0])));
            out.put(d, g);
        });
        return out;
    }

    /** One suggested change: receiver's dim from → to, `with` = investors with `to`, `without` = investors with `from`. */
    public record Suggestion(String dim, String from, String to, double gap, Group with, Group without) {}

    /** How far choice `to` leads choice `from` in dim, or null when either side has fewer than MIN_GROUP investors. */
    static Double lead(Map<String, Map<String, Group>> ev, String dim, String from, String to) {
        Map<String, Group> m = ev.get(dim);
        if (m == null) return null;
        Group a = m.get(to), b = m.get(from);
        if (a == null || b == null || a.n() < MIN_GROUP || b.n() < MIN_GROUP) return null;
        return a.ret() - b.ret();
    }

    /** The giver's suggestion for the receiver, or null when no difference leads by GAP. */
    public static Suggestion suggest(Judgment receiver, Judgment giver, Map<String, Map<String, Group>> ev) {
        Map<String, Object> mine = receiver.values(), theirs = giver.values();
        Suggestion best = null;
        for (String d : Judgment.SPACE.keySet()) {
            String from = String.valueOf(mine.get(d)), to = String.valueOf(theirs.get(d));
            if (from.equals(to)) continue;
            Double g = lead(ev, d, from, to);
            if (g == null || g < GAP - 1e-12 || (best != null && g <= best.gap())) continue;
            best = new Suggestion(d, from, to, g, ev.get(d).get(to), ev.get(d).get(from));
        }
        return best;
    }

    /** A suggestion one investor received at a round table. */
    public record Received(Instant at, int from, Suggestion s) {}

    /** The last row of an investor's learning log. excessBefore is set on a learn. */
    public record Last(String kind, Instant at, String dim, String oldValue, String newValue, Double excessBefore) {}

    /** What to do with one investor today: kind learn | keep | revert, the judgment after it, and why. */
    public record Change(int agent, String kind, String dim, String oldValue, String newValue, Judgment before, Judgment after, Map<String, Object> evidence) {}

    /** Judgment j with dim set to the choice whose text is `value`. */
    public static Judgment with(Judgment j, String dim, String value) {
        Map<String, Object> v = j.values();
        Object choice = Judgment.SPACE.get(dim).stream().filter(x -> String.valueOf(x).equals(value)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException(dim + "=" + value));
        v.put(dim, choice);
        return Judgment.of(v::get);
    }

    /**
     * Check {@link #WAIT} after a learn: excessAfter = return against the league median since the learn. Null when not due.
     * A revert into a judgment someone else holds now is kept instead (noted in the evidence).
     */
    public static Change check(int agent, Judgment j, Last last, Instant now, Double excessAfter, Set<String> taken) {
        if (last == null || !last.kind().equals("learn") || Duration.between(last.at(), now).compareTo(WAIT) < 0 || excessAfter == null) return null;
        double before = last.excessBefore() != null ? last.excessBefore() : 0;
        Map<String, Object> ev = new LinkedHashMap<>();
        ev.put("excessBefore", before);
        ev.put("excessAfter", excessAfter);
        if (excessAfter >= before) return new Change(agent, "keep", last.dim(), last.newValue(), last.newValue(), j, j, ev);
        Judgment back = with(j, last.dim(), last.oldValue());
        if (taken.contains(back.key())) {
            ev.put("note", "되돌릴 판단을 다른 투자자가 쓰고 있어서 유지");
            return new Change(agent, "keep", last.dim(), last.newValue(), last.newValue(), j, j, ev);
        }
        return new Change(agent, "revert", last.dim(), last.newValue(), last.oldValue(), j, back, ev);
    }

    /**
     * Learn: suggestions received after `since` (birth or the last change), counted by distinct round-table days per
     * (dim, to) that still apply to the current judgment; the most repeated first, then the bigger lead today.
     * excessBefore = return against the league median over the last WAIT, kept for the check.
     */
    public static Change learn(int agent, Judgment j, Instant since, Instant now, List<Received> received,
                               Map<String, Map<String, Group>> ev, Set<String> taken, double excessBefore) {
        if (Duration.between(since, now).compareTo(WAIT) < 0) return null;
        Map<String, Object> cur = j.values();
        record Key(String dim, String to) {}
        Map<Key, Set<Instant>> days = new TreeMap<>(Comparator.comparing(Key::dim).thenComparing(Key::to));
        Map<Key, Set<Integer>> givers = new TreeMap<>(Comparator.comparing(Key::dim).thenComparing(Key::to));
        for (Received r : received) {
            if (!r.at().isAfter(since) || r.at().isAfter(now) || !String.valueOf(cur.get(r.s().dim())).equals(r.s().from())) continue;
            Key k = new Key(r.s().dim(), r.s().to());
            days.computeIfAbsent(k, x -> new HashSet<>()).add(r.at());
            givers.computeIfAbsent(k, x -> new HashSet<>()).add(r.from());
        }
        List<String> order = new ArrayList<>(Judgment.SPACE.keySet());
        List<Key> keys = new ArrayList<>(days.keySet());
        keys.removeIf(k -> days.get(k).size() < MIN_DAYS);
        Map<Key, Double> leadNow = new LinkedHashMap<>();
        for (Key k : keys) leadNow.put(k, lead(ev, k.dim(), String.valueOf(cur.get(k.dim())), k.to()));
        keys.removeIf(k -> leadNow.get(k) == null || leadNow.get(k) < GAP - 1e-12);
        keys.sort(Comparator.<Key>comparingInt(k -> -days.get(k).size()).thenComparing(k -> -leadNow.get(k)).thenComparingInt(k -> order.indexOf(k.dim())));
        for (Key k : keys) {
            Judgment next = with(j, k.dim(), k.to());
            if (taken.contains(next.key())) continue;
            String from = String.valueOf(cur.get(k.dim()));
            Map<String, Object> e = new LinkedHashMap<>();
            e.put("days", days.get(k).size());
            e.put("givers", givers.get(k).stream().sorted().toList());
            e.put("gap", leadNow.get(k));
            e.put("with", ev.get(k.dim()).get(k.to()));
            e.put("without", ev.get(k.dim()).get(from));
            e.put("excessBefore", excessBefore);
            return new Change(agent, "learn", k.dim(), from, k.to(), j, next, e);
        }
        return null;
    }

    /** Median of the values (0 when empty). */
    public static double median(java.util.Collection<Double> xs) {
        List<Double> s = xs.stream().sorted().toList();
        if (s.isEmpty()) return 0;
        int n = s.size();
        return n % 2 == 1 ? s.get(n / 2) : (s.get(n / 2 - 1) + s.get(n / 2)) / 2;
    }
}
