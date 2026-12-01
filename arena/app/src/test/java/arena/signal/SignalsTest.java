package arena.signal;

import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.InputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Fixture signals-bt.json.gz is produced by bt itself (arena/tools/signal-fixture.mts): 5 markets × 2,500 hourly bars,
 * every signal bt's lib/signals.mts detects on them, and some indicator series. All 34 signals occur at least once.
 */
class SignalsTest {
    record Market(String name, List<SignalContext.Bar> bars, List<String> hits, JsonNode ind) {}
    static List<Market> markets = new ArrayList<>();
    static List<String> btKeys;

    @BeforeAll static void load() throws Exception {
        try (InputStream in = new GZIPInputStream(SignalsTest.class.getResourceAsStream("/signals-bt.json.gz"))) {
            for (JsonNode m : JsonMapper.builder().build().readTree(in)) {
                List<SignalContext.Bar> bars = new ArrayList<>();
                for (JsonNode b : m.get("bars"))
                    bars.add(new SignalContext.Bar(Instant.parse(b.get(0).asString().replace(":00Z", ":00:00Z")).getEpochSecond(),
                            d(b.get(1)), d(b.get(2)), d(b.get(3)), d(b.get(4)), d(b.get(5))));
                List<String> hits = new ArrayList<>();
                for (JsonNode h : m.get("hits")) hits.add(h.get(0).asInt() + " " + h.get(1).asString());
                markets.add(new Market(m.get("market").asString(), bars, hits, m.get("ind")));
                if (btKeys == null) { btKeys = new ArrayList<>(); for (JsonNode k : m.get("keys")) btKeys.add(k.asString()); }
            }
        }
    }

    /** bt writes numbers with String(x) = shortest round-trip form, so parsing gives the exact same double. */
    static double d(JsonNode n) { return Double.parseDouble(n.asString()); }

    static List<String> detectAll(SignalContext x) {
        List<String> out = new ArrayList<>();
        for (int i = 1; i < x.size(); i++) for (Signals.Signal s : Signals.ALL) if (s.at(x, i)) out.add(i + " " + s.key());
        return out;
    }

    @Test void sameSignalSetAndOrderAsBt() {
        assertThat(Signals.ALL.stream().map(Signals.Signal::key).toList()).isEqualTo(btKeys);
        assertThat(btKeys).hasSize(34);
    }

    @Test void everyDetectionMatchesBtExactly() {
        int total = 0;
        java.util.Set<String> seen = new java.util.HashSet<>();
        for (Market m : markets) {
            List<String> java = detectAll(new SignalContext(m.name(), m.bars()));
            assertThat(java).as(m.name()).isEqualTo(m.hits());
            total += java.size();
            for (String h : java) seen.add(h.substring(h.indexOf(' ') + 1));
        }
        assertThat(total).isGreaterThan(8000);
        assertThat(seen).hasSize(34); // every signal exercised
    }

    @Test void indicatorValuesAreBitIdentical() {
        for (Market m : markets) {
            SignalContext x = new SignalContext(m.name(), m.bars());
            same(m, "avgValue24h", x.avgValue24h);
            same(m, "rsi14", x.rsi14);
            same(m, "adx", x.adx);
        }
    }

    static void same(Market m, String name, double[] java) {
        JsonNode bt = m.ind().get(name);
        assertThat(java.length).isEqualTo(bt.size());
        for (int i = 0; i < java.length; i++) {
            JsonNode v = bt.get(i);
            if (v.isNull()) assertThat(Double.isNaN(java[i])).as("%s %s[%d] should be empty", m.name(), name, i).isTrue();
            else assertThat(java[i]).as("%s %s[%d]", m.name(), name, i).isEqualTo(Double.parseDouble(v.asString()));
        }
    }

    /** Judging bar i from a series cut right after i must equal judging it with the whole series (no future bars used). */
    @Test void noLookahead() {
        int checks = 0, fired = 0;
        for (Market m : markets) {
            SignalContext full = new SignalContext(m.name(), m.bars());
            int n = m.bars().size();
            for (int k = 0; k < 150; k++) {
                int cut = 30 + (int) (((k * 7919L) % 1000) / 1000.0 * (n - 31));
                SignalContext part = new SignalContext(m.name(), m.bars().subList(0, cut));
                int i = cut - 1;
                for (Signals.Signal s : Signals.ALL) {
                    boolean a = s.at(full, i), b = s.at(part, i);
                    assertThat(b).as("%s bar %d %s", m.name(), i, s.key()).isEqualTo(a);
                    if (a) fired++;
                    checks++;
                }
                assertThat(Double.doubleToLongBits(part.rsi14[i])).isEqualTo(Double.doubleToLongBits(full.rsi14[i]));
                assertThat(Double.doubleToLongBits(part.macdSig[i])).isEqualTo(Double.doubleToLongBits(full.macdSig[i]));
                assertThat(Double.doubleToLongBits(part.spanB[i])).isEqualTo(Double.doubleToLongBits(full.spanB[i]));
            }
        }
        assertThat(checks).isEqualTo(5 * 150 * 34);
        assertThat(fired).isPositive();
    }
}
