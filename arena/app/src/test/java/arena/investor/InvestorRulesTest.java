package arena.investor;

import arena.signal.SignalContext;
import arena.technique.Tech;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/** Buy filters and close-time sells of {@link InvestorRules} on small synthetic markets. */
class InvestorRulesTest {
    static final long BAR = Instant.parse("2026-12-04T05:00:00Z").getEpochSecond(); // trade hour 06:00 UTC = 15:00 KST (day)
    static final Instant DAY = Instant.ofEpochSecond(BAR + 3600), NIGHT = Instant.parse("2026-12-04T13:00:00Z"); // 22:00 KST

    /** 60 bars ending at BAR: flat at 100, then the last bar closes at `last`; 24h value `value` per bar. */
    static MarketSnapshot.Market market(String m, double last, double value) {
        List<SignalContext.Bar> bars = new ArrayList<>();
        for (int k = 59; k >= 0; k--) { double c = k == 0 ? last : 100; bars.add(new SignalContext.Bar(BAR - k * 3600L, 100, Math.max(100, c), Math.min(100, c), c, value)); }
        return new MarketSnapshot.Market(new SignalContext(m, bars), new Boolean[bars.size()]);
    }

    static MarketSnapshot snap(Map<String, MarketSnapshot.Market> markets, Set<String> listed) {
        Map<String, Double> price = new HashMap<>();
        markets.forEach((m, d) -> price.put(m, d.x.c[d.x.size() - 1]));
        return new MarketSnapshot(BAR, markets, price, listed);
    }

    static Judgment judgment(String dim, Object value) {
        Map<String, Object> v = Population.gen0().get(0).values();
        v.putAll(Map.of("hours", "all", "btcTrend", "any", "pause", "no", "liq", "any", "pumped", "ok", "confirm", "no", "slots", 3));
        if (dim != null) v.put(dim, value);
        return Judgment.of(v::get);
    }

    static InvestorRules.Candidate cand(String m, MarketSnapshot s) { return new InvestorRules.Candidate(m, 0, "ma20-cross|hold6h|any", new Tech.Hold(6), s.adv(m)); }
    static InvestorRules.Holding holding(long id, String m, Tech.Exit exit, long entryBar) { return new InvestorRules.Holding(id, m, "x", exit, entryBar, 100, 1000, 0.003); }

    final Map<String, MarketSnapshot.Market> markets = new HashMap<>(Map.of(
            "KRW-AAA", market("KRW-AAA", 100, 1e9),    // 24 bil/24h: big
            "KRW-BBB", market("KRW-BBB", 120, 1e8),    // +20% in 24 bars, 2.4 bil/24h: small
            "KRW-BTC", market("KRW-BTC", 96, 2e9)));   // −4% in 24 bars

    List<String> bought(Judgment j, double cash, List<InvestorRules.Holding> held, Set<String> sold, double peak, Instant hour) {
        MarketSnapshot s = snap(markets, null);
        return InvestorRules.buys(j, cash, held, sold, peak, List.of(cand("KRW-AAA", s), cand("KRW-BBB", s)), s, hour).stream().map(InvestorRules.Buy::market).toList();
    }

    @Test void buyFiltersFollowTheJudgment() {
        assertThat(bought(judgment(null, null), 1e6, List.of(), Set.of(), 1e6, DAY)).containsExactly("KRW-AAA", "KRW-BBB");
        assertThat(bought(judgment("hours", "day"), 1e6, List.of(), Set.of(), 1e6, NIGHT)).isEmpty();
        assertThat(bought(judgment("hours", "night"), 1e6, List.of(), Set.of(), 1e6, DAY)).isEmpty();
        assertThat(bought(judgment("hours", "night"), 1e6, List.of(), Set.of(), 1e6, NIGHT)).hasSize(2);
        assertThat(bought(judgment("btcTrend", "notDown"), 1e6, List.of(), Set.of(), 1e6, DAY)).isEmpty();      // BTC −4% ≤ −3%
        assertThat(bought(judgment("pause", "yes"), 1e6, List.of(), Set.of(), 1.12e6, DAY)).isEmpty();          // 10.7% below peak
        assertThat(bought(judgment("pause", "yes"), 1e6, List.of(), Set.of(), 1.1e6, DAY)).hasSize(2);           // 9.1% below
        assertThat(bought(judgment("liq", "big"), 1e6, List.of(), Set.of(), 1e6, DAY)).containsExactly("KRW-AAA");
        assertThat(bought(judgment("liq", "small"), 1e6, List.of(), Set.of(), 1e6, DAY)).containsExactly("KRW-BBB");
        assertThat(bought(judgment("pumped", "avoid"), 1e6, List.of(), Set.of(), 1e6, DAY)).containsExactly("KRW-AAA");
    }

