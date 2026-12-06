package arena.investor;

import arena.agent.InvestorAgents;
import arena.market.UpbitApi;
import arena.technique.TechniqueStats;
import arena.technique.TechniqueStatsService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.locks.ReentrantLock;

/**
 * The live league (port of bt live engine): one 'live' session of the first-generation investors as JADE agents. After the
 * hourly collection ({@code CandleScheduler}) it processes the close of the latest completed bar with Upbit's current prices;
 * between closes it polls the current price of markets with take-profit / stop-loss holdings. Paper fills only.
 * Closes and price checks share one lock, so a holding is never sold by both.
 */
@Component
@EnableScheduling
@ConditionalOnProperty(name = "arena.investors.enabled", havingValue = "true")
public class LiveLeague {
    private static final Logger log = LoggerFactory.getLogger(LiveLeague.class);
    public static final String SESSION_NAME = "league";

    private final InvestorEngine engine;
    private final InvestorAgents agents;
    private final UpbitApi upbit;
    private final MarketLoader loader;
    private final TechniqueStatsService stats;
    private final JdbcTemplate db;
    private final Clock clock;
    private final ReentrantLock lock = new ReentrantLock();
    private volatile Long session;
    String name = SESSION_NAME;   // tests: a session of their own
    private volatile Set<String> listed = Set.of();
    /** Latest price check for the monitor: when, markets watched, holdings sold since start, last failure (null = fine). */
    public record TickStatus(Instant at, int watched, long exits, String error) {}
    private volatile TickStatus tickStatus;
    private long exits;

    public TickStatus tickStatus() { return tickStatus; }

    public LiveLeague(InvestorEngine engine, InvestorAgents agents, UpbitApi upbit, MarketLoader loader, TechniqueStatsService stats,
                      JdbcTemplate db, Clock clock) {
        this.engine = engine;
        this.agents = agents;
        this.upbit = upbit;
        this.loader = loader;
        this.stats = stats;
        this.db = db;
        this.clock = clock;
    }

    /** The live session (created with the 204 first-generation investors on first use) with its agents running. */
    public synchronized long session() {
        if (session == null) {
            List<Long> ids = db.queryForList("select id from simulation_session where kind = 'live' and name = ? order by id desc limit 1", Long.class, name);
            long id = ids.isEmpty() ? engine.openSession("live", name, Population.gen0()) : ids.get(0);
            if (ids.isEmpty()) log.info("live league: new session {} with {} investors", id, Population.SIZE);
            agents.start(id, engine.judgments(id));
            session = id;
        }
        return session;
    }

    /**
     * Close of the latest completed hourly bar, once. Skipped (null) when already done, when the bar was not collected
     * (KRW-BTC missing) or when the technique stats are not stored yet; missed closes are not traded later at stale prices.
     */
    public InvestorEngine.CloseResult closeLatest() {
        long s = session();
        Instant bar = clock.instant().truncatedTo(ChronoUnit.HOURS).minus(1, ChronoUnit.HOURS);
        if (db.queryForObject("select count(*) from investor_close where session_id = ? and bar = ?", Integer.class, s, Timestamp.from(bar)) > 0) return null;
        if (db.queryForObject("select count(*) from market_candle where market = ? and interval = '1h' and open_time = ?", Integer.class,
                TechniqueStatsService.BTC, Timestamp.from(bar)) == 0) { log.warn("live close {}: KRW-BTC bar not collected, skipped", bar); return null; }
        List<TechniqueStats.Stat> st = stats.load();
        if (st.isEmpty()) { log.warn("live close {}: technique stats not stored yet, skipped", bar); return null; }
        long t0 = System.currentTimeMillis();
        Map<String, MarketSnapshot.Market> markets = loader.load(bar, m -> true);
        Set<String> on = new HashSet<>(upbit.krwMarkets());
        listed = on;
        Map<String, Double> price = new HashMap<>();
        upbit.tickers(markets.keySet().stream().filter(on::contains).sorted().toList()).forEach((m, p) -> price.put(m, p.doubleValue()));
        lock.lock();
        try {
            InvestorEngine.CloseResult r = engine.close(s, new MarketSnapshot(bar.getEpochSecond(), markets, price, on), new TechniqueChooser(st), agents);
            log.info("live close {}: picks {}, sells {}, buys {}, rejected {}, no answer {} ({} markets, {} s)",
                    bar, r.picks(), r.sells(), r.buys(), r.rejected(), r.missed(), markets.size(), (System.currentTimeMillis() - t0) / 1000);
            return r;
        } finally {
            lock.unlock();
        }
    }

    /** Take-profit / stop-loss on current prices between closes; skipped while a close runs. */
    @Scheduled(fixedDelayString = "${arena.investors.tick}", initialDelayString = "${arena.investors.tick}")
    public void tick() {
        Long s = session;
        if (s == null || !lock.tryLock()) return;
        try {
            if (listed.isEmpty()) listed = new HashSet<>(upbit.krwMarkets()); // restarted after this hour's close
            List<String> watch = engine.tpslMarkets(s).stream().filter(listed::contains).toList(); // delisted: sold at the next close
            if (!watch.isEmpty()) {
                int n = engine.priceTicks(s, upbit.tickers(watch));
                exits += n;
                if (n > 0) log.info("live price exits: {}", n);
            }
            tickStatus = new TickStatus(clock.instant(), watch.size(), exits, null);
        } catch (RuntimeException e) {
            log.warn("live price check failed: {}", e.toString());
            tickStatus = new TickStatus(clock.instant(), 0, exits, e.toString());
        } finally {
            lock.unlock();
        }
    }
}
