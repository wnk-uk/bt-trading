package arena.trading;

import java.math.BigDecimal;
import java.time.Instant;

/** Observed market price used for a fill. {@code value24h} drives slippage. */
public record Quote(String market, BigDecimal price, Instant time, BigDecimal value24h) { }