    @Test void slotsCashAndSameCloseSells() {
        MarketSnapshot s = snap(markets, null);
        List<InvestorRules.Buy> b = InvestorRules.buys(judgment(null, null), 1e6, List.of(), Set.of(), 1e6, List.of(cand("KRW-AAA", s), cand("KRW-BBB", s)), s, DAY);
        assertThat(b.get(0).stake()).isEqualTo(1e6 / 3);                             // equity / slots
        assertThat(b.get(0).slip()).isEqualTo(0.001);                                 // 24 bil/24h ≥ 200억
        assertThat(b.get(1).slip()).isEqualTo(0.003);                                 // 2.4 bil/24h ≥ 5억
        // two holdings of three slots: one more buy; equity counts holdings at the current price
        List<InvestorRules.Holding> held = List.of(holding(1, "KRW-CCC", new Tech.Hold(6), BAR), holding(2, "KRW-DDD", new Tech.Hold(6), BAR));
        assertThat(bought(judgment(null, null), 300_000, held, Set.of(), 1e6, DAY)).containsExactly("KRW-AAA");
        // a holding of the market blocks it, so does a sell of it at this close
        assertThat(bought(judgment(null, null), 1e6, List.of(holding(1, "KRW-AAA", new Tech.Hold(6), BAR)), Set.of(), 1e6, DAY)).containsExactly("KRW-BBB");
        assertThat(bought(judgment(null, null), 1e6, List.of(), Set.of("KRW-AAA"), 1e6, DAY)).containsExactly("KRW-BBB");
        // below the minimum order nothing more is bought
        assertThat(bought(judgment(null, null), 4_999, List.of(), Set.of(), 1e6, DAY)).isEmpty();
    }

    @Test void closeSellsByExitRule() {
        MarketSnapshot s = snap(markets, Set.of("KRW-AAA", "KRW-BBB", "KRW-BTC"));
        List<InvestorRules.Holding> open = List.of(
                holding(1, "KRW-AAA", new Tech.Hold(6), BAR - 6 * 3600),     // 6 h since the entry bar: sell
                holding(2, "KRW-AAA", new Tech.Hold(6), BAR - 5 * 3600),     // 5 h: keep
                holding(3, "KRW-BBB", new Tech.TpSl(0.05, 0.03), BAR - 72 * 3600),
                holding(4, "KRW-BTC", new Tech.Ma20(), BAR - 3600),          // close 96 < 20-bar average
                holding(5, "KRW-AAA", new Tech.Ma20(), BAR - 3600),          // close = average: keep
                holding(6, "KRW-GONE", new Tech.Hold(48), BAR - 3600),       // delisted, no bars: base price
                holding(7, "KRW-AAA", new Tech.TpSl(0.05, 0.03), BAR - 71 * 3600));
        List<String> out = InvestorRules.sells(open, s).stream().map(x -> x.holding().id() + " " + x.quote() + " " + x.reason()).toList();
        assertThat(out).containsExactly("1 100.0 6시간 보유 끝", "3 120.0 72시간 지나 정리", "4 96.0 종가가 20시간선 아래", "6 100.0 상장 폐지 — 마지막 1시간봉(없음) 종가로 정리");
    }

    @Test void pickKeepsEarlierTechniquesUntilDue() {
        Judgment weekly = judgment("every", 7);
        InvestorRules.Pick prev = new InvestorRules.Pick(DAY.minusSeconds(6 * 86_400), List.of("ma20-cross|hold6h|any", "no-such|tech|any"));
        TechniqueChooser empty = new TechniqueChooser(List.of());
        assertThat(InvestorRules.pick(weekly, prev, empty, DAY, Set.of())).isEqualTo(new InvestorRules.Pick(prev.from(), List.of("ma20-cross|hold6h|any")));
        assertThat(InvestorRules.pick(weekly, new InvestorRules.Pick(DAY.minusSeconds(7 * 86_400), prev.keys()), empty, DAY, Set.of()).from()).isEqualTo(DAY);
    }
}
