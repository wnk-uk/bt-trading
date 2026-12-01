package arena.trading;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * Market order proposal. BUY uses {@code krwAmount} (total KRW incl. fee), SELL uses {@code qty}.
 * {@code decisionId} + {@code leg} make the idempotency key; resubmitting the same request never fills twice.
 */
public record OrderRequest(long sessionId, int agentId, String decisionId, String leg, String market, Side side,
                           BigDecimal krwAmount, BigDecimal qty, Instant decisionTime) {
    public String idempotencyKey() { return sessionId + ":" + agentId + ":" + decisionId + ":" + leg; }

    public static OrderRequest buy(long session, int agent, String decisionId, String market, BigDecimal krw, Instant at) {
        return new OrderRequest(session, agent, decisionId, "buy", market, Side.BUY, krw, null, at);
    }

    public static OrderRequest sell(long session, int agent, String decisionId, String market, BigDecimal qty, Instant at) {
        return new OrderRequest(session, agent, decisionId, "sell", market, Side.SELL, null, qty, at);
    }
}
