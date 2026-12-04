package arena.investor;

import arena.market.UpbitApi;
import arena.technique.Tech;
import arena.technique.TechniqueStats;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.File;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * One-off check of {@link InvestorRules} against real bt live closes: --verify-bt-close=file[,file] with files written by
 * arena/tools/close-fixture.mts (bt state right before a close + what bt did). Uses bt's technique stats from the file and
 * arena's stored hourly bars. Prices bt saw are known for markets it bought or sold at that close; others use the last
 * stored minute close before the close (else the hourly close), so stakes are compared with a tolerance, choices exactly.
 * Run with --spring.main.web-application-type=none.
 */
@Component
public class BtCloseCheck implements ApplicationRunner {
    private static final Logger log = LoggerFactory.getLogger(BtCloseCheck.class);
    private static final Map<String, Tech> CATALOG = new HashMap<>();
    static { for (Tech t : Tech.CATALOG) CATALOG.put(t.key(), t); }

    private final MarketLoader loader;
    private final JdbcTemplate db;
    private final UpbitApi upbit;

    public BtCloseCheck(MarketLoader loader, JdbcTemplate db, UpbitApi upbit) { this.loader = loader; this.db = db; this.upbit = upbit; }

    @Override
    public void run(ApplicationArguments args) throws Exception {
        if (!args.containsOption("verify-bt-close")) return;
        Set<String> listed = new HashSet<>(upbit.krwMarkets());
        for (String f : args.getOptionValues("verify-bt-close").get(0).split(",")) check(JsonMapper.builder().build().readTree(new File(f)), listed);
    }

    static Instant hour(String key) { return Instant.parse(key.replace(":00Z", ":00:00Z")); }
    static double d(JsonNode n) { return Double.parseDouble(n.asString()); }

