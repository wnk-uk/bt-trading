package arena.market;

import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * In-memory record of collector runs, read by the monitor. Lost on restart (the stored bars themselves are not).
 * Kinds: "hourly" (1-hour bars), "gap" (startup gap check), "minute" (1-minute bars) — they may run at the same time.
 */
@Component
public class CollectorStatus {
    public record Run(Instant at, String kind, int markets, int inserted, List<String> failed, long millis, String error) {}
    /** A run in progress: markets finished so far out of total, the market being fetched now, rows inserted so far. */
    public record Running(String kind, Instant since, int done, int total, String market, long inserted) {}

    static final int KEEP = 48; // per kind, so frequent minute runs do not push out the hourly ones
    private final Deque<Run> runs = new ArrayDeque<>();
    private final Map<String, Running> running = new ConcurrentHashMap<>();

    void started(String kind, Instant at) { running.put(kind, new Running(kind, at, 0, 0, null, 0)); }

    void progress(String kind, int done, int total, String market, long inserted) {
        running.computeIfPresent(kind, (k, r) -> new Running(k, r.since(), done, total, market, inserted));
    }

    synchronized void finished(Run r) {
        running.remove(r.kind());
        runs.addFirst(r);
        if (runs.stream().filter(x -> x.kind().equals(r.kind())).count() > KEEP) {
            var it = runs.descendingIterator();
            while (it.hasNext()) if (it.next().kind().equals(r.kind())) { it.remove(); break; }
        }
    }

    /** Newest first. */
    public synchronized List<Run> recent() { return new ArrayList<>(runs); }
    public List<Running> running() { return List.copyOf(running.values()); }
}
