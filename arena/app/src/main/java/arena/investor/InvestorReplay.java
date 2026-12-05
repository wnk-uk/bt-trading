package arena.investor;

import arena.common.ReplayClock;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;

/**
 * Historical replay of the investors over stored hourly bars. For each hour H: the clock moves to H + 1 h (bar H closed),
 * price exits are checked on bar H, then the close of bar H trades at the next bar's open (the price right after the close;
 * the last close if the market has no next bar). Signals and decisions read bars ≤ H only. Same inputs → same ledger.
 */
public final class InvestorReplay {
    private InvestorReplay() {}

    public record Summary(int closes, int picks, int sells, int buys, int priceExits, int rejected, int missed) {}

    public static Summary run(InvestorEngine engine, ReplayClock clock, long session, Map<String, MarketSnapshot.Market> markets,
                              TechniqueChooser chooser, Instant from, Instant to) {
        return run(engine, clock, session, markets, chooser, from, to, Decider.DIRECT);
    }

    /** Replays closes of bars from `from` (inclusive) to `to` (exclusive), whole hours, decisions by `decider`. */
    public static Summary run(InvestorEngine engine, ReplayClock clock, long session, Map<String, MarketSnapshot.Market> markets,
                              TechniqueChooser chooser, Instant from, Instant to, Decider decider) {
        int closes = 0, picks = 0, sells = 0, buys = 0, exits = 0, rejected = 0, missed = 0;
        for (Instant h = from; h.isBefore(to); h = h.plusSeconds(3600)) {
            long bar = h.getEpochSecond(), next = bar + 3600;
            clock.advanceTo(Instant.ofEpochSecond(next));
            exits += engine.priceExits(session, bar, markets);
            Map<String, Double> price = new HashMap<>();
            markets.forEach((m, d) -> {
                int i = d.indexAt(next);
                if (i >= 0 && d.x.time[i] == next) price.put(m, d.x.o[i]);
                else if (i >= 0) price.put(m, d.x.c[i]);
            });
            InvestorEngine.CloseResult r = engine.close(session, new MarketSnapshot(bar, markets, price, null), chooser, decider);
            if (!r.done()) continue;
            closes++;
            picks += r.picks();
            sells += r.sells();
            buys += r.buys();
            rejected += r.rejected();
            missed += r.missed();
        }
        return new Summary(closes, picks, sells, buys, exits, rejected, missed);
    }
}
