package arena.trading;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Duration;

/**
 * Fees, slippage and rounding — single source of truth (ported from bt lib/strategy.mts).
 * Rounding is always against the investor: fees round UP, received quantities/proceeds round DOWN.
 */
@ConfigurationProperties("arena.trading")
public record CostModel(BigDecimal feeRate, BigDecimal minOrderKrw, Duration maxQuoteAge) {
    public static final int SCALE = 8;

    static final BigDecimal TIER1_VALUE = new BigDecimal("20000000000"); // 24h traded value >= 200억 KRW
    static final BigDecimal TIER2_VALUE = new BigDecimal("500000000");   // >= 5억 KRW
    static final BigDecimal SLIP1 = new BigDecimal("0.001"), SLIP2 = new BigDecimal("0.003"), SLIP3 = new BigDecimal("0.005");

    /** One-way slippage by 24h traded KRW value. */
    public BigDecimal slippage(BigDecimal value24h) {
        if (value24h.compareTo(TIER1_VALUE) >= 0) return SLIP1;
        if (value24h.compareTo(TIER2_VALUE) >= 0) return SLIP2;
        return SLIP3;
    }

    public BigDecimal fee(BigDecimal krw) { return krw.multiply(feeRate).setScale(SCALE, RoundingMode.UP); }

    public BigDecimal buyPrice(BigDecimal quote, BigDecimal slip) { return quote.multiply(BigDecimal.ONE.add(slip)).setScale(SCALE, RoundingMode.UP); }

    public BigDecimal sellPrice(BigDecimal quote, BigDecimal slip) { return quote.multiply(BigDecimal.ONE.subtract(slip)).setScale(SCALE, RoundingMode.DOWN); }
}
