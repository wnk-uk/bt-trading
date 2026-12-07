package arena.investor;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;

import static org.assertj.core.api.Assertions.assertThat;

/** Price decisions on one bar: stops before targets, gaps at the open, the trailing stop and delayed entries. */
class PriceRulesTest {
    static BigDecimal d(String v) { return new BigDecimal(v); }
    static PriceRules.Bar bar(String o, String h, String l) { return new PriceRules.Bar(d(o), d(h), d(l)); }
    static final BigDecimal TP = d("110"), SL = d("92"), BASE = d("100");

    @Test void stopsAndTargets() {
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("100", "105", "95"), true)).isNull();
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("100", "111", "91"), true))       // both inside one bar: stop first
                .isEqualTo(new PriceRules.Exit(SL, false, PriceRules.STOP));
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("100", "111", "95"), true)).isEqualTo(new PriceRules.Exit(TP, true, PriceRules.TARGET));
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("90", "95", "89"), true))         // gap down: stop at the open
                .isEqualTo(new PriceRules.Exit(d("90"), false, PriceRules.STOP));
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("115", "116", "114"), true))      // gap up: still the limit at the target
                .isEqualTo(new PriceRules.Exit(TP, true, PriceRules.TARGET));
        assertThat(PriceRules.exit(TP, SL, false, BASE, BASE, bar("90", "95", "93"), false))        // the buy's own bar: no gap, levels only
                .isNull();
        assertThat(PriceRules.exit(null, null, false, BASE, BASE, bar("50", "200", "10"), true)).isNull();   // no levels, no trail
    }

    @Test void trailingStopStartsAtPlusThreeAndGivesBackThree() {
        // peak below +3%: no trailing level; a hold-type holding (no levels) is not sold
        assertThat(PriceRules.trailLevel(BASE, d("102.99"))).isNull();
        assertThat(PriceRules.exit(null, null, true, BASE, d("102.99"), bar("100", "101", "95"), true)).isNull();
        // peak 110 → level 106.70
        assertThat(PriceRules.trailLevel(BASE, d("110"))).isEqualByComparingTo("106.70");
        assertThat(PriceRules.exit(null, null, true, BASE, d("110"), bar("108", "109", "107"), true)).isNull();
        assertThat(PriceRules.exit(null, null, true, BASE, d("110"), bar("108", "109", "106"), true))
                .isEqualTo(new PriceRules.Exit(d("106.70"), false, PriceRules.TRAIL));
        assertThat(PriceRules.exit(null, null, true, BASE, d("110"), bar("105", "106", "104"), true))    // gap through the level: at the open
                .isEqualTo(new PriceRules.Exit(d("105"), false, PriceRules.TRAIL));
        // with take-profit / stop-loss levels the higher stop decides; a target above still sells at the target
        PriceRules.Exit x = PriceRules.exit(d("120"), SL, true, BASE, d("110"), bar("108", "109", "100"), true);
        assertThat(x.price()).isEqualByComparingTo("106.70");
        assertThat(x.reason()).isEqualTo(PriceRules.TRAIL);
        assertThat(PriceRules.exit(d("120"), SL, true, BASE, d("110"), bar("91", "95", "90"), true).reason()).isEqualTo(PriceRules.STOP);
        assertThat(PriceRules.exit(d("108"), SL, true, BASE, d("110"), bar("107", "108.5", "106.9"), true)).isEqualTo(new PriceRules.Exit(d("108"), true, PriceRules.TARGET));
        // trail = no ignores the peak
        assertThat(PriceRules.exit(null, null, false, BASE, d("110"), bar("100", "101", "99"), true)).isNull();
    }

    @Test void delayedEntries() {
        assertThat(PriceRules.trigger("dip", BASE)).isEqualByComparingTo("99");
        assertThat(PriceRules.trigger("breakout", BASE)).isEqualByComparingTo("100.5");
        BigDecimal dip = d("99"), up = d("100.5");
        assertThat(PriceRules.entry("dip", dip, bar("100", "101", "99.5"))).isNull();
        assertThat(PriceRules.entry("dip", dip, bar("100", "101", "98"))).isEqualTo(new PriceRules.Fill(dip, true));       // limit at the trigger
        assertThat(PriceRules.entry("dip", dip, bar("97", "98", "96"))).isEqualTo(new PriceRules.Fill(d("97"), true));    // opened below: at the open
        assertThat(PriceRules.entry("breakout", up, bar("100", "100.4", "99"))).isNull();
        assertThat(PriceRules.entry("breakout", up, bar("100", "101", "99"))).isEqualTo(new PriceRules.Fill(up, false));  // market buy with slippage
        assertThat(PriceRules.entry("breakout", up, bar("102", "103", "101"))).isEqualTo(new PriceRules.Fill(d("102"), false));
        assertThat(PriceRules.entry("dip", dip, PriceRules.Bar.of(d("98.5")))).isEqualTo(new PriceRules.Fill(d("98.5"), true));   // a live price
    }
}
