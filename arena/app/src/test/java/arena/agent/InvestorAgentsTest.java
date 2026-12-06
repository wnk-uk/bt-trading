package arena.agent;

import arena.common.ReplayClock;
import arena.investor.BtFixture;
import arena.investor.Decider;
import arena.investor.InvestorEngine;
import arena.investor.InvestorReplay;
import arena.investor.Judgment;
import arena.investor.Population;
import arena.trading.CostModel;
import arena.trading.PaperTradingService;
import arena.trading.TradingMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.support.TransactionTemplate;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

/**
 * The 204 first-generation investors as JADE agents replaying the bt fixture markets: the same seed and inputs give the same
 * ledger as the in-process rules and as a second agent run; decisions run on the agents' own threads; an investor that stops
 * answering is skipped (rules-only sells) without stalling the close.
 */
@SpringBootTest
class InvestorAgentsTest {
    static final Instant to = BtFixture.asOf, from = to.minusSeconds(48 * 3600);

    @Autowired TradingMapper mapper;
    @Autowired CostModel cost;
    @Autowired JdbcTemplate db;
    @Autowired TransactionTemplate tx;
    @Autowired InvestorAgents agents;

    record Run(long session, InvestorReplay.Summary summary) {}

    /** Fresh clock, engine and session; `jade` = decisions by agents (started for the session), else in-process. */
    Run replay(String name, boolean jade, Integer killAgent, Instant until) {
        ReplayClock clock = new ReplayClock(from);
        InvestorEngine engine = new InvestorEngine(new PaperTradingService(mapper, cost, clock), mapper, db, tx, clock);
        long session = engine.openSession("replay", name, Population.gen0());
        Decider d = Decider.DIRECT;
        if (jade) {
            agents.start(session, engine.judgments(session));
            if (killAgent != null) try { agents.kill(session, killAgent); } catch (Exception e) { throw new IllegalStateException(e); }
            d = agents;
        }
        try { return new Run(session, InvestorReplay.run(engine, clock, session, BtFixture.markets, BtFixture.chooser, from, until, d)); }
        finally { if (jade) agents.stop(session); }
    }

    @Test void agentsGiveTheSameLedgerAsTheRulesAndAsEachOther() {
        Run direct = replay("direct", false, null, to), a = replay("jade-a", true, null, to), b = replay("jade-b", true, null, to);
        assertThat(direct.summary().closes()).isEqualTo(48);
        assertThat(direct.summary().buys()).isPositive();
        assertThat(direct.summary().sells() + direct.summary().priceExits()).isPositive();
        assertThat(a.summary().missed()).isZero();
        assertThat(a.summary()).isEqualTo(direct.summary());
        assertThat(b.summary()).isEqualTo(direct.summary());
        List<String> orders = BtFixture.orders(db, direct.session());
        assertThat(BtFixture.orders(db, a.session())).isEqualTo(orders);
        assertThat(BtFixture.orders(db, b.session())).isEqualTo(orders);
        assertThat(BtFixture.balances(db, a.session())).isEqualTo(BtFixture.balances(db, direct.session()));
        assertThat(BtFixture.balances(db, b.session())).isEqualTo(BtFixture.balances(db, direct.session()));
        for (Run r : List.of(a, b)) assertThat(mapper.ledgerMismatches(r.session())).isEmpty();
    }

    @Test void eachInvestorDecidesOnItsOwnAgentWithItsOwnJudgment() {
        List<Judgment> gen0 = Population.gen0();
        Map<Integer, Judgment> js = new HashMap<>();
        for (int i = 0; i < gen0.size(); i++) js.put(i, gen0.get(i));
        long session = -1;                                        // agents only, no ledger
        agents.start(session, js);
        try {
            Map<Integer, Function<Judgment, String>> work = new HashMap<>();
            js.keySet().forEach(a -> work.put(a, j -> Thread.currentThread().getName() + "|" + j.key()));
            Map<Integer, String> out = agents.ask(session, js, work);
            assertThat(out).hasSize(204);
            out.forEach((a, s) -> assertThat(s).isEqualTo("inv--1-" + a + "|" + js.get(a).key()));
            // a judgment that does not match the agent's own is not answered
            Map<Integer, Judgment> wrong = new HashMap<>(js);
            wrong.put(0, gen0.get(1));
            assertThat(agents.ask(session, wrong, Map.of(0, (Function<Judgment, String>) Judgment::key))).isEmpty();
        } finally { agents.stop(session); }
    }

    @Test void aLearnedJudgmentReachesTheAgentBeforeItsNextWork() {
        List<Judgment> gen0 = Population.gen0();
        Map<Integer, Judgment> js = new HashMap<>(Map.of(0, gen0.get(0)));
        long session = -2;
        agents.start(session, js);
        try {
            Judgment learned = arena.investor.Learning.with(gen0.get(0), "slots", gen0.get(0).slots() == 10 ? "3" : "10");
            assertThat(agents.relearn(session, 0, learned)).isTrue();
            assertThat(agents.relearn(session, 1, learned)).isFalse();                       // no such agent
            Function<Judgment, String> key = Judgment::key;
            assertThat(agents.ask(session, Map.of(0, learned), Map.of(0, key))).containsEntry(0, learned.key()); // the agent decides with it
            assertThat(agents.ask(session, js, Map.of(0, key))).isEmpty();                 // the old judgment is no longer answered
        } finally { agents.stop(session); }
    }

    @Test void platformPortIsLoopbackOnly() throws Exception {
        AgentPlatform.container();
        try (Socket s = new Socket()) { s.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), AgentPlatform.PORT), 2000); }
        InetAddress lan = null;
        for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces()))
            for (InetAddress x : Collections.list(n.getInetAddresses()))
                if (n.isUp() && !x.isLoopbackAddress() && x instanceof Inet4Address) lan = x;
        assumeTrue(lan != null, "no non-loopback IPv4 address");
        InetAddress addr = lan;
        assertThatThrownBy(() -> { try (Socket s = new Socket()) { s.connect(new InetSocketAddress(addr, AgentPlatform.PORT), 2000); } }).isInstanceOf(IOException.class);
    }

    @Test void aSilentInvestorIsSkippedWithoutStallingTheClose() {
        Instant until = from.plusSeconds(12 * 3600);
        long t0 = System.nanoTime();
        Run r = replay("jade-kill", true, 0, until);
        assertThat((System.nanoTime() - t0) / 1e9).isLessThan(InvestorAgents.DEADLINE.toSeconds()); // a dead agent does not wait for the deadline
        assertThat(r.summary().closes()).isEqualTo(12);
        assertThat(r.summary().missed()).isEqualTo(12);                                           // agent 0, every close
        assertThat(r.summary().buys()).isPositive();                                               // the others still trade
        assertThat(db.queryForObject("select count(*) from investor_holding where session_id = ? and agent_id = 0", Integer.class, r.session())).isZero();
        assertThat(db.queryForObject("select count(*) from investor_pick where session_id = ? and agent_id = 0", Integer.class, r.session())).isZero();
        assertThat(db.queryForObject("select count(*) from investor_close where session_id = ? and bar < ?", Integer.class, r.session(), Timestamp.from(until))).isEqualTo(12);
    }
}
