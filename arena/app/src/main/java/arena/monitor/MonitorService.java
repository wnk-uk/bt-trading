package arena.monitor;

import arena.investor.InvestorEngine;
import arena.investor.Labels;
import arena.investor.Learning;
import arena.investor.LiveLeague;
import arena.market.CollectorStatus;
import arena.market.MarketProperties;
import arena.signal.Signals;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.support.CronExpression;
import org.springframework.stereotype.Service;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.lang.management.ManagementFactory;
import java.math.BigDecimal;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * One status snapshot of the whole system for the monitor page: architecture components with live state,
 * collector runs, stored data, local LLM server and machine resources. Read-only; every probe has a short timeout
 * and a failure only marks that part as down. Heavy counts are cached.
 */
@Service
public class MonitorService {
    private final JdbcTemplate db;
    private final CollectorStatus collector;
    private final MarketProperties market;
    private final Clock clock;
    private final boolean collectorEnabled;
    private final String cron;
    private final String minuteCron;
    private final String ollamaUrl;
    private final boolean investorsEnabled;
    private final ObjectProvider<LiveLeague> liveLeague;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofMillis(800)).build();
    private final JsonMapper json = JsonMapper.builder().build();
    private final Instant startedAt;

    private Map<String, Object> slowCache;
    private Instant slowAt = Instant.EPOCH;
    private Map<String, Object> gpuCache;
    private Instant gpuAt = Instant.EPOCH;

    public MonitorService(JdbcTemplate db, CollectorStatus collector, MarketProperties market, Clock clock,
                          @Value("${arena.collector.enabled}") boolean collectorEnabled,
                          @Value("${arena.collector.cron}") String cron,
                          @Value("${arena.collector.minute-cron}") String minuteCron,
                          @Value("${arena.monitor.ollama-url}") String ollamaUrl,
                          @Value("${arena.investors.enabled}") boolean investorsEnabled, ObjectProvider<LiveLeague> liveLeague) {
        this.db = db;
        this.collector = collector;
        this.market = market;
        this.clock = clock;
        this.collectorEnabled = collectorEnabled;
        this.cron = cron;
        this.minuteCron = minuteCron;
        this.ollamaUrl = ollamaUrl;
        this.investorsEnabled = investorsEnabled;
        this.liveLeague = liveLeague;
        this.startedAt = clock.instant();
    }

    public synchronized Map<String, Object> snapshot() {
        Instant now = clock.instant();
        Map<String, Object> s = new LinkedHashMap<>();
        s.put("now", now.toString());
        s.put("startedAt", startedAt.toString());
        Map<String, Object> coll = collector(now);
        Map<String, Object> data = data(now);
        Map<String, Object> llm = ollama();
        Map<String, Object> res = resources();
        Map<String, Object> lg = league(now);
        s.put("components", components(now, coll, data, llm, lg));
        s.put("league", lg);
        s.put("collector", coll);
        s.put("data", data);
        s.put("ollama", llm);
        s.put("resources", res);
        return s;
    }

    // ---------- collector ----------
    private Map<String, Object> collector(Instant now) {
        Map<String, Object> c = new LinkedHashMap<>();
        c.put("enabled", collectorEnabled);
        c.put("cron", cron);
        c.put("next", collectorEnabled ? CronExpression.parse(cron).next(now.atZone(ZoneOffset.UTC)).toInstant().toString() : null);
        List<Map<String, Object>> running = new ArrayList<>();
        for (CollectorStatus.Running r : collector.running()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("kind", r.kind());
            m.put("since", r.since().toString());
            m.put("done", r.done());
            m.put("total", r.total());
            m.put("market", r.market());
            m.put("inserted", r.inserted());
            running.add(m);
        }
        c.put("running", running);
        c.put("minuteNext", collectorEnabled ? CronExpression.parse(minuteCron).next(now.atZone(ZoneOffset.UTC)).toInstant().toString() : null);
        List<Map<String, Object>> runs = new ArrayList<>();
        for (CollectorStatus.Run r : collector.recent()) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("at", r.at().toString());
            m.put("kind", r.kind());
            m.put("markets", r.markets());
            m.put("inserted", r.inserted());
            m.put("failed", r.failed());
            m.put("seconds", r.millis() / 1000.0);
            m.put("error", r.error());
            runs.add(m);
        }
        c.put("runs", runs);
        c.put("excluded", market.excluded());
        return c;
    }

    // ---------- stored data ----------
    private Map<String, Object> data(Instant now) {
        Map<String, Object> d = new LinkedHashMap<>();
        try {
            long t0 = System.nanoTime();
            Timestamp latest = db.queryForObject("select max(open_time) from market_candle where interval = '1h'", Timestamp.class);
            d.put("pingMs", (System.nanoTime() - t0) / 1_000_000.0);
            d.put("up", true);
            d.put("latestBar", latest == null ? null : latest.toInstant().toString());
            // completed bar expected = previous hour; lag counts hours behind that
            Instant expected = now.truncatedTo(ChronoUnit.HOURS).minus(1, ChronoUnit.HOURS);
            d.put("lagHours", latest == null ? null : Math.max(0, Duration.between(latest.toInstant(), expected).toHours()));
            Instant from = now.truncatedTo(ChronoUnit.HOURS).minus(48, ChronoUnit.HOURS);
            List<Map<String, Object>> hours = new ArrayList<>();
            db.query("select open_time, count(*) n from market_candle where interval = '1h' and open_time >= ? group by open_time order by open_time",
                    rs -> { hours.add(Map.of("t", rs.getTimestamp(1).toInstant().toString(), "n", rs.getInt(2))); }, Timestamp.from(from));
            d.put("barsPerHour", hours);
            Timestamp btc1m = db.queryForObject("select max(open_time) from candle_1m where market = 'KRW-BTC'", Timestamp.class);
            d.put("latestMinuteBtc", btc1m == null ? null : btc1m.toInstant().toString());
            d.putAll(slow(now));
        } catch (RuntimeException e) {
            d.put("up", false);
            d.put("error", String.valueOf(e.getMessage()));
        }
        return d;
    }

    /** Full-table counts: refreshed at most every 60 s. */
    private Map<String, Object> slow(Instant now) {
        if (slowCache != null && Duration.between(slowAt, now).getSeconds() < 60) return slowCache;
        Map<String, Object> m = new LinkedHashMap<>();
        Map<String, Long> bySource = new LinkedHashMap<>();
        db.query("select source, count(*) from market_candle group by source order by source", rs -> { bySource.put(rs.getString(1), rs.getLong(2)); });
        m.put("candlesBySource", bySource);
        // 1-minute table is large: planner estimate instead of count(*), plus exact per-market coverage via the PK
        m.put("minuteRowsEstimate", db.queryForObject("select greatest(reltuples, 0)::bigint from pg_class where relname = 'candle_1m'", Long.class));
        m.put("minuteSize", db.queryForObject("select pg_size_pretty(pg_total_relation_size('candle_1m'))", String.class));
        m.put("markets", db.queryForObject("select count(distinct market) from market_candle where interval = '1h' and open_time >= now() - interval '2 hours'", Long.class));
        m.put("sessions", db.queryForObject("select count(*) from simulation_session", Long.class));
        m.put("orders", db.queryForObject("select count(*) from trade_order", Long.class));
        m.put("fills", db.queryForObject("select count(*) from trade_fill", Long.class));
        m.put("dbSize", db.queryForObject("select pg_size_pretty(pg_database_size(current_database()))", String.class));
        m.put("countedAt", now.toString());
        slowCache = m;
        slowAt = now;
        return m;
    }

    // ---------- live investor league ----------
    private Map<String, Object> league(Instant now) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("enabled", investorsEnabled);
        LiveLeague lg = liveLeague.getIfAvailable();
        LiveLeague.TickStatus t = lg == null ? null : lg.tickStatus();
        if (t != null) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("at", t.at().toString());
            m.put("watched", t.watched());
            m.put("exits", t.exits());
            m.put("error", t.error());
            l.put("tick", m);
        }
        try {
            List<Long> ids = db.queryForList("select id from simulation_session where kind = 'live' and name = ? order by id desc limit 1",
                    Long.class, LiveLeague.SESSION_NAME);
            if (!ids.isEmpty()) l.putAll(league(ids.get(0)));
        } catch (RuntimeException e) {
            l.put("error", String.valueOf(e.getMessage()));
        }
        return l;
    }

    /** One investor session as the monitor shows it: closes, holdings, equity at the latest close, ranking, recent fills. */
    Map<String, Object> league(long session) {
        Map<String, Object> l = new LinkedHashMap<>();
        l.put("session", session);
        l.put("capital", InvestorEngine.CAPITAL);
        l.put("closeCount", db.queryForObject("select count(*) from investor_close where session_id = ?", Long.class, session));
        List<Map<String, Object>> closes = new ArrayList<>();
        db.query("select bar, done_at, picks, sells, buys from investor_close where session_id = ? order by bar desc limit 12", rs -> {
            closes.add(Map.of("bar", rs.getTimestamp(1).toInstant().toString(), "doneAt", rs.getTimestamp(2).toInstant().toString(),
                    "picks", rs.getInt(3), "sells", rs.getInt(4), "buys", rs.getInt(5)));
        }, session);
        l.put("closes", closes);
        db.query("""
                select count(*), count(distinct agent_id), count(distinct market), count(*) filter (where tp_px is not null), coalesce(sum(stake), 0),
                       count(*) filter (where trail)
                from investor_holding where session_id = ? and exit_at is null""", rs -> {
            l.put("open", Map.of("holdings", rs.getLong(1), "investors", rs.getLong(2), "markets", rs.getLong(3), "tpsl", rs.getLong(4),
                    "stake", rs.getBigDecimal(5), "trail", rs.getLong(6)));
        }, session);
        // delayed buys (Judgment.entry dip / breakout): waiting now, and filled / dropped in the last 24 h
        db.query("""
                select count(*) filter (where status = 'pending'), count(*) filter (where status = 'filled' and done_at >= now() - interval '24 hours'),
                       count(*) filter (where status in ('expired', 'rejected') and done_at >= now() - interval '24 hours')
                from investor_entry where session_id = ?""", rs -> {
            l.put("entries", Map.of("pending", rs.getLong(1), "filled", rs.getLong(2), "dropped", rs.getLong(3)));
        }, session);
        db.query("""
                select count(*), count(*) filter (where exit_value > stake), coalesce(sum(exit_value - stake), 0)
                from investor_holding where session_id = ? and exit_at is not null""", rs -> {
            l.put("closed", Map.of("holdings", rs.getLong(1), "wins", rs.getLong(2), "pnl", rs.getBigDecimal(3)));
        }, session);
        // equity is stored at each close (cash + holdings at the close price after fee)
        record Eq(int agent, BigDecimal equity, String key, long open) {}
        List<Eq> eq = db.query("""
                select e.agent_id, e.equity, i.judgment_key,
                       (select count(*) from investor_holding h where h.session_id = e.session_id and h.agent_id = e.agent_id and h.exit_at is null)
                from investor_equity e join investor i on i.session_id = e.session_id and i.agent_id = e.agent_id
                where e.session_id = ? and e.at = (select max(at) from investor_equity where session_id = ?)
                order by e.equity desc, e.agent_id""",
                (rs, i) -> new Eq(rs.getInt(1), rs.getBigDecimal(2), rs.getString(3), rs.getLong(4)), session, session);
        if (!eq.isEmpty()) {
            BigDecimal cap = InvestorEngine.CAPITAL;
            Map<String, Object> e = new LinkedHashMap<>();
            e.put("investors", eq.size());
            e.put("best", eq.get(0).equity());
            e.put("worst", eq.get(eq.size() - 1).equity());
            e.put("median", eq.get(eq.size() / 2).equity());
            e.put("total", eq.stream().map(Eq::equity).reduce(BigDecimal.ZERO, BigDecimal::add));
            e.put("up", eq.stream().filter(x -> x.equity().compareTo(cap) > 0).count());
            e.put("down", eq.stream().filter(x -> x.equity().compareTo(cap) < 0).count());
            l.put("equity", e);
            List<Map<String, Object>> rank = new ArrayList<>();
            for (int k = 0; k < eq.size(); k++) {
                if (k >= 5 && k < eq.size() - 3) continue;   // top 5 and bottom 3
                Eq x = eq.get(k);
                rank.add(Map.of("rank", k + 1, "agent", x.agent(), "equity", x.equity(), "judgment", x.key(), "open", x.open()));
            }
            l.put("ranking", rank);
        }
        List<Map<String, Object>> fills = new ArrayList<>();
        db.query("""
                select f.filled_at, h.agent_id, h.market, o.side, f.fill_price, f.gross_krw, h.tech, h.reason,
                       case when o.side = 'SELL' then h.exit_value - h.stake end
                from investor_holding h join trade_order o on o.id in (h.buy_order_id, h.sell_order_id) join trade_fill f on f.order_id = o.id
                where h.session_id = ? order by f.filled_at desc, o.id desc limit 15""", rs -> {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("at", rs.getTimestamp(1).toInstant().toString());
            m.put("agent", rs.getInt(2));
            m.put("market", rs.getString(3));
            m.put("side", rs.getString(4));
            m.put("price", rs.getBigDecimal(5));
            m.put("krw", rs.getBigDecimal(6));
            m.put("tech", rs.getString(7));
            m.put("reason", rs.getString(8));
            m.put("pnl", rs.getBigDecimal(9));
            fills.add(m);
        }, session);
        l.put("fills", fills);
        l.put("roundTable", roundTable(session));
        return l;
    }

    /** Latest round table: counts, when learning can start, recent learning, and the leader's feedback to #2 as a sample. */
    Map<String, Object> roundTable(long session) {
        Map<String, Object> r = new LinkedHashMap<>();
        Timestamp from = db.queryForObject("select min(coalesce(judged_at, born)) from investor where session_id = ? and retired is null", Timestamp.class, session);
        if (from != null) r.put("learnFrom", from.toInstant().plus(Learning.WAIT).toString());
        r.put("days", db.queryForObject("select count(*) from roundtable where session_id = ?", Long.class, session));
        db.query("select day, at, reports, feedback, learned, kept, reverted from roundtable where session_id = ? order by day desc limit 1", rs -> {
            r.put("day", rs.getDate(1).toString());
            r.put("at", rs.getTimestamp(2).toInstant().toString());
            r.put("reports", rs.getInt(3)); r.put("feedback", rs.getInt(4));
            r.put("learned", rs.getInt(5)); r.put("kept", rs.getInt(6)); r.put("reverted", rs.getInt(7));
            r.put("suggestions", db.queryForObject("select count(*) from roundtable_feedback where session_id = ? and day = ? and suggestion is not null", Long.class, session, rs.getDate(1)));
            db.query("""
                    select f.from_id, f.to_id, f.text from roundtable_feedback f join roundtable_report p on p.session_id = f.session_id and p.day = f.day and p.agent_id = f.to_id
                    where f.session_id = ? and f.day = ? and p.rank = 2""", fs -> {
                r.put("sample", Map.of("from", fs.getInt(1), "to", fs.getInt(2), "text", fs.getString(3)));
            }, session, rs.getDate(1));
        }, session);
        List<Map<String, Object>> learning = new ArrayList<>();
        db.query("select day, agent_id, kind, dim, old_value, new_value from investor_learning where session_id = ? order by id desc limit 10", rs -> {
            String d = rs.getString(4);
            learning.add(Map.of("day", rs.getDate(1).toString(), "agent", rs.getInt(2), "kind", rs.getString(3), "dim", Labels.DIM.getOrDefault(d, d),
                    "from", Labels.value(d, rs.getString(5)), "to", Labels.value(d, rs.getString(6))));
        }, session);
        r.put("learning", learning);
        return r;
    }

    // ---------- local LLM ----------
    private Map<String, Object> ollama() {
        Map<String, Object> o = new LinkedHashMap<>();
        o.put("url", ollamaUrl);
        try {
            o.put("version", get("/api/version").path("version").asString());
            o.put("up", true);
            List<Map<String, Object>> loaded = new ArrayList<>();
            for (JsonNode m : get("/api/ps").path("models"))
                loaded.add(Map.of("name", m.path("name").asString(), "sizeGb", m.path("size").asLong() / 1e9,
                        "vramGb", m.path("size_vram").asLong() / 1e9, "until", m.path("expires_at").asString()));
            o.put("loaded", loaded);
            List<String> installed = new ArrayList<>();
            for (JsonNode m : get("/api/tags").path("models")) installed.add(m.path("name").asString());
            o.put("installed", installed);
        } catch (Exception e) {
            o.put("up", false);
            o.put("error", e.getClass().getSimpleName());
        }
        return o;
    }

    private JsonNode get(String path) throws Exception {
        HttpRequest req = HttpRequest.newBuilder(URI.create(ollamaUrl + path)).timeout(Duration.ofMillis(1500)).GET().build();
        HttpResponse<String> r = http.send(req, HttpResponse.BodyHandlers.ofString());
        if (r.statusCode() != 200) throw new IllegalStateException("HTTP " + r.statusCode());
        return json.readTree(r.body());
    }

    // ---------- machine ----------
    private Map<String, Object> resources() {
        Map<String, Object> r = new LinkedHashMap<>();
        var os = (com.sun.management.OperatingSystemMXBean) ManagementFactory.getOperatingSystemMXBean();
        Runtime rt = Runtime.getRuntime();
        r.put("cpuPct", Math.max(0, os.getCpuLoad()) * 100);
        r.put("cores", os.getAvailableProcessors());
        r.put("ramUsedGb", (os.getTotalMemorySize() - os.getFreeMemorySize()) / 1e9);
        r.put("ramTotalGb", os.getTotalMemorySize() / 1e9);
        r.put("heapUsedMb", (rt.totalMemory() - rt.freeMemory()) / 1e6);
        r.put("heapMaxMb", rt.maxMemory() / 1e6);
        r.put("threads", ManagementFactory.getThreadMXBean().getThreadCount());
        r.put("gpu", gpu());
        return r;
    }

    /** nvidia-smi, refreshed at most every 5 s; null when there is no NVIDIA GPU/driver. */
    private Map<String, Object> gpu() {
        Instant now = Instant.now();
        if (Duration.between(gpuAt, now).getSeconds() < 5) return gpuCache;
        gpuAt = now;
        try {
            Process p = new ProcessBuilder("nvidia-smi", "--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu",
                    "--format=csv,noheader,nounits").redirectErrorStream(true).start();
            if (!p.waitFor(3, TimeUnit.SECONDS)) { p.destroyForcibly(); return gpuCache = null; }
            String[] f = new String(p.getInputStream().readAllBytes()).trim().split("\\R")[0].split(",\\s*");
            Map<String, Object> g = new LinkedHashMap<>();
            g.put("name", f[0]);
            g.put("utilPct", Double.parseDouble(f[1]));
            g.put("memUsedMb", Double.parseDouble(f[2]));
            g.put("memTotalMb", Double.parseDouble(f[3]));
            g.put("tempC", Double.parseDouble(f[4]));
            return gpuCache = g;
        } catch (Exception e) {
            return gpuCache = null;
        }
    }

    // ---------- architecture ----------
    private List<Map<String, Object>> components(Instant now, Map<String, Object> coll, Map<String, Object> data, Map<String, Object> llm,
                                                 Map<String, Object> league) {
        @SuppressWarnings("unchecked") List<Map<String, Object>> runs = (List<Map<String, Object>>) coll.get("runs");
        Map<String, Object> last = runs.stream().filter(r -> "hourly".equals(r.get("kind"))).findFirst().orElse(null);
        boolean recent = last != null && Duration.between(Instant.parse((String) last.get("at")), now).toMinutes() < 70;
        boolean lastOk = last != null && last.get("error") == null && ((List<?>) last.get("failed")).isEmpty();
        boolean dbUp = Boolean.TRUE.equals(data.get("up"));

        List<Map<String, Object>> c = new ArrayList<>();
        String upbit = !collectorEnabled ? "off" : last == null ? "wait" : !recent ? "down" : lastOk ? "ok" : "warn";
        c.add(comp("upbit", upbit, last == null ? "응답 기록 없음" : lastOk ? "최근 응답 정상" : "일부 실패"));
        @SuppressWarnings("unchecked") List<Map<String, Object>> busy = (List<Map<String, Object>>) coll.get("running");
        boolean hourBusy = busy.stream().anyMatch(r -> !"minute".equals(r.get("kind")));
        String col = !collectorEnabled ? "off" : hourBusy ? "busy" : last == null ? "wait" : recent ? (lastOk ? "ok" : "warn") : "down";
        c.add(comp("collector", col, !collectorEnabled ? "꺼짐 (--arena.collector.enabled=true 로 켬)"
                : hourBusy ? "수집 중" : last == null ? "첫 수집 대기" : "최근 " + last.get("inserted") + "봉 저장"));
        Map<String, Object> minRun = busy.stream().filter(r -> "minute".equals(r.get("kind"))).findFirst().orElse(null);
        Map<String, Object> minLast = runs.stream().filter(r -> "minute".equals(r.get("kind"))).findFirst().orElse(null);
        boolean minRecent = minLast != null && Duration.between(Instant.parse((String) minLast.get("at")), now).toMinutes() < 15;
        String mst = !collectorEnabled ? "off" : minRun != null ? "busy" : minLast == null ? "wait" : !minRecent ? "down"
                : minLast.get("error") == null && ((List<?>) minLast.get("failed")).isEmpty() ? "ok" : "warn";
        c.add(comp("minute", mst, !collectorEnabled ? "꺼짐" : minRun != null ? "받는 중 " + minRun.get("done") + "/" + minRun.get("total") + "종목"
                : minLast == null ? "첫 수집 대기" : "최근 " + minLast.get("inserted") + "봉 저장"));
        c.add(comp("postgres", dbUp ? "ok" : "down", dbUp ? "응답 " + String.format("%.1f", (Double) data.get("pingMs")) + "ms · " + data.get("dbSize") : "연결 실패"));
        c.add(comp("signals", "ok", Signals.ALL.size() + "개 신호 · bt와 결과 동일 검증"));
        c.add(investors(now, league));
        boolean llmUp = Boolean.TRUE.equals(llm.get("up"));
        c.add(comp("ollama", llmUp ? "ok" : "down", llmUp ? (((List<?>) llm.get("loaded")).isEmpty() ? "대기 (모델 미적재)" : "모델 적재됨") : "연결 실패"));
        c.add(comp("paper", dbUp ? "ok" : "down", "세션 " + data.getOrDefault("sessions", "-") + " · 체결 " + data.getOrDefault("fills", "-")));
        c.add(comp("monitor", "ok", "이 화면"));
        return c;
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> investors(Instant now, Map<String, Object> l) {
        if (!Boolean.TRUE.equals(l.get("enabled"))) return comp("investors", "off", "꺼짐 (--arena.investors.enabled=true 로 켬)");
        if (l.get("error") != null) return comp("investors", "down", "DB 조회 실패");
        List<Map<String, Object>> closes = (List<Map<String, Object>>) l.get("closes");
        if (closes == null || closes.isEmpty()) return comp("investors", "wait", "첫 마감 대기");
        Map<String, Object> last = closes.get(0);
        Map<String, Object> tick = (Map<String, Object>) l.get("tick");
        Map<String, Object> open = (Map<String, Object>) l.get("open");
        boolean recent = Duration.between(Instant.parse((String) last.get("doneAt")), now).toMinutes() < 70;
        boolean tickOk = tick != null && tick.get("error") == null && Duration.between(Instant.parse((String) tick.get("at")), now).toSeconds() < 60;
        String detail = "최근 마감 매수 " + last.get("buys") + " · 매도 " + last.get("sells") + " · 보유 " + open.get("holdings") + "건";
        return comp("investors", !recent ? "down" : tickOk ? "ok" : "warn", recent && !tickOk ? detail + " · 가격 확인 안 됨" : detail);
    }

    private static Map<String, Object> comp(String id, String state, String detail) {
        return Map.of("id", id, "state", state, "detail", detail);
    }
}
