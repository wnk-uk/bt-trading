package arena.investor;

import arena.technique.Tech;

import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * One investor's decisions at an hourly close (port of bt lib/live.mts hourClose, per investor): which techniques to use,
 * which holdings to sell, which signalled markets to buy and for how much. Pure functions of the inputs; decisions use
 * bt's double arithmetic, the caller turns them into BigDecimal orders. Order of a close: pick → sells → (execute sells)
 * → buys with the cash after those sells.
 */
public final class InvestorRules {
    public static final double CAPITAL = 1_000_000;
    public static final double MIN_ORDER = 5_000;
    public static final String BTC = "KRW-BTC";
    private static final Map<String, Tech> CATALOG = new HashMap<>();
    static { for (Tech t : Tech.CATALOG) CATALOG.put(t.key(), t); }

    private InvestorRules() {}

    /** Techniques in use since `from`, best first (technique keys). */
    public record Pick(Instant from, List<String> keys) {}
    /** An open position as the rules need it. entryBar = hour bar in which it was bought (epoch seconds). */
    public record Holding(long id, String market, String tech, Tech.Exit exit, long entryBar, double basePrice, double qty, double slip) {}
    /** Sell at quote × (1 − slip) (the holding's entry slip). */
    public record Sell(Holding holding, double quote, String reason) {}
    public record Candidate(String market, int rank, String tech, Tech.Exit exit, double adv) {}
    /** Buy `stake` KRW (incl. fee) at quote × (1 + slip); tp/sl prices from the pre-slip quote (null = no price exit). */
    public record Buy(String market, String tech, Tech.Exit exit, double stake, double quote, double slip, Double tpPx, Double slPx) {}

    /** bt: re-choose when there is no earlier pick or `every` days have passed; otherwise keep the earlier keys (known ones). */
    public static Pick pick(Judgment j, Pick prev, TechniqueChooser chooser, Instant tradeHour, Set<String> lost) {
        boolean due = prev == null || (tradeHour.toEpochMilli() - prev.from().toEpochMilli()) / 86_400_000d >= j.every();
        if (!due) return new Pick(prev.from(), prev.keys().stream().filter(CATALOG::containsKey).toList());
        return new Pick(tradeHour, chooser.choose(j, tradeHour, lost).stream().map(c -> chooser.key(c.k())).toList());
    }

    /** Markets signalled at the close by the picked techniques: technique rank first, then higher 24h value. */
    public static List<Candidate> candidates(Pick pick, MarketSnapshot s) {
        List<Candidate> out = new ArrayList<>();
        for (int rank = 0; rank < pick.keys().size(); rank++) {
            Tech t = CATALOG.get(pick.keys().get(rank));
            for (String m : s.signalsOn(t.signal(), t.bullOnly())) out.add(new Candidate(m, rank, t.key(), t.exit(), s.adv(m)));
        }
        out.sort((a, b) -> { double d = a.rank() - b.rank(); if (d == 0) d = b.adv() - a.adv(); return d > 0 ? 1 : d < 0 ? -1 : 0; });
        return out;
    }

    /** Close-time sells: delisted, hold time over, price-exit techniques after 72 h, close below the 20-bar average. */
    public static List<Sell> sells(List<Holding> open, MarketSnapshot s) {
        List<Sell> out = new ArrayList<>();
        for (Holding t : open) {
            if (!s.listed(t.market())) { // can no longer trade: close at the last stored hourly close
                Double c = s.lastClose(t.market());
                Long at = s.lastTime(t.market());
                out.add(new Sell(t, c != null ? c : t.basePrice(), "상장 폐지 — 마지막 1시간봉(" + (at != null ? hourKey(at) : "없음") + ") 종가로 정리"));
                continue;
            }
            Double p = s.price.get(t.market());
            if (s.market(t.market()) == null || p == null) continue;
            double held = (s.barTime - t.entryBar()) / 3600d;
            String reason = switch (t.exit()) {
                case Tech.Hold h -> held >= h.hours() ? h.hours() + "시간 보유 끝" : null;
                case Tech.TpSl x -> held >= Tech.TPSL_MAX_HOURS ? Tech.TPSL_MAX_HOURS + "시간 지나 정리" : null;
                case Tech.Ma20 m -> s.belowMa20(t.market()) ? "종가가 20시간선 아래" : null;
            };
            if (reason != null) out.add(new Sell(t, p, reason));
        }
        return out;
    }

