package arena.agent;

import arena.investor.Decider;
import arena.investor.Judgment;
import jade.wrapper.AgentController;
import jade.wrapper.StaleProxyException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.Map;
import java.util.TreeMap;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Function;

/**
 * The investors of a session as JADE agents (`inv-<session>-<agent>`), used by the engine as its {@link Decider}. Each ask
 * hands every agent its work at once (they run in parallel on their own JADE threads) and waits off the JADE threads until
 * a deadline; agents that are gone, full or late are left out of the answer and the engine falls back to rules-only sells.
 */
@Component
public class InvestorAgents implements Decider, DisposableBean {
    private static final Logger log = LoggerFactory.getLogger(InvestorAgents.class);
    static final Duration DEADLINE = Duration.ofSeconds(30);

    private record Handle(AgentController ctl, Judgment judgment) {}

    private final Map<Long, Map<Integer, Handle>> sessions = new ConcurrentHashMap<>();

    /** Starts one agent per investor of the session (no-op for a session already running). */
    public void start(long session, Map<Integer, Judgment> judgments) {
        sessions.computeIfAbsent(session, s -> {
            Map<Integer, Handle> out = new TreeMap<>();
            judgments.forEach((a, j) -> {
                try {
                    AgentController c = AgentPlatform.container().acceptNewAgent(name(session, a), new InvestorAgent(j));
                    c.start();
                    out.put(a, new Handle(c, j));
                } catch (StaleProxyException e) { throw new IllegalStateException("agent " + name(session, a) + " did not start", e); }
            });
            log.info("session {}: {} investor agents started", session, out.size());
            return out;
        });
    }

    /**
     * The investor learned a new judgment: queued to its agent (tasks after it use it) and recorded here so asks with the new
     * judgment reach it. False when the agent is gone or its queue refused it (it is then left out of asks until restart).
     */
    public boolean relearn(long session, int agent, Judgment judgment) {
        Map<Integer, Handle> mine = sessions.get(session);
        Handle h = mine == null ? null : mine.get(agent);
        if (h == null) return false;
        try {
            h.ctl().putO2AObject(new InvestorAgent.Relearn(judgment), AgentController.ASYNC);
        } catch (StaleProxyException e) { log.warn("session {} agent {}: agent gone, new judgment not delivered", session, agent); return false; }
        mine.put(agent, new Handle(h.ctl(), judgment));
        return true;
    }

    /** Kills one agent (tests: an investor that stops answering). */
    void kill(long session, int agent) throws StaleProxyException { sessions.get(session).get(agent).ctl().kill(); }

    public void stop(long session) {
        Map<Integer, Handle> m = sessions.remove(session);
        if (m == null) return;
        m.values().forEach(h -> { try { h.ctl().kill(); } catch (StaleProxyException ignored) { } }); // already gone
        log.info("session {}: {} investor agents stopped", session, m.size());
    }

    @Override public void destroy() { sessions.keySet().forEach(this::stop); }

    @Override
    @SuppressWarnings("unchecked")
    public <T> Map<Integer, T> ask(long session, Map<Integer, Judgment> judgments, Map<Integer, Function<Judgment, T>> work) {
        Map<Integer, Handle> mine = sessions.get(session);
        if (mine == null) throw new IllegalStateException("no investor agents for session " + session);
        Map<Integer, CompletableFuture<Object>> pending = new TreeMap<>();
        work.forEach((a, w) -> {
            Handle h = mine.get(a);
            if (h == null || !h.judgment().equals(judgments.get(a))) { log.warn("session {} agent {}: no agent with this judgment", session, a); return; }
            CompletableFuture<Object> done = new CompletableFuture<>();
            try {
                h.ctl().putO2AObject(new InvestorAgent.Task(w, done), AgentController.ASYNC);
                pending.put(a, done);
            } catch (StaleProxyException e) { log.warn("session {} agent {}: agent gone", session, a); }
        });
        Map<Integer, T> out = new TreeMap<>();
        long deadline = System.nanoTime() + DEADLINE.toNanos();
        for (Map.Entry<Integer, CompletableFuture<Object>> e : pending.entrySet()) {
            try { out.put(e.getKey(), (T) e.getValue().get(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS)); }
            catch (TimeoutException x) { log.warn("session {} agent {}: no answer before the deadline", session, e.getKey()); }
            catch (ExecutionException x) { log.warn("session {} agent {}: decision failed", session, e.getKey(), x.getCause()); }
            catch (InterruptedException x) { Thread.currentThread().interrupt(); break; }
        }
        return out;
    }

    private static String name(long session, int agent) { return "inv-" + session + "-" + agent; }
}
