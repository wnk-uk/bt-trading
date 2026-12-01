package arena.trading;

import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;

@Mapper
public interface TradingMapper {

    @Select("insert into simulation_session (kind, name, starts_at, initial_krw, seed) values (#{kind}, #{name}, #{startsAt}, #{initialKrw}, #{seed}) returning id")
    long insertSession(@Param("kind") String kind, @Param("name") String name, @Param("startsAt") Instant startsAt,
                       @Param("initialKrw") BigDecimal initialKrw, @Param("seed") long seed);

    @Insert("insert into portfolio (session_id, agent_id, cash, updated_at) values (#{s}, #{a}, #{cash}, #{at})")
    void insertPortfolio(@Param("s") long session, @Param("a") int agent, @Param("cash") BigDecimal cash, @Param("at") Instant at);

    /** Serializes all order processing of one agent. */
    @Select("select cash from portfolio where session_id = #{s} and agent_id = #{a} for update")
    BigDecimal lockCash(@Param("s") long session, @Param("a") int agent);

    @Update("update portfolio set cash = #{cash}, updated_at = #{at} where session_id = #{s} and agent_id = #{a}")
    void updateCash(@Param("s") long session, @Param("a") int agent, @Param("cash") BigDecimal cash, @Param("at") Instant at);

    @Select("select qty from position where session_id = #{s} and agent_id = #{a} and market = #{m}")
    BigDecimal positionQty(@Param("s") long session, @Param("a") int agent, @Param("m") String market);

    @Select("select cost from position where session_id = #{s} and agent_id = #{a} and market = #{m}")
    BigDecimal positionCost(@Param("s") long session, @Param("a") int agent, @Param("m") String market);

    @Insert("""
            insert into position (session_id, agent_id, market, qty, cost) values (#{s}, #{a}, #{m}, #{qty}, #{cost})
            on conflict (session_id, agent_id, market) do update set qty = excluded.qty, cost = excluded.cost""")
    void upsertPosition(@Param("s") long session, @Param("a") int agent, @Param("m") String market,
                        @Param("qty") BigDecimal qty, @Param("cost") BigDecimal cost);

    @Select("""
            select o.id as order_id, o.status, o.reject_reason, f.fill_price, f.qty, f.gross_krw, f.fee_krw, true as duplicate
            from trade_order o left join trade_fill f on f.order_id = o.id where o.idempotency_key = #{key}""")
    OrderResult findByKey(@Param("key") String key);

    @Select("""
            insert into trade_order (session_id, agent_id, idempotency_key, market, side, krw_amount, qty, decision_time, status, reject_reason, created_at)
            values (#{r.sessionId}, #{r.agentId}, #{key}, #{r.market}, #{r.side}, #{r.krwAmount}, #{r.qty}, #{r.decisionTime}, #{status}, #{reason}, #{at})
            returning id""")
    long insertOrder(@Param("r") OrderRequest r, @Param("key") String key, @Param("status") String status,
                     @Param("reason") String reason, @Param("at") Instant at);

    @Insert("""
            insert into trade_fill (order_id, quote_price, quote_time, slippage_rate, fill_price, qty, gross_krw, fee_krw, filled_at)
            values (#{o}, #{q.price}, #{q.time}, #{slip}, #{price}, #{qty}, #{gross}, #{fee}, #{at})""")
    void insertFill(@Param("o") long orderId, @Param("q") Quote q, @Param("slip") BigDecimal slip, @Param("price") BigDecimal price,
                    @Param("qty") BigDecimal qty, @Param("gross") BigDecimal gross, @Param("fee") BigDecimal fee, @Param("at") Instant at);

    @Insert("insert into ledger_entry (session_id, agent_id, order_id, asset, amount, kind, created_at) values (#{s}, #{a}, #{o}, #{asset}, #{amount}, #{kind}, #{at})")
    void insertLedger(@Param("s") long session, @Param("a") int agent, @Param("o") Long orderId, @Param("asset") String asset,
                      @Param("amount") BigDecimal amount, @Param("kind") String kind, @Param("at") Instant at);

    /** Rows where stored balances differ from the ledger sum (should always be empty). */
    @Select("""
            select p.agent_id, 'KRW' as asset, p.cash as stored, coalesce(sum(l.amount), 0) as ledger
            from portfolio p left join ledger_entry l on l.session_id = p.session_id and l.agent_id = p.agent_id and l.asset = 'KRW'
            where p.session_id = #{s} group by p.agent_id, p.cash having p.cash <> coalesce(sum(l.amount), 0)
            union all
            select x.agent_id, x.market, x.qty, coalesce(sum(l.amount), 0)
            from position x left join ledger_entry l on l.session_id = x.session_id and l.agent_id = x.agent_id and l.asset = x.market
            where x.session_id = #{s} group by x.agent_id, x.market, x.qty having x.qty <> coalesce(sum(l.amount), 0)""")
    List<Map<String, Object>> ledgerMismatches(@Param("s") long session);
}
