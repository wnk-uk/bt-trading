package arena.market;

import org.springframework.boot.context.properties.ConfigurationProperties;

import java.time.Duration;
import java.util.List;

/**
 * @param excluded  markets never collected or traded (stablecoins: price pinned to a fiat currency, not an investment target)
 * @param backfill  history fetched for a market seen for the first time
 * @param gapWindow recent window checked for missing hours at startup
 * @param minuteBackfill 1-minute history fetched for a market seen for the first time
 */
@ConfigurationProperties("arena.market")
public record MarketProperties(List<String> excluded, Duration backfill, Duration gapWindow, Duration minuteBackfill) {
    public boolean isExcluded(String market) { return excluded.contains(market); }
}
