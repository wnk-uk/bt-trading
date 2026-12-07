package arena.investor;

import arena.technique.Tech;
import arena.technique.TechniqueStats;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.InputStream;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.zip.GZIPInputStream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Fixture choose-bt.json.gz is produced by bt (arena/tools/choose-fixture.mts): bt's first-generation investors, its random
 * generator, and bt choose results for every investor at 16 hours over the weekly stats of techniques-bt.json.gz.
 */
class TechniqueChooserTest {
    static JsonNode fx;
    static TechniqueChooser chooser;
    static final List<Judgment> investors = new ArrayList<>();

    static JsonNode gz(String name) throws Exception {
        try (InputStream in = new GZIPInputStream(TechniqueChooserTest.class.getResourceAsStream(name))) { return JsonMapper.builder().build().readTree(in); }
    }

    @BeforeAll static void load() throws Exception {
        fx = gz("/choose-bt.json.gz");
        JsonNode tech = gz("/techniques-bt.json.gz");
        Map<String, List<TechniqueStats.Week>> weekly = new HashMap<>();
        for (JsonNode s : tech.get("stats")) {
            List<TechniqueStats.Week> ws = new ArrayList<>();
            for (JsonNode w : s.get("weekly")) ws.add(new TechniqueStats.Week(w.get(0).asLong(), w.get(1).asInt(), w.get(2).asInt(), Double.parseDouble(w.get(3).asString())));
            weekly.put(s.get("key").asString(), ws);
        }
        TechniqueStats.Agg none = new TechniqueStats.Agg(0, null, null, null);
        List<TechniqueStats.Stat> stats = new ArrayList<>();
        for (Tech t : Tech.CATALOG) stats.add(new TechniqueStats.Stat(t, none, none, none, weekly.get(t.key())));
        chooser = new TechniqueChooser(stats);
        for (JsonNode j : fx.get("investors")) investors.add(judgment(j));
    }

    static Judgment judgment(JsonNode j) {
        return Judgment.of(d -> j.get(d) == null ? null : j.get(d).isNumber() ? (Object) j.get(d).asInt() : j.get(d).asString());   // bt has no arena dimensions
    }

    static Instant hour(String key) { return Instant.parse(key.replace(":00Z", ":00:00Z")); }

    static List<String> rows(List<TechniqueChooser.Choice> out) {
        return out.stream().map(c -> c.k() + " " + c.n() + " " + c.win() + " " + c.mean()).toList();
    }
    static List<String> rows(JsonNode out) {
        List<String> r = new ArrayList<>();
        for (JsonNode c : out) r.add(c.get(0).asInt() + " " + Double.parseDouble(c.get(1).asString()) + " " + Double.parseDouble(c.get(2).asString()) + " " + Double.parseDouble(c.get(3).asString()));
        return r;
    }

    @Test void dimensionsMatchBt() {
        List<String> bt = new ArrayList<>();
        for (JsonNode d : fx.get("dims")) bt.add(d.asString());
        List<String> dims = new ArrayList<>(Judgment.SPACE.keySet());
        assertThat(dims.subList(0, Judgment.BT_DIMS)).isEqualTo(bt);                 // bt's dimensions first, in bt order
        assertThat(dims.subList(Judgment.BT_DIMS, dims.size())).containsExactly("entry", "trail");   // arena's minute-bar dimensions
        assertThat(Judgment.SPACE.values().stream().limit(Judgment.BT_DIMS).mapToLong(List::size).reduce(1, (a, b) -> a * b)).isEqualTo(2_654_208L);
    }

    @Test void randomGeneratorMatchesBt() {
        for (JsonNode s : fx.get("rng")) {
            Population.Rng r = new Population.Rng(s.get("seed").asInt());
            for (JsonNode v : s.get("values")) assertThat(r.next()).isEqualTo(Double.parseDouble(v.asString()));
        }
    }

