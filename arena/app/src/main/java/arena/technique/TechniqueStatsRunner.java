package arena.technique;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;

/**
 * One-off recompute of technique_stat from the stored hourly bars. Run with --technique-stats (and web-application-type=none);
 * --technique-stats=2026-12-03T00:00:00Z computes as of an earlier bar (bars after it are not read), e.g. to compare with bt.
 */
@Component
public class TechniqueStatsRunner implements ApplicationRunner {
    private final TechniqueStatsService service;
    private final JdbcTemplate db;

    public TechniqueStatsRunner(TechniqueStatsService service, JdbcTemplate db) {
        this.service = service;
        this.db = db;
    }

    @Override
    public void run(ApplicationArguments args) {
        if (!args.containsOption("technique-stats")) return;
        List<String> at = args.getOptionValues("technique-stats");
        if (at != null && !at.isEmpty() && !at.get(0).isBlank()) { service.refresh(Instant.parse(at.get(0))); return; }
        Timestamp latest = db.queryForObject("select max(open_time) from market_candle where market = ? and interval = '1h'", Timestamp.class, TechniqueStatsService.BTC);
        if (latest == null) throw new IllegalStateException("no KRW-BTC hourly bars");
        service.refresh(latest.toInstant());
    }
}
