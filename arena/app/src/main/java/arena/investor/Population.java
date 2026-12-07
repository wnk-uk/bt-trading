package arena.investor;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** First generation of investors and bt's reproducible random generator (port of bt rng / gen0 / mutate). */
public final class Population {
    /** bt POPULATION. */
    public static final int SIZE = 204;

    private Population() {}

    /** bt rng(seed): seeded with seed × 2654435761 (mod 2^32), returns [0, 1). Same sequence as bt for the same seed. */
    public static final class Rng {
        private int a;
        public Rng(int seed) { a = (int) ((long) seed * 2654435761L); }
        public double next() {
            a += 0x6d2b79f5;
            int t = a;
            t = (t ^ (t >>> 15)) * (t | 1);
            t ^= t + (t ^ (t >>> 7)) * (t | 61);
            return ((t ^ (t >>> 14)) & 0xFFFFFFFFL) / 4294967296d;
        }
        <T> T pick(List<T> from) { return from.get((int) Math.floor(next() * from.size())); }
    }

    /** bt gen0: SIZE distinct judgments drawn dimension by dimension with seed 1 (bt dimensions; arena ones at default). */
    public static List<Judgment> gen0() {
        Rng r = new Rng(1);
        Set<String> seen = new HashSet<>();
        List<Judgment> out = new ArrayList<>();
        while (out.size() < SIZE) {
            Map<String, Object> v = new LinkedHashMap<>();
            int i = 0;   // bt dimensions only (same draws as bt); arena dimensions start at their default
            for (Map.Entry<String, List<Object>> d : Judgment.SPACE.entrySet()) if (i++ < Judgment.BT_DIMS) v.put(d.getKey(), r.pick(d.getValue()));
            Judgment j = Judgment.of(v::get);
            if (seen.add(j.key())) out.add(j);
        }
        return out;
    }

    /** bt mutate: one random dimension changes to a different random choice. */
    public static Judgment mutate(Judgment j, Rng r) {
        List<String> dims = new ArrayList<>(Judgment.SPACE.keySet());
        String d = r.pick(dims);
        Map<String, Object> v = j.values();
        Object old = v.get(d);
        v.put(d, r.pick(Judgment.SPACE.get(d).stream().filter(x -> !x.equals(old)).toList()));
        return Judgment.of(v::get);
    }
}
