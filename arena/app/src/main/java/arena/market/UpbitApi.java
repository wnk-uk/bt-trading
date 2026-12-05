package arena.market;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;

/** Upbit public quotation API (no key, read-only). Separate interface so tests can use a fake exchange. */
public interface UpbitApi {
    /** All listed KRW market codes. */
    List<String> krwMarkets();

    /** Up to 200 hourly bars strictly before {@code to} (null = now), newest first. May include the bar still in progress. */
    List<Candle> hourCandles(String market, Instant to);

    /** Same contract for 1-minute bars. Minutes without trades have no bar. */
    List<Candle> minuteCandles(String market, Instant to);

    /** Up to 200 daily bars (UTC days, open = 00:00 UTC) strictly before {@code to}, newest first. May include today. */
    List<Candle> dayCandles(String market, Instant to);

    /** Last trade price per market. Every market must be listed: one delisted code makes Upbit reject the whole request. */
    default Map<String, BigDecimal> tickers(List<String> markets) { throw new UnsupportedOperationException("tickers"); }
}
