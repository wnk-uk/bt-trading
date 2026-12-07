package arena.market;

import arena.investor.LiveLeague;
import arena.technique.TechniqueStatsService;
import org.springframework.beans.factory.ObjectProvider;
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
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.Supplier;

/** Live collection: gap check + catch-up at startup, then every hour shortly after the bar closes. */
@Configuration
@EnableScheduling
@ConditionalOnProperty(name = "arena.collector.enabled", havingValue = "true")
public class CandleScheduler {
    private static final Logger log = LoggerFactory.getLogger(CandleScheduler.class);
    private final CandleCollector collector;
    private final MinuteCollector minutes;
    private final CollectorStatus status;
    private final Clock clock;
    private final TechniqueStatsService techniques;
    private final ObjectProvider<LiveLeague> league;
    private final ReentrantLock minuteLock = new ReentrantLock();

    public CandleScheduler(CandleCollector collector, MinuteCollector minutes, CollectorStatus status, Clock clock, TechniqueStatsService techniques,
                           ObjectProvider<LiveLeague> league) {
        this.collector = collector;
        this.league = league;
        this.techniques = techniques;
        this.minutes = minutes;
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
        try { techniques.refreshIfStale(); } // once per UTC day of data, like bt
        catch (RuntimeException e) { log.error("technique stats failed", e); }
        league.ifAvailable(l -> {   // investors' hourly close (arena.investors.enabled)
            try { l.closeLatest(); }
            catch (RuntimeException e) { log.error("live close failed", e); }
        });
    }

    /** 1-minute bars. The first run backfills the history (about a day); runs that come due meanwhile are skipped. */
    @Scheduled(cron = "${arena.collector.minute-cron}", zone = "UTC")
    public void minutely() {
        if (!minuteLock.tryLock()) return;
        try {
            long t0 = System.currentTimeMillis();
            CandleCollector.Result r = run("minute", () -> minutes.collectAll((done, total, market, inserted) -> status.progress("minute", done, total, market, inserted)));
            if (r != null && (r.inserted() > 5_000 || !r.failed().isEmpty() || System.currentTimeMillis() - t0 > 120_000))
                log.info("1m collect: {} markets, {} new bars, failed {} ({} s)", r.markets(), r.inserted(), r.failed(), (System.currentTimeMillis() - t0) / 1000);
            league.ifAvailable(l -> {   // targets / stops touched inside a minute the price poll missed
                try { l.minuteCheck(); }
                catch (RuntimeException e) { log.error("live 1m-bar check failed", e); }
            });
        } finally {
            minuteLock.unlock();
        }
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
