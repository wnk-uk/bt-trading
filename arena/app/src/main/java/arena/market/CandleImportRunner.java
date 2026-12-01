package arena.market;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.math.BigDecimal;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * One-off history import: bt's SQLite hourly candles (data/bt.db, table candles_1h, keys 'yyyy-mm-ddTHH:00Z')
 * into market_candle. Read-only on bt.db, idempotent (on conflict do nothing). Run with --import-bt.
 */
@Component
public class CandleImportRunner implements ApplicationRunner {
    private static final Logger log = LoggerFactory.getLogger(CandleImportRunner.class);
    private static final int BATCH = 5_000;
    private final JdbcTemplate pg;
    private final String btDb;

    public CandleImportRunner(JdbcTemplate pg, @Value("${arena.bt-db}") String btDb) {
        this.pg = pg;
        this.btDb = btDb;
    }

    @Override
    public void run(ApplicationArguments args) throws Exception {
        if (!args.containsOption("import-bt")) return;
        long t0 = System.currentTimeMillis();
        String sql = "insert into market_candle (market, interval, open_time, open, high, low, close, volume, value, source) "
                + "values (?, '1h', ?, ?, ?, ?, ?, ?, ?, 'bt-import') on conflict do nothing";
        long read = 0;
        try (Connection lite = DriverManager.getConnection("jdbc:sqlite:file:" + btDb + "?mode=ro");
             PreparedStatement st = lite.prepareStatement("select market, date, open, high, low, close, volume, value from candles_1h order by market, date");
             ResultSet rs = st.executeQuery()) {
            List<Object[]> batch = new ArrayList<>(BATCH);
            while (rs.next()) {
                batch.add(new Object[]{rs.getString(1), Timestamp.from(Instant.parse(rs.getString(2).replace(":00Z", ":00:00Z"))),
                        num(rs, 3), num(rs, 4), num(rs, 5), num(rs, 6), num(rs, 7), num(rs, 8)});
                if (batch.size() == BATCH) { pg.batchUpdate(sql, batch); read += batch.size(); batch.clear(); }
            }
            if (!batch.isEmpty()) { pg.batchUpdate(sql, batch); read += batch.size(); }
        }
        Long total = pg.queryForObject("select count(*) from market_candle where interval = '1h'", Long.class);
        log.info("bt import: read {} rows, market_candle(1h) now {} rows, {} s", read, total, (System.currentTimeMillis() - t0) / 1000);
    }

    /** SQLite REAL -> exact decimal of the stored double (no binary-float artifacts beyond the source). */
    private static BigDecimal num(ResultSet rs, int i) throws java.sql.SQLException {
        String s = rs.getString(i);
        return s == null ? BigDecimal.ZERO : new BigDecimal(s);
    }
}