    void check(JsonNode fx, Set<String> listed) {
        long t0 = System.currentTimeMillis();
        Instant bar = hour(fx.get("bar").asString()), tradeHour = hour(fx.get("tradeDate").asString()), at = Instant.parse(fx.get("at").asString());

        Map<String, List<TechniqueStats.Week>> weekly = new HashMap<>();
        for (JsonNode s : fx.get("stats")) {
            List<TechniqueStats.Week> ws = new ArrayList<>();
            for (JsonNode w : s.get("weekly")) ws.add(new TechniqueStats.Week(w.get(0).asLong(), w.get(1).asInt(), w.get(2).asInt(), d(w.get(3))));
            weekly.put(s.get("key").asString(), ws);
        }
        TechniqueStats.Agg none = new TechniqueStats.Agg(0, null, null, null);
        List<TechniqueStats.Stat> stats = new ArrayList<>();
        for (Tech t : Tech.CATALOG) stats.add(new TechniqueStats.Stat(t, none, none, none, weekly.getOrDefault(t.key(), List.of())));
        TechniqueChooser chooser = new TechniqueChooser(stats);

        Map<String, MarketSnapshot.Market> markets = loader.load(bar, m -> true);
        // prices: what bt used where known, else the last stored minute close before the close, else the hourly close
        Map<String, Double> price = new HashMap<>();
        Map<String, Double> known = new HashMap<>();
        for (JsonNode inv : fx.get("investors")) {
            for (JsonNode s : inv.get("sold")) if (!s.get("reason").asString().startsWith("상장 폐지")) known.put(s.get("market").asString(), d(s.get("quote")));
            for (JsonNode b : inv.get("bought")) known.put(b.get("market").asString(), d(b.get("quote")));
        }
        db.query("""
                select distinct on (market) market, close from candle_1m
                where open_time < ? and open_time >= ? order by market, open_time desc""",
                rs -> { price.put(rs.getString(1), rs.getDouble(2)); }, Timestamp.from(at), Timestamp.from(at.minusSeconds(600)));
        int minute = price.size();
        for (Map.Entry<String, MarketSnapshot.Market> e : markets.entrySet()) {
            if (!listed.contains(e.getKey())) { price.remove(e.getKey()); continue; }
            price.putIfAbsent(e.getKey(), e.getValue().x.c[e.getValue().x.size() - 1]);
        }
        price.putAll(known);
        MarketSnapshot snap = new MarketSnapshot(bar.getEpochSecond(), markets, price, listed);

        int pickOk = 0, pickBad = 0, sellOk = 0, sellBad = 0, buyOk = 0, buyBad = 0, freshJava = 0;
        double maxStakeDiff = 0;
        List<String> problems = new ArrayList<>();
        for (JsonNode inv : fx.get("investors")) {
            int id = inv.get("id").asInt();
            JsonNode jj = inv.get("judgment");
            Judgment j = Judgment.of(dim -> jj.get(dim).isNumber() ? (Object) jj.get(dim).asInt() : jj.get(dim).asString());
            InvestorRules.Pick prev = null;
            if (!inv.get("prevPick").isNull()) {
                List<String> keys = new ArrayList<>();
                for (JsonNode k : inv.get("prevPick").get("keys")) keys.add(k.asString());
                prev = new InvestorRules.Pick(hour(inv.get("prevPick").get("date").asString()), keys);
            }
            Set<String> lost = new HashSet<>();
            for (JsonNode k : inv.get("lost")) lost.add(k.asString());

            InvestorRules.Pick pick = InvestorRules.pick(j, prev, chooser, tradeHour, lost);
            List<String> btKeys = new ArrayList<>();
            JsonNode btPick = !inv.get("savedPick").isNull() ? inv.get("savedPick") : inv.get("prevPick").get("keys");
            for (JsonNode k : btPick) btKeys.add(k.asString());
            if (pick.from().equals(tradeHour)) freshJava++;
            if (pick.keys().equals(btKeys) && pick.from().equals(tradeHour) == !inv.get("savedPick").isNull()) pickOk++;
            else { pickBad++; problems.add("pick " + id + " java " + pick.keys() + " bt " + btKeys); }

            List<InvestorRules.Holding> open = new ArrayList<>();
            for (JsonNode t : inv.get("open"))
                open.add(new InvestorRules.Holding(t.get("id").asLong(), t.get("market").asString(), t.get("tech").asString(),
                        CATALOG.get(t.get("tech").asString()).exit(), hour(t.get("entryBar").asString()).getEpochSecond(),
                        d(t.get("basePrice")), d(t.get("qty")), t.get("slip").asDouble()));
            List<InvestorRules.Sell> sells = InvestorRules.sells(open, snap);
            Map<Long, String> btSold = new HashMap<>();
            for (JsonNode s : inv.get("sold")) btSold.put(s.get("id").asLong(), s.get("reason").asString());
            Map<Long, String> javaSold = new HashMap<>();
            for (InvestorRules.Sell s : sells) javaSold.put(s.holding().id(), s.reason());
            if (javaSold.equals(btSold)) sellOk += btSold.size(); else { sellBad++; problems.add("sell " + id + " java " + javaSold + " bt " + btSold); }

            Set<Long> soldIds = javaSold.keySet();
            List<InvestorRules.Holding> held = open.stream().filter(h -> !soldIds.contains(h.id())).toList();
            Set<String> soldMarkets = new HashSet<>();
            for (InvestorRules.Sell s : sells) soldMarkets.add(s.holding().market());
            List<InvestorRules.Buy> buys = InvestorRules.buys(j, d(inv.get("cashAfterSells")), held, soldMarkets, d(inv.get("peak")),
                    InvestorRules.candidates(pick, snap), snap, tradeHour);
            List<String> javaBuys = buys.stream().map(b -> b.market() + " " + b.tech()).toList();
            List<String> btBuys = new ArrayList<>();
            for (JsonNode b : inv.get("bought")) btBuys.add(b.get("market").asString() + " " + b.get("tech").asString());
            if (javaBuys.equals(btBuys)) {
                buyOk += btBuys.size();
                for (int k = 0; k < buys.size(); k++) {
                    JsonNode b = inv.get("bought").get(k);
                    maxStakeDiff = Math.max(maxStakeDiff, Math.abs(buys.get(k).stake() / d(b.get("stake")) - 1));
                    if (buys.get(k).slip() != b.get("slip").asDouble()) problems.add("slip " + id + " " + javaBuys.get(k));
                    if (!b.get("tp").isNull() && buys.get(k).tpPx() != d(b.get("tp"))) problems.add("tp " + id + " " + javaBuys.get(k) + " " + buys.get(k).tpPx() + " vs " + b.get("tp").asString());
                }
            } else { buyBad++; problems.add("buy " + id + " java " + javaBuys + " bt " + btBuys); }
        }
        log.info("bt close {} (at {}, stats {}): picks {} same / {} different (fresh java {}), close sells {} same / {} investors different, "
                        + "buys {} same / {} investors different, max stake difference {} %, prices: {} known from bt, {} from minute bars, {} s",
                fx.get("bar").asString(), at, fx.get("statsVersion").asString(), pickOk, pickBad, freshJava, sellOk, sellBad, buyOk, buyBad,
                String.format("%.4f", maxStakeDiff * 100), known.size(), minute, (System.currentTimeMillis() - t0) / 1000);
        problems.stream().limit(40).forEach(p -> log.warn("  {}", p));
    }
}
