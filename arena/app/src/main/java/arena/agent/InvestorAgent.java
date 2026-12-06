package arena.agent;

import arena.investor.Judgment;
import jade.core.Agent;
import jade.core.behaviours.CyclicBehaviour;

import java.util.concurrent.CompletableFuture;
import java.util.function.Function;

/**
 * One rule-based investor as a JADE agent: it owns its judgment (changed only through its queue, {@link Relearn}) and answers decision work handed in through its bounded
 * O2A queue. The work is pure CPU on an immutable snapshot (no I/O, no waiting), so the behaviour never blocks; the answer
 * goes back through a future that the engine reads off the JADE threads.
 */
final class InvestorAgent extends Agent {
    static final int QUEUE = 4;                  // per-agent mailbox bound; the engine has at most one task in flight per agent

    record Task(Function<Judgment, ?> work, CompletableFuture<Object> done) {}
    /** A new judgment learned at the round table; queued like work, so tasks after it use it. */
    record Relearn(Judgment judgment) {}

    volatile Judgment judgment;

    InvestorAgent(Judgment judgment) { this.judgment = judgment; }

    @Override protected void setup() {
        setEnabledO2ACommunication(true, QUEUE);
        addBehaviour(new CyclicBehaviour(this) {
            @Override public void action() {
                Object o = getO2AObject();
                if (o == null) { block(); return; }
                if (o instanceof Relearn r) { judgment = r.judgment(); return; }
                Task t = (Task) o;
                try { t.done().complete(t.work().apply(judgment)); }
                catch (RuntimeException e) { t.done().completeExceptionally(e); }
            }
        });
    }
}
