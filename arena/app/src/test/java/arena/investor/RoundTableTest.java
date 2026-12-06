package arena.investor;

import arena.common.ReplayClock;
import arena.trading.CostModel;
import arena.trading.PaperTradingService;
import arena.trading.TradingMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

import java.math.BigDecimal;
import java.sql.Date;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Round table on a 48 h replay of the bt fixture: reports agree with the ledger, every investor but the leader gets detailed
 * feedback from the leader and the one above, suggestions are real league-wide leads; then, with made-up later equity, an
 * investor learns a repeated suggestion and reverts it 7 days later when it fell behind the league.
 */
@SpringBootTest
class RoundTableTest {
    static final Instant BAR = BtFixture.asOf;
    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @Autowired RoundTable roundTable;
    final JsonMapper json = JsonMapper.builder().build();

    static Map<String, Double> lastPrices() {
        Map<String, Double> p = new HashMap<>();
        BtFixture.markets.forEach((m, d) -> p.put(m, d.x.c[d.indexAt(BAR.getEpochSecond())]));
        return p;
    }

    void equityRows(long s, Instant at, Map<Integer, Judgment> js, java.util.function.BiFunction<Integer, Judgment, Double> ratio) {
        List<Object[]> rows = new ArrayList<>();
        js.forEach((a, j) -> rows.add(new Object[]{s, a, Timestamp.from(at), InvestorEngine.CAPITAL.multiply(BigDecimal.valueOf(ratio.apply(a, j)))}));
        db.batchUpdate("insert into investor_equity (session_id, agent_id, at, equity) values (?, ?, ?, ?)", rows);
    }

    @Test void roundTableReportsFeedbackAndLearning() throws Exception {
        Instant from = BAR.minusSeconds(48 * 3600);
        ReplayClock clock = new ReplayClock(from);
        InvestorEngine e = new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock);
        long s = e.openSession("replay", "roundtable", Population.gen0());
        InvestorReplay.run(e, clock, s, BtFixture.markets, BtFixture.chooser, from, BAR);
        Instant at = BAR.plusSeconds(3600 + 60);

        RoundTable.Result r = roundTable.run(s, at, lastPrices(), BtFixture.chooser);
        assertThat(r.reports()).isEqualTo(Population.SIZE);
        assertThat(r.feedback()).isEqualTo(1 + 2 * (Population.SIZE - 2));
        assertThat(r.changes()).isEmpty();                                            // nobody is 7 days old
        assertThat(roundTable.run(s, at.plusSeconds(600), lastPrices(), BtFixture.chooser)).isNull();   // once per day

        // ranks follow the account return; equity = the latest snapshot
        List<Map<String, Object>> reps = db.queryForList("select agent_id, rank, report::text as r from roundtable_report where session_id = ? order by rank", s);
        Map<Integer, BigDecimal> eq = new HashMap<>();
        db.query("select distinct on (agent_id) agent_id, equity from investor_equity where session_id = ? order by agent_id, at desc", rs -> { eq.put(rs.getInt(1), rs.getBigDecimal(2)); }, s);
        double prev = Double.MAX_VALUE;
        for (Map<String, Object> row : reps) {
            Map<?, ?> m = json.readValue((String) row.get("r"), Map.class);
            double ret = ((Number) m.get("ret")).doubleValue();
            assertThat(ret).isLessThanOrEqualTo(prev);
            prev = ret;
            assertThat(((Number) m.get("equity")).doubleValue()).isEqualTo(eq.get((Integer) row.get("agent_id")).doubleValue());
        }
        long trades = db.queryForObject("select count(*) from investor_holding where session_id = ? and exit_at is not null", Long.class, s);
        assertThat(reps.stream().mapToLong(row -> ((Number) json.readValue((String) row.get("r"), Map.class).get("trades")).longValue()).sum()).isEqualTo(trades);

