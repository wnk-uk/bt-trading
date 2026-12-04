package arena.technique;

import arena.signal.Signals;

import java.util.ArrayList;
import java.util.List;

/**
 * A trading technique = buy signal + sell rule + BTC condition (ported from bt lib/investors.mts `Tech`).
 * Keys are identical to bt's techKey, e.g. {@code box-breakout|tp0.05sl0.03|any}.
 */
public record Tech(String signal, Exit exit, boolean bullOnly) {
    /** Sell rule. */
    public sealed interface Exit permits Hold, TpSl, Ma20 {}
    /** Sell at the next bar open once this many hours have passed since entry. */
    public record Hold(int hours) implements Exit {}
    /** Intrabar take-profit / stop-loss from the entry open, closed after {@link #TPSL_MAX_HOURS} at the latest. */
    public record TpSl(double tp, double sl) implements Exit {}
    /** Sell at the next bar open after a close below the 20-bar average. */
    public record Ma20() implements Exit {}

    public static final int TPSL_MAX_HOURS = 72;
    static final double[] TP = {0.02, 0.03, 0.05, 0.08, 0.12}, SL = {0.01, 0.02, 0.03, 0.05, 0.08};
    static final int[] HOLD = {3, 6, 12, 24, 48};

    /** All 31 sell rules in bt order: hold 3..48h, tp × sl, ma20. */
    public static final List<Exit> EXITS;
    /** 34 signals × 31 sell rules × 2 BTC conditions = 2,108 techniques, in bt CATALOG order. */
    public static final List<Tech> CATALOG;

    static {
        List<Exit> e = new ArrayList<>();
        for (int h : HOLD) e.add(new Hold(h));
        for (double tp : TP) for (double sl : SL) e.add(new TpSl(tp, sl));
        e.add(new Ma20());
        EXITS = List.copyOf(e);
        List<Tech> c = new ArrayList<>();
        for (Signals.Signal s : Signals.ALL) for (Exit x : EXITS) for (boolean bull : new boolean[]{true, false}) c.add(new Tech(s.key(), x, bull));
        CATALOG = List.copyOf(c);
    }

    public String key() {
        String e = switch (exit) {
            case Hold h -> "hold" + h.hours() + "h";
            case TpSl t -> "tp" + t.tp() + "sl" + t.sl();
            case Ma20 m -> "ma20";
        };
        return signal + "|" + e + "|" + (bullOnly ? "bull" : "any");
    }
}