    /**
     * Buys after this close's sells. cash = cash after the sells; held = holdings still open; sold = markets sold at this
     * close (not bought back the same hour); peak = highest recorded equity (at least CAPITAL).
     */
    public static List<Buy> buys(Judgment j, double cash, List<Holding> held, Set<String> sold, double peak,
                                 List<Candidate> cands, MarketSnapshot s, Instant tradeHour) {
        List<Buy> out = new ArrayList<>();
        double equity = cash;
        for (Holding t : held) { Double p = s.price.get(t.market()); equity += t.qty() * (p != null ? p : t.basePrice()); }
        int kstHour = tradeHour.atOffset(ZoneOffset.ofHours(9)).getHour();
        boolean day = kstHour >= 9 && kstHour < 21;
        if (j.hours().equals("day") && !day) return out;
        if (j.hours().equals("night") && day) return out;
        if (j.btcTrend().equals("notDown") && (s.market(BTC) != null ? s.ret24(BTC) : 0) <= Judgment.BTC_DROP) return out;
        if (j.pause().equals("yes") && equity / peak - 1 <= Judgment.PAUSE_DD) return out;
        Set<String> holding = new HashSet<>();
        for (Holding t : held) holding.add(t.market());
        int slots = j.slots() - held.size();
        for (Candidate c : cands) {
            if (slots <= 0) break;
            if (holding.contains(c.market()) || sold.contains(c.market())) continue;
            if (j.liq().equals("big") && c.adv() < Judgment.LIQ_BIG) continue;
            if (j.liq().equals("small") && c.adv() >= Judgment.LIQ_SMALL) continue;
            if (j.pumped().equals("avoid") && s.ret24(c.market()) > Judgment.PUMP_LIMIT) continue;
            if (j.confirm().equals("yes") && !s.confirmed(c.market(), c.tech().split("\\|")[0])) continue;
            Double p = s.price.get(c.market());
            if (p == null) continue;
            double stake = Math.min(cash, equity / j.slots());
            if (stake < MIN_ORDER) break;
            double slip = slipFor(c.adv());
            Double tp = c.exit() instanceof Tech.TpSl x ? p * (1 + x.tp()) : null;
            Double sl = c.exit() instanceof Tech.TpSl x ? p * (1 - x.sl()) : null;
            out.add(new Buy(c.market(), c.tech(), c.exit(), stake, p, slip, tp, sl));
            cash -= stake;
            slots--;
            holding.add(c.market());
        }
        return out;
    }

    /** bt memory: techniques whose realized P&L over the last MEMORY_DAYS is negative. `closed` = (tech, pnl) of trades closed since then. */
    public static Set<String> lost(List<Map.Entry<String, Double>> closed) {
        Map<String, Double> pnl = new HashMap<>();
        for (Map.Entry<String, Double> e : closed) pnl.merge(e.getKey(), e.getValue(), Double::sum);
        Set<String> out = new HashSet<>();
        pnl.forEach((k, v) -> { if (v < 0) out.add(k); });
        return out;
    }

    /** bt slipFor (same tiers as CostModel). */
    static double slipFor(double adv) { return adv >= 20_000_000_000d ? 0.001 : adv >= 500_000_000d ? 0.003 : 0.005; }

    static String hourKey(long epochSecond) { return Instant.ofEpochSecond(epochSecond).toString().substring(0, 13) + ":00Z"; }
}
