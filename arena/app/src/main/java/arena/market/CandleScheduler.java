package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.function.Supplier;

/** Live collection: gap check + catch-up at startup, then every hour shortly after the bar closes. */
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "arena.collector.enabled", havingValue = "true")
public class CandleScheduler {
    private static final Logger log = LoggerFactory.getLogger(CandleScheduler.class);
    private final CandleCollector collector;
    private final CollectorStatus status;
    private final Clock clock;

    public CandleScheduler(CandleCollector collector, CollectorStatus status, Clock clock) {
        this.collector = collector;
        this.status = status;
        this.clock = clock;
    }

    @EventListener(ApplicationReadyEvent.class)
    public void startup() {
        CandleCollector.Result gaps = run("gap", collector::backfillGaps);
        if (gaps != null) log.info("startup gap check: {} markets, {} rows restored, failed {}", gaps.markets(), gaps.inserted(), gaps.failed());
        hourly();
    }

    @Scheduled(cron = "${arena.collector.cron}", zone = "UTC")
    public synchronized void hourly() {
        long t0 = System.currentTimeMillis();
        CandleCollector.Result r = run("hourly", collector::collectAll);
        if (r != null) log.info("collect: {} markets, {} new bars, failed {} ({} s)", r.markets(), r.inserted(), r.failed(), (System.currentTimeMillis() - t0) / 1000);
    }

    private CandleCollector.Result run(String kind, Supplier<CandleCollector.Result> job) {
        Instant at = clock.instant();
        long t0 = System.currentTimeMillis();
        status.started(kind, at);
        try {
            CandleCollector.Result r = job.get();
            status.finished(new CollectorStatus.Run(at, kind, r.markets(), r.inserted(), r.failed(), System.currentTimeMillis() - t0, null));
            return r;
        } catch (RuntimeException e) {
            log.error("{} collection failed", kind, e);
            status.finished(new CollectorStatus.Run(at, kind, 0, 0, List.of(), System.currentTimeMillis() - t0, String.valueOf(e.getMessage())));
            return null;
        }
    }
}
