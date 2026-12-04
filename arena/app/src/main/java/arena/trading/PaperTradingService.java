package arena.trading;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.Instant;

/**
 * Paper execution: validates, fills at quote ± slippage, and writes order, fill, ledger, position and cash
 * in one transaction. The agent's portfolio row is locked first, so one agent's orders are serialized and
 * a repeated idempotency key returns the stored result instead of filling again. No real order path exists.
 */
@Service
public class PaperTradingService {
    private static final int S = CostModel.SCALE;
    private final TradingMapper db;
    private final CostModel cost;
    private final Clock clock;

    public PaperTradingService(TradingMapper db, CostModel cost, Clock clock) {
        this.db = db;
        this.cost = cost;
        this.clock = clock;
    }

    /** Creates a session and gives every agent the same starting cash (recorded as an INITIAL ledger entry). */
    @Transactional
    public long openSession(String kind, String name, BigDecimal initialKrw, int agents, long seed) {
        Instant now = clock.instant();
        BigDecimal cash = initialKrw.setScale(S, RoundingMode.UNNECESSARY);
        long id = db.insertSession(kind, name, now, cash, seed);
        for (int a = 0; a < agents; a++) {
            db.insertPortfolio(id, a, cash, now);
            db.insertLedger(id, a, null, "KRW", cash, "INITIAL", now);
        }
        return id;
    }

    @Transactional
    public OrderResult place(OrderRequest r, Quote q) {
        BigDecimal cash = db.lockCash(r.sessionId(), r.agentId());
        if (cash == null) throw new IllegalArgumentException("unknown agent " + r.agentId() + " in session " + r.sessionId());
        String key = r.idempotencyKey();
        OrderResult prev = db.findByKey(key);
        if (prev != null) return prev;

        Instant now = clock.instant();
        String reason = validate(r, q, cash, now);
        if (reason != null) return reject(r, key, reason, now);
        BigDecimal slip = r.slippage() != null ? r.slippage() : cost.slippage(q.value24h());
        BigDecimal held = nz(db.positionQty(r.sessionId(), r.agentId(), r.market()));
        BigDecimal basis = nz(db.positionCost(r.sessionId(), r.agentId(), r.market()));
        BigDecimal price, qty, gross, fee, newCash, newQty, newCost;
        if (r.side() == Side.BUY) {
            BigDecimal spend = r.krwAmount().setScale(S, RoundingMode.DOWN);
            price = cost.buyPrice(q.price(), slip);
            fee = cost.fee(spend.divide(BigDecimal.ONE.add(cost.feeRate()), S, RoundingMode.DOWN));
            gross = spend.subtract(fee);
            qty = gross.divide(price, S, RoundingMode.DOWN);
            if (qty.signum() <= 0) return reject(r, key, "quantity rounds to zero", now);
            newCash = cash.subtract(spend);
            newQty = held.add(qty);
            newCost = basis.add(spend);
        } else {
            qty = r.qty().setScale(S, RoundingMode.DOWN);
            price = cost.sellPrice(q.price(), slip);
            gross = qty.multiply(price).setScale(S, RoundingMode.DOWN);
            fee = cost.fee(gross);
            newCash = cash.add(gross).subtract(fee);
            newQty = held.subtract(qty);
            newCost = newQty.signum() == 0 ? BigDecimal.ZERO.setScale(S)
                    : basis.multiply(newQty).divide(held, S, RoundingMode.HALF_EVEN);
        }
        long id = db.insertOrder(r, key, "FILLED", null, now);
        db.insertFill(id, q, slip, price, qty, gross, fee, now);
        BigDecimal krwTrade = r.side() == Side.BUY ? gross.negate() : gross;
        db.insertLedger(r.sessionId(), r.agentId(), id, "KRW", krwTrade, "TRADE", now);
        db.insertLedger(r.sessionId(), r.agentId(), id, "KRW", fee.negate(), "FEE", now);
        db.insertLedger(r.sessionId(), r.agentId(), id, r.market(), r.side() == Side.BUY ? qty : qty.negate(), "TRADE", now);
        db.updateCash(r.sessionId(), r.agentId(), newCash, now);
        db.upsertPosition(r.sessionId(), r.agentId(), r.market(), newQty, newCost);
        return new OrderResult(id, "FILLED", null, price, qty, gross, fee, false);
    }

    private String validate(OrderRequest r, Quote q, BigDecimal cash, Instant now) {
        if (!r.market().equals(q.market())) return "quote market mismatch";
        if (q.price() == null || q.price().signum() <= 0) return "invalid quote price";
        if (q.time().isBefore(r.decisionTime())) return "quote older than decision (would use pre-decision price)";
        if (q.time().isBefore(now.minus(cost.maxQuoteAge()))) return "stale quote";
        if (q.time().isAfter(now)) return "quote from the future";
        if (r.side() == Side.BUY) {
            if (r.krwAmount() == null || r.krwAmount().signum() <= 0) return "nonpositive amount";
            if (r.krwAmount().compareTo(cost.minOrderKrw()) < 0) return "below minimum order";
            if (r.krwAmount().compareTo(cash) > 0) return "insufficient cash";
        } else {
            if (r.qty() == null || r.qty().signum() <= 0) return "nonpositive quantity";
            BigDecimal held = nz(db.positionQty(r.sessionId(), r.agentId(), r.market()));
            if (r.qty().compareTo(held) > 0) return "exceeds held quantity";
            if (r.qty().multiply(q.price()).compareTo(cost.minOrderKrw()) < 0 && r.qty().compareTo(held) < 0) return "below minimum order";
        }
        return null;
    }

    private OrderResult reject(OrderRequest r, String key, String reason, Instant now) {
        long id = db.insertOrder(r, key, "REJECTED", reason, now);
        return new OrderResult(id, "REJECTED", reason, null, null, null, null, false);
    }

    private static BigDecimal nz(BigDecimal x) { return x == null ? BigDecimal.ZERO.setScale(S) : x; }
}
