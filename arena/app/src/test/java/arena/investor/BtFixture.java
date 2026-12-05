package arena.investor;

import arena.signal.SignalContext;
import arena.technique.TechniqueStats;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.InputStream;
import java.io.UncheckedIOException;
import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;

/** The bt fixture markets (techniques-bt.json.gz) as replay input: hourly bars + BTC flags and the chooser built from them. */
public final class BtFixture {
    public static final Map<String, MarketSnapshot.Market> markets;
    public static final TechniqueChooser chooser;
    public static final List<TechniqueStats.Stat> stats;   // catalog order
    public static final Instant asOf;               // last bar; a replay stops one bar earlier (the close trades at the next open)

    static {
        JsonNode root;
        try (InputStream in = new GZIPInputStream(BtFixture.class.getResourceAsStream("/techniques-bt.json.gz"))) { root = JsonMapper.builder().build().readTree(in); }
        catch (IOException e) { throw new UncheckedIOException(e); }
        asOf = hour(root.get("asOf").asString());
        TechniqueStats ts = new TechniqueStats(asOf);
        Map<String, MarketSnapshot.Market> m = new LinkedHashMap<>();
        for (JsonNode mk : root.get("markets")) {
            List<SignalContext.Bar> bars = new ArrayList<>();
            for (JsonNode b : mk.get("bars"))
                bars.add(new SignalContext.Bar(hour(b.get(0).asString()).getEpochSecond(), d(b.get(1)), d(b.get(2)), d(b.get(3)), d(b.get(4)), d(b.get(5))));
            Boolean[] bull = new Boolean[bars.size()];
            for (int i = 0; i < bull.length; i++) { JsonNode v = mk.get("bull").get(i); bull[i] = v.isNull() ? null : v.asBoolean(); }
            SignalContext x = new SignalContext(mk.get("market").asString(), bars);
            ts.add(x, bull);
            m.put(x.market, new MarketSnapshot.Market(x, bull));
        }
        markets = Collections.unmodifiableMap(m);
        stats = ts.result();
        chooser = new TechniqueChooser(stats);
    }

    private BtFixture() {}

    /** A session's orders with their fills, in order, without ids (comparable across sessions). */
    public static List<String> orders(JdbcTemplate db, long session) {
        return db.query("""
                select o.agent_id, o.market, o.side, o.status, o.decision_time, f.fill_price, f.qty, f.fee_krw
                from trade_order o left join trade_fill f on f.order_id = o.id where o.session_id = ? order by o.id""",
                (rs, i) -> rs.getInt(1) + " " + rs.getString(2) + " " + rs.getString(3) + " " + rs.getString(4) + " " + rs.getTimestamp(5).toInstant()
                        + " " + rs.getBigDecimal(6) + " " + rs.getBigDecimal(7) + " " + rs.getBigDecimal(8), session);
    }

    public static List<String> balances(JdbcTemplate db, long session) {
        return db.query("select agent_id, cash from portfolio where session_id = ? order by agent_id", (rs, i) -> rs.getInt(1) + " " + rs.getBigDecimal(2), session);
    }

    static Instant hour(String key) { return Instant.parse(key.replace(":00Z", ":00:00Z")); }
    static double d(JsonNode n) { return Double.parseDouble(n.asString()); }
}
