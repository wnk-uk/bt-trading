package arena.market;

import org.springframework.stereotype.Component;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.IOException;
import java.math.BigDecimal;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Rate-limited (candle group limit 10 req/s) client with backoff retry on network errors, 429 and 5xx. */
@Component
public class UpbitHttpClient implements UpbitApi {
    private static final String BASE = "https://api.upbit.com/v1";
    private static final long MIN_INTERVAL_MS = 110;
    private static final int RETRIES = 5;
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(10)).build();
    private final JsonMapper json = JsonMapper.builder().enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS).build();
    private long last;

    @Override
    public List<String> krwMarkets() {
        List<String> out = new ArrayList<>();
        for (JsonNode m : get("/market/all")) {
            String code = m.get("market").asString();
            if (code.startsWith("KRW-")) out.add(code);
        }
        return out;
    }

    @Override
    public List<Candle> hourCandles(String market, Instant to) { return candles("minutes/60", market, to); }

    @Override
    public List<Candle> minuteCandles(String market, Instant to) { return candles("minutes/1", market, to); }

    @Override
    public List<Candle> dayCandles(String market, Instant to) { return candles("days", market, to); }

    @Override
    public Map<String, BigDecimal> tickers(List<String> markets) {
        Map<String, BigDecimal> out = new LinkedHashMap<>();
        for (int k = 0; k < markets.size(); k += 100) // bt: 100 codes per request
            for (JsonNode t : get("/ticker?markets=" + enc(String.join(",", markets.subList(k, Math.min(markets.size(), k + 100))))))
                out.put(t.get("market").asString(), t.get("trade_price").decimalValue());
        return out;
    }

    private List<Candle> candles(String unit, String market, Instant to) {
        String q = "/candles/" + unit + "?count=200&market=" + enc(market) + (to == null ? "" : "&to=" + enc(to.toString()));
        List<Candle> out = new ArrayList<>();
        for (JsonNode c : get(q)) {
            Instant open = LocalDateTime.parse(c.get("candle_date_time_utc").asString()).toInstant(ZoneOffset.UTC);
            out.add(new Candle(market, open, c.get("opening_price").decimalValue(), c.get("high_price").decimalValue(),
                    c.get("low_price").decimalValue(), c.get("trade_price").decimalValue(),
                    c.get("candle_acc_trade_volume").decimalValue(), c.get("candle_acc_trade_price").decimalValue()));
        }
        return out;
    }

    private JsonNode get(String path) {
        HttpRequest req = HttpRequest.newBuilder(URI.create(BASE + path)).timeout(Duration.ofSeconds(15))
                .header("accept", "application/json").GET().build();
        for (int attempt = 0; ; attempt++) {
            pace();
            String problem;
            try {
                HttpResponse<String> res = http.send(req, HttpResponse.BodyHandlers.ofString());
                if (res.statusCode() == 200) return json.readTree(res.body());
                problem = "Upbit " + res.statusCode() + " " + path + ": " + res.body();
                if (res.statusCode() != 429 && res.statusCode() < 500) throw new IllegalStateException(problem);
            } catch (IOException e) {
                problem = "Upbit " + path + ": " + e;
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("interrupted", e);
            }
            if (attempt >= RETRIES) throw new IllegalStateException(problem);
            sleep(1000L * (attempt + 1));
        }
    }

    private synchronized void pace() {
        long wait = last + MIN_INTERVAL_MS - System.currentTimeMillis();
        if (wait > 0) sleep(wait);
        last = System.currentTimeMillis();
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); }
        catch (InterruptedException e) { Thread.currentThread().interrupt(); throw new IllegalStateException("interrupted", e); }
    }

    private static String enc(String s) { return URLEncoder.encode(s, StandardCharsets.UTF_8); }
}
