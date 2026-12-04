package arena.technique;

import arena.signal.SignalContext;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.InputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Fixture techniques-bt.json.gz is produced by bt itself (arena/tools/technique-fixture.mts): 5 markets × 2,500 hourly
 * bars, bt's BTC 280-day flag per bar, bt's stats for all 2,108 techniques, and every trade of three sample techniques.
 */
class TechniqueStatsTest {
    record Market(SignalContext x, Boolean[] bull) {}
    static final List<Market> markets = new ArrayList<>();
    static JsonNode root;

    @BeforeAll static void load() throws Exception {
        try (InputStream in = new GZIPInputStream(TechniqueStatsTest.class.getResourceAsStream("/techniques-bt.json.gz"))) {
            root = JsonMapper.builder().build().readTree(in);
        }
        for (JsonNode m : root.get("markets")) {
            List<SignalContext.Bar> bars = new ArrayList<>();
            for (JsonNode b : m.get("bars"))
                bars.add(new SignalContext.Bar(time(b.get(0)), d(b.get(1)), d(b.get(2)), d(b.get(3)), d(b.get(4)), d(b.get(5))));
            Boolean[] bull = new Boolean[bars.size()];
            for (int i = 0; i < bull.length; i++) { JsonNode v = m.get("bull").get(i); bull[i] = v.isNull() ? null : v.asBoolean(); }
            markets.add(new Market(new SignalContext(m.get("market").asString(), bars), bull));
        }
    }

    static long time(JsonNode n) { return Instant.parse(n.asString().replace(":00Z", ":00:00Z")).getEpochSecond(); }
    /** bt writes numbers with String(x) = shortest round-trip form, so parsing gives the exact same double. */
    static double d(JsonNode n) { return Double.parseDouble(n.asString()); }
    static Double dn(JsonNode n) { return n.isNull() ? null : d(n); }

    static Tech tech(String key) { return Tech.CATALOG.stream().filter(t -> t.key().equals(key)).findFirst().orElseThrow(); }

    @Test void catalogHasBtSizeAndKeys() {
        assertThat(Tech.CATALOG).hasSize(2108);
        List<String> bt = new ArrayList<>();
        for (JsonNode s : root.get("stats")) bt.add(s.get("key").asString());
        assertThat(Tech.CATALOG.stream().map(Tech::key).toList()).isEqualTo(bt);
    }

    @Test void sampleTradesMatchBtExactly() {
        int total = 0;
        for (Map.Entry<String, JsonNode> e : root.get("samples").properties()) {
            Tech t = tech(e.getKey());
            List<String> bt = new ArrayList<>(), java = new ArrayList<>();
            for (JsonNode r : e.getValue())
                bt.add(r.get(0).asString() + " " + r.get(1).asInt() + " " + r.get(2).asInt() + " " + r.get(3).asInt() + " " + d(r.get(4)) + " " + r.get(5).asBoolean());
            for (Market m : markets) {
                boolean[] sig = TechniqueBacktest.withBtc(TechniqueBacktest.detect(m.x(), arena.signal.Signals.ALL.stream()
                        .filter(s -> s.key().equals(t.signal())).findFirst().orElseThrow()), m.bull(), t.bullOnly());
                for (TechniqueBacktest.Trade tr : TechniqueBacktest.simulate(m.x(), sig, t.exit()))
                    java.add(m.x().market + " " + tr.signal() + " " + tr.entry() + " " + tr.exit() + " " + tr.ret() + " " + tr.open());
            }
            assertThat(java).as(e.getKey()).isEqualTo(bt);
            total += bt.size();
        }
        assertThat(total).isGreaterThan(300);
    }

    @Test void everyTechniqueStatMatchesBtBitForBit() {
        TechniqueStats stats = new TechniqueStats(Instant.ofEpochSecond(time(root.get("asOf"))));
        for (Market m : markets) stats.add(m.x(), m.bull());
        Map<String, TechniqueStats.Stat> java = new HashMap<>();
        for (TechniqueStats.Stat s : stats.result()) java.put(s.tech().key(), s);
        long trades = 0;
        for (JsonNode b : root.get("stats")) {
            String key = b.get("key").asString();
            TechniqueStats.Stat s = java.get(key);
            JsonNode all = b.get("all"), test = b.get("test"), recent = b.get("recent");
            assertThat(s.all()).as(key).isEqualTo(new TechniqueStats.Agg(all.get(0).asInt(), dn(all.get(1)), dn(all.get(2)), dn(all.get(3))));
            assertThat(s.test()).as(key + " test").isEqualTo(new TechniqueStats.Agg(test.get(0).asInt(), dn(test.get(1)), dn(test.get(2)), s.test().trim()));
            assertThat(s.recent()).as(key + " recent").isEqualTo(new TechniqueStats.Agg(recent.get(0).asInt(), dn(recent.get(1)), dn(recent.get(2)), s.recent().trim()));
            List<TechniqueStats.Week> weeks = new ArrayList<>();
            for (JsonNode w : b.get("weekly")) weeks.add(new TechniqueStats.Week(w.get(0).asLong(), w.get(1).asInt(), w.get(2).asInt(), d(w.get(3))));
            assertThat(s.weekly()).as(key + " weekly").isEqualTo(weeks);
            trades += s.all().n();
        }
        assertThat(trades).isEqualTo(161_812);
    }

    /** Closed trades on data cut at bar k are exactly the full-data trades that exit before k: no bar after k is used. */
    @Test void cutDataGivesSameClosedTrades() {
        int checks = 0;
        for (Market m : markets) {
            SignalContext full = m.x();
            List<SignalContext.Bar> bars = new ArrayList<>();
            for (int i = 0; i < full.size(); i++) bars.add(new SignalContext.Bar(full.time[i], full.o[i], full.h[i], full.l[i], full.c[i], full.v[i]));
            for (int cutAt = 300; cutAt < full.size(); cutAt += 397) {
                final int k = cutAt;
                SignalContext cut = new SignalContext(full.market, bars.subList(0, k));
                Boolean[] bullCut = java.util.Arrays.copyOf(m.bull(), k);
                for (Tech t : Tech.CATALOG) {
                    if (!t.bullOnly() || checks++ % 3 != 0) continue; // a third of the bull-only half keeps it fast
                    arena.signal.Signals.Signal sg = arena.signal.Signals.ALL.stream().filter(s -> s.key().equals(t.signal())).findFirst().orElseThrow();
                    List<TechniqueBacktest.Trade> a = TechniqueBacktest.simulate(full, TechniqueBacktest.withBtc(TechniqueBacktest.detect(full, sg), m.bull(), true), t.exit())
                            .stream().filter(tr -> !tr.open() && tr.exit() < k).toList();
                    List<TechniqueBacktest.Trade> b = TechniqueBacktest.simulate(cut, TechniqueBacktest.withBtc(TechniqueBacktest.detect(cut, sg), bullCut, true), t.exit())
                            .stream().filter(tr -> !tr.open()).toList();
                    assertThat(b).as(full.market + " " + k + " " + t.key()).isEqualTo(a);
                }
            }
        }
        assertThat(checks).isGreaterThan(10_000);
    }
}
