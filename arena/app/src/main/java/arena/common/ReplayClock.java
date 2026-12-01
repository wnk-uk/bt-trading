package arena.common;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;

/** Manually advanced clock for deterministic replay. Never moves backwards. */
public final class ReplayClock extends Clock {
    private volatile Instant now;

    public ReplayClock(Instant start) { this.now = start; }

    public synchronized void advanceTo(Instant t) {
        if (t.isBefore(now)) throw new IllegalArgumentException("clock cannot move backwards: " + t + " < " + now);
        now = t;
    }

    @Override public Instant instant() { return now; }
    @Override public ZoneId getZone() { return ZoneOffset.UTC; }
    @Override public Clock withZone(ZoneId zone) { throw new UnsupportedOperationException(); }
}
