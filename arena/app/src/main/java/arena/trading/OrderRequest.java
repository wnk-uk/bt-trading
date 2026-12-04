package arena.trading;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * Market order proposal. BUY uses {@code krwAmount} (total KRW incl. fee), SELL uses {@code qty}.
 * {@code decisionId} + {@code leg} make the idempotency key; resubmitting the same request never fills twice.
 * {@code slippage} null = by the quote's 24h value ({@link CostModel#slippage}); set = that rate (e.g. a position sold at
 * the rate fixed when it was bought, as bt does; zero = a resting limit order filled at its price).
 */
public record OrderRequest(long sessionId, int agentId, String decisionId, String leg, String market, Side side,
                           BigDecimal krwAmount, BigDecimal qty, Instant decisionTime, BigDecimal slippage) {
    public String idempotencyKey() { return sessionId + ":" + agentId + ":" + decisionId + ":" + leg; }

    public static OrderRequest buy(long session, int agent, String decisionId, String market, BigDecimal krw, Instant at) {
        return new OrderRequest(session, agent, decisionId, "buy", market, Side.BUY, krw, null, at, null);
    }

    public static OrderRequest sell(long session, int agent, String decisionId, String market, BigDecimal qty, Instant at) {
        return new OrderRequest(session, agent, decisionId, "sell", market, Side.SELL, null, qty, at, null);
    }

    public OrderRequest withSlippage(BigDecimal rate) {
        return new OrderRequest(sessionId, agentId, decisionId, leg, market, side, krwAmount, qty, decisionTime, rate);
    }
}
