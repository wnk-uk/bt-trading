package arena.trading;

import java.math.BigDecimal;

/** Outcome of an order. {@code duplicate} = the idempotency key was already processed; the stored result is returned. */
public record OrderResult(long orderId, String status, String rejectReason, BigDecimal fillPrice, BigDecimal qty,
                          BigDecimal grossKrw, BigDecimal feeKrw, boolean duplicate) {
    public boolean filled() { return "FILLED".equals(status); }
}
