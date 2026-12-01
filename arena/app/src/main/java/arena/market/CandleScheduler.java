package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;

/** Live collection: gap check + catch-up at startup, then every hour shortly after the bar closes. */
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "arena.collector.enabled", havingValue = "true")
public class CandleScheduler {
    private static final Logger log = LoggerFactory.getLogger(CandleScheduler.class);
    private final CandleCollector collector;

    public CandleScheduler(CandleCollector collector) { this.collector = collector; }

    @EventListener(ApplicationReadyEvent.class)
    public void startup() {
        CandleCollector.Result gaps = collector.backfillGaps();
        log.info("startup gap check: {} markets, {} rows restored, failed {}", gaps.markets(), gaps.inserted(), gaps.failed());
        hourly();
    }

    @Scheduled(cron = "${arena.collector.cron}", zone = "UTC")
    public synchronized void hourly() {
        long t0 = System.currentTimeMillis();
        CandleCollector.Result r = collector.collectAll();
        log.info("collect: {} markets, {} new bars, failed {} ({} s)", r.markets(), r.inserted(), r.failed(), (System.currentTimeMillis() - t0) / 1000);
    }
}
