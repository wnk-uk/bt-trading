package arena.market;

import java.math.BigDecimal;
import java.time.Instant;

/** One completed hourly bar. openTime = bar start (UTC). value = traded KRW. */
public record Candle(String market, Instant openTime, BigDecimal open, BigDecimal high, BigDecimal low,
                     BigDecimal close, BigDecimal volume, BigDecimal value) {}
