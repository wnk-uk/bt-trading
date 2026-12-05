package arena.investor;

import java.util.Map;
import java.util.TreeMap;
import java.util.function.Function;

/**
 * Who makes an investor's decision at a close: the engine hands each investor a pure piece of work (its account view and
 * the shared snapshot are captured inside) and the decider runs it with that investor's judgment. In-process ({@link #DIRECT})
 * or one JADE agent per investor ({@link InvestorAgents}); the engine applies the answers in agent order either way, so the
 * ledger does not depend on who decided or in which order answers came back.
 */
public interface Decider {
    /** Answers per agent; an agent that does not answer in time is missing from the result. */
    <T> Map<Integer, T> ask(long session, Map<Integer, Judgment> judgments, Map<Integer, Function<Judgment, T>> work);

    Decider DIRECT = new Decider() {
        @Override public <T> Map<Integer, T> ask(long session, Map<Integer, Judgment> judgments, Map<Integer, Function<Judgment, T>> work) {
            Map<Integer, T> out = new TreeMap<>();
            work.forEach((a, w) -> out.put(a, w.apply(judgments.get(a))));
            return out;
        }
    };
}