    /** bt seeded its live investors with gen0; the Java gen0 gives the same 204 judgments in the same order. */
    @Test void firstGenerationMatchesBtInvestors() {
        List<String> java = Population.gen0().stream().map(Judgment::key).toList();
        assertThat(java).hasSize(Population.SIZE).doesNotHaveDuplicates();
        assertThat(java).isEqualTo(investors.stream().map(Judgment::key).toList());
        assertThat(investors.get(0).key()).isEqualTo("metric=mean|window=90|minTrades=30|exit=tpsl|btc=bull|topK=3|every=1|recency=flat|stable=yes|memory=no"
                + "|liq=any|pumped=avoid|hours=day|btcTrend=notDown|confirm=yes|slots=10|pause=no");
    }

    @Test void mutateChangesExactlyOneDimension() {
        Population.Rng r = new Population.Rng(7);
        for (Judgment j : investors) {
            Judgment m = Population.mutate(j, r);
            long changed = j.values().keySet().stream().filter(d -> !j.values().get(d).equals(m.values().get(d))).count();
            assertThat(changed).isEqualTo(1);
        }
    }

    @Test void everyChoiceMatchesBtBitForBit() {
        int nonEmpty = 0, excluded = 0;
        for (JsonNode c : fx.get("cases")) {
            Judgment j = investors.get(c.get("inv").asInt());
            Set<String> exclude = new HashSet<>();
            for (JsonNode k : c.get("exclude")) exclude.add(k.asString());
            List<TechniqueChooser.Choice> out = chooser.choose(j, hour(c.get("date").asString()), exclude);
            assertThat(rows(out)).as(c.get("inv").asInt() + " " + c.get("date").asString() + " " + exclude).isEqualTo(rows(c.get("out")));
            if (!out.isEmpty()) nonEmpty++;
            if (!exclude.isEmpty()) excluded++;
        }
        assertThat(nonEmpty).isEqualTo(3023);
        assertThat(excluded).isEqualTo(928);
    }

    /** A wide pick ranks every eligible technique: the whole order (incl. ties kept in catalog order) equals bt. */
    @Test void wideRankingMatchesBt() {
        JsonNode w = fx.get("wide").get("judgment"); // bt passes topK 100000, outside the choices: rank with topK as an argument
        Judgment j = Judgment.of(d -> d.equals("topK") ? (Object) 1 : w.get(d) == null ? null : w.get(d).isNumber() ? (Object) w.get(d).asInt() : w.get(d).asString());
        for (JsonNode r : fx.get("wide").get("results"))
            assertThat(rows(chooser.choose(j, hour(r.get("date").asString()), Set.of(), 100_000))).isEqualTo(rows(r.get("out")));
    }

    /** Stats of weeks from the hour's week on are never read: adding them does not change any choice. */
    @Test void ignoresTradesClosedInOrAfterTheCurrentWeek() {
        Instant date = hour(fx.get("cases").get(0).get("date").asString());
        long week = (long) Math.floor(date.getEpochSecond() * 1000L / 86_400_000d / 7);
        List<TechniqueStats.Stat> base = new ArrayList<>(), noisy = new ArrayList<>();
        TechniqueStats.Agg none = new TechniqueStats.Agg(0, null, null, null);
        for (int k = 0; k < chooser.size(); k++) {
            Tech t = chooser.tech(k);
            List<TechniqueStats.Week> past = new ArrayList<>(), all = new ArrayList<>();
            for (long w = week - 20; w < week; w++) { var x = new TechniqueStats.Week(w, 40 + k % 50, 20 + k % 17, 0.001 * (k % 13 - 6)); past.add(x); all.add(x); }
            all.add(new TechniqueStats.Week(week, 500, 500, 100.0));       // a huge win in the current week
            all.add(new TechniqueStats.Week(week + 3, 900, 0, -90.0));
            base.add(new TechniqueStats.Stat(t, none, none, none, past));
            noisy.add(new TechniqueStats.Stat(t, none, none, none, all));
        }
        TechniqueChooser a = new TechniqueChooser(base), b = new TechniqueChooser(noisy);
        for (Judgment j : investors) assertThat(rows(b.choose(j, date, Set.of()))).isEqualTo(rows(a.choose(j, date, Set.of())));
    }
}
