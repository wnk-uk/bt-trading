package arena.investor;

import java.math.BigDecimal;
import java.time.Duration;

/**
 * Price-driven decisions between closes on one bar — a stored 1-minute bar, an hourly bar in replay, or a live price as a
 * bar of one price (2026-12-08). Pure. Stops are checked before targets (we cannot see the order inside a bar), and a level
 * already passed at the bar's open fills at the open, except a take-profit, which is a limit order at the target.
 */
public final class PriceRules {
    /** Judgment.entry: dip = limit buy 1% below the close-time price; breakout = buy once 0.5% above it. */
    public static final BigDecimal DIP = new BigDecimal("0.01"), BREAKOUT = new BigDecimal("0.005");
    /** A delayed entry not filled within this time after the close is dropped (before the next hourly close). */
    public static final Duration ENTRY_WINDOW = Duration.ofMinutes(50);
    /** Judgment.trail: active once the price reached +3% over the buy price; then sells 3% below the highest price since. */
    public static final BigDecimal TRAIL_ON = new BigDecimal("0.03"), TRAIL_GIVE = new BigDecimal("0.03");
    public static final String STOP = "손절선 도달 (손절)", TARGET = "목표 이익 도달 (익절)", TRAIL = "이익 지키기 (고점 −3%)";

    private PriceRules() {}

    public record Bar(BigDecimal open, BigDecimal high, BigDecimal low) {
        public static Bar of(BigDecimal price) { return new Bar(price, price, price); }
    }
    /** Sell at `price`; limit = a take-profit at the target, filled without slippage. */
    public record Exit(BigDecimal price, boolean limit, String reason) {}
    /** Buy at `price` (pre-slippage quote); limit = the dip's limit order, filled without slippage. */
    public record Fill(BigDecimal price, boolean limit) {}

    /** Trigger price of a delayed entry from the close-time price. */
    public static BigDecimal trigger(String entry, BigDecimal quote) {
        return switch (entry) {
            case "dip" -> quote.multiply(BigDecimal.ONE.subtract(DIP));
            case "breakout" -> quote.multiply(BigDecimal.ONE.add(BREAKOUT));
            default -> throw new IllegalArgumentException("not a delayed entry: " + entry);
        };
    }

    /** Trailing stop level, or null while the highest price since the buy is below +TRAIL_ON. */
    public static BigDecimal trailLevel(BigDecimal base, BigDecimal peak) {
        if (peak.compareTo(base.multiply(BigDecimal.ONE.add(TRAIL_ON))) < 0) return null;
        return peak.multiply(BigDecimal.ONE.subtract(TRAIL_GIVE));
    }

    /**
     * Exit on one bar, or null. tp / sl may be null (no price levels); trail = the investor protects profits; peak = highest
     * price before this bar (at least the buy price); gap = the bar opened after the buy (false for the buy's own bar).
     */
    public static Exit exit(BigDecimal tp, BigDecimal sl, boolean trail, BigDecimal base, BigDecimal peak, Bar b, boolean gap) {
        BigDecimal tl = trail ? trailLevel(base, peak) : null;
        BigDecimal stop = sl == null ? tl : tl == null ? sl : sl.max(tl);
        String stopReason = tl != null && (sl == null || tl.compareTo(sl) >= 0) ? TRAIL : STOP;
        if (gap && stop != null && b.open().compareTo(stop) <= 0)
            return new Exit(b.open(), false, sl != null && b.open().compareTo(sl) <= 0 ? STOP : stopReason);
        if (gap && tp != null && b.open().compareTo(tp) >= 0) return new Exit(tp, true, TARGET);
        if (stop != null && b.low().compareTo(stop) <= 0) return new Exit(stop, false, stopReason);
        if (tp != null && b.high().compareTo(tp) >= 0) return new Exit(tp, true, TARGET);
        return null;
    }

    /** Fill of a delayed entry on one bar after it was placed, or null. */
    public static Fill entry(String entry, BigDecimal trigger, Bar b) {
        return switch (entry) {
            case "dip" -> b.open().compareTo(trigger) <= 0 ? new Fill(b.open(), true) : b.low().compareTo(trigger) <= 0 ? new Fill(trigger, true) : null;
            case "breakout" -> b.open().compareTo(trigger) >= 0 ? new Fill(b.open(), false) : b.high().compareTo(trigger) >= 0 ? new Fill(trigger, false) : null;
            default -> throw new IllegalArgumentException("not a delayed entry: " + entry);
        };
    }
}
