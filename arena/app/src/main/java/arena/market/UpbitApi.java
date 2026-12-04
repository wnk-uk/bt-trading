package arena.market;

import java.time.Instant;
import java.util.List;

/** Upbit public quotation API (no key, read-only). Separate interface so tests can use a fake exchange. */
public interface UpbitApi {
    /** All listed KRW market codes. */
    List<String> krwMarkets();

    /** Up to 200 hourly bars strictly before {@code to} (null = now), newest first. May include the bar still in progress. */
    List<Candle> hourCandles(String market, Instant to);

    /** Same contract for 1-minute bars. Minutes without trades have no bar. */
    List<Candle> minuteCandles(String market, Instant to);
}