        // feedback: givers are the leader and the one above; detailed lines; suggestions are real differences that lead
        int leader = (Integer) reps.get(0).get("agent_id");
        assertThat(db.queryForObject("select count(*) from roundtable_feedback where session_id = ? and role = 'leader' and from_id = ?", Integer.class, s, leader))
                .isEqualTo(Population.SIZE - 1);
        assertThat(db.queryForObject("select count(*) from roundtable_feedback where session_id = ? and to_id = ?", Integer.class, s, leader)).isZero();
        String text = db.queryForObject("select text from roundtable_feedback where session_id = ? and to_id = ? and role = 'above'", String.class, s, reps.get(5).get("agent_id"));
        assertThat(text.split("\n")[0]).startsWith("계좌: 나 ").contains("순위 나 5위, 너 6위");
        assertThat(text).contains("\n끝난 거래: 나 ").contains("최대 낙폭: 나 ").contains("\n보유 중: 나 ").contains("\n판단이 다른 곳 ").containsAnyOf("\n제안: '", "\n제안은 없어");
        assertThat(text).containsAnyOf("1순위 기법 '", "현금으로 기다리는 중");
        for (Map<String, Object> f : db.queryForList("select from_id, to_id, suggestion::text as s from roundtable_feedback where session_id = ? and suggestion is not null", s)) {
            Map<?, ?> m = json.readValue((String) f.get("s"), Map.class);
            assertThat(((Number) m.get("gap")).doubleValue()).isGreaterThanOrEqualTo(Learning.GAP - 1e-12);
            assertThat(m.get("from")).isNotEqualTo(m.get("to"));
        }

        // learning: everyone is 8 days old; slots=10 led by 2% today; investor x was told so on 3 earlier days
        db.update("update investor set born = ? where session_id = ?", Timestamp.from(at.minus(Duration.ofDays(8))), s);
        Map<Integer, Judgment> js = e.judgments(s);
        java.util.Set<String> keys = new java.util.HashSet<>();
        js.values().forEach(j -> keys.add(j.key()));
        int x = js.entrySet().stream().filter(en -> en.getValue().slots() != 10 && !keys.contains(Learning.with(en.getValue(), "slots", "10").key()))
                .findFirst().orElseThrow().getKey();
        Judgment before = js.get(x);
        for (int d = 1; d <= 3; d++) {
            Instant past = at.minus(Duration.ofDays(d));
            db.update("insert into roundtable (session_id, day, at, reports, feedback, learned, kept, reverted) values (?, ?, ?, 0, 1, 0, 0, 0)",
                    s, Date.valueOf(RoundTable.dayOf(past)), Timestamp.from(past));
            db.update("insert into roundtable_feedback (session_id, day, from_id, to_id, role, text, suggestion) values (?, ?, ?, ?, 'above', 'test', ?::jsonb)",
                    s, Date.valueOf(RoundTable.dayOf(past)), x == 0 ? 1 : 0, x, json.writeValueAsString(new Learning.Suggestion("slots", String.valueOf(before.slots()), "10",
                            0.02, new Learning.Group(60, 0.02), new Learning.Group(70, 0))));
        }
        Instant at2 = at.plus(Duration.ofDays(1));
        equityRows(s, at2, js, (a, j) -> j.slots() == 10 ? 1.02 : 1.0);
        RoundTable.Result r2 = roundTable.run(s, at2, lastPrices(), BtFixture.chooser);
        assertThat(r2.changes()).extracting(Learning.Change::agent, Learning.Change::kind, Learning.Change::dim, Learning.Change::newValue)
                .containsExactly(org.assertj.core.groups.Tuple.tuple(x, "learn", "slots", "10"));
        assertThat(e.judgments(s).get(x)).isEqualTo(Learning.with(before, "slots", "10"));
        assertThat(db.queryForObject("select judged_at from investor where session_id = ? and agent_id = ?", Timestamp.class, s, x).toInstant()).isEqualTo(at2);
        assertThat(db.queryForObject("select judgment_key from investor where session_id = ? and agent_id = ?", String.class, s, x)).isEqualTo(Learning.with(before, "slots", "10").key());

        // 7 days later x fell behind the league: reverted, everyone else unchanged
        Instant at3 = at2.plus(Learning.WAIT);
        equityRows(s, at3, js, (a, j) -> a == x ? 0.95 : j.slots() == 10 ? 1.02 : 1.0);
        RoundTable.Result r3 = roundTable.run(s, at3, lastPrices(), BtFixture.chooser);
        assertThat(r3.changes()).extracting(Learning.Change::agent, Learning.Change::kind).containsExactly(org.assertj.core.groups.Tuple.tuple(x, "revert"));
        assertThat(e.judgments(s).get(x)).isEqualTo(before);
        assertThat(db.queryForList("select kind from investor_learning where session_id = ? and agent_id = ? order by id", String.class, s, x)).containsExactly("learn", "revert");
        Map<Integer, Judgment> after = e.judgments(s);
        js.forEach((a, j) -> assertThat(after.get(a)).isEqualTo(j));
        assertThat(db.queryForObject("select learned + kept + reverted from roundtable where session_id = ? and day = ?", Integer.class, s, Date.valueOf(RoundTable.dayOf(at3)))).isEqualTo(1);
    }
}
