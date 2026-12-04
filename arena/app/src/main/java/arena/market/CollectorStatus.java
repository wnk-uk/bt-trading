package arena.market;

import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;

/** In-memory record of recent collector runs, read by the monitor. Lost on restart (the stored bars themselves are not). */
@Component
public class CollectorStatus {
    public record Run(Instant at, String kind, int markets, int inserted, List<String> failed, long millis, String error) {}

    static final int KEEP = 48;
    private final Deque<Run> runs = new ArrayDeque<>();
    private volatile Instant runningSince;
    private volatile String runningKind;

    void started(String kind, Instant at) { runningKind = kind; runningSince = at; }

    synchronized void finished(Run r) {
        runningSince = null;
        runningKind = null;
        runs.addFirst(r);
        while (runs.size() > KEEP) runs.removeLast();
    }

    /** Newest first. */
    public synchronized List<Run> recent() { return new ArrayList<>(runs); }
    public Instant runningSince() { return runningSince; }
    public String runningKind() { return runningKind; }
}
