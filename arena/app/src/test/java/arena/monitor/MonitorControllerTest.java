package arena.monitor;

import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/** Monitor page and API over a real HTTP port against the test DB. Ollama/GPU may be absent: only shape is asserted for them. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class MonitorControllerTest {
    @LocalServerPort int port;
    final HttpClient http = HttpClient.newHttpClient();

    HttpResponse<String> get(String path) throws Exception {
        return http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + path)).timeout(Duration.ofSeconds(10)).build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @Test void snapshotHasEveryArchitectureComponentAndLiveDbState() throws Exception {
        HttpResponse<String> r = get("/api/monitor");
        assertThat(r.statusCode()).isEqualTo(200);
        JsonNode s = JsonMapper.builder().build().readTree(r.body());
        List<String> ids = new ArrayList<>();
        for (JsonNode c : s.get("components")) ids.add(c.get("id").asString());
        assertThat(ids).containsExactly("upbit", "collector", "minute", "postgres", "signals", "investors", "ollama", "paper", "monitor");
        assertThat(s.at("/data/up").asBoolean()).isTrue();
        assertThat(s.at("/components/3/state").asString()).isEqualTo("ok"); // postgres
        assertThat(s.at("/components/1/state").asString()).isEqualTo("off"); // collector disabled in tests
        assertThat(s.at("/collector/enabled").asBoolean()).isFalse();
        assertThat(s.at("/components/5/state").asString()).isEqualTo("off"); // investors disabled in tests
        assertThat(s.at("/league/enabled").asBoolean()).isFalse();
        assertThat(s.at("/ollama/up").isBoolean()).isTrue();
        assertThat(s.at("/resources/cores").asInt()).isPositive();
    }

    @Test void rootPointsToTheNextJsMonitor() throws Exception {
        HttpResponse<String> r = get("/");
        assertThat(r.statusCode()).isEqualTo(200);
        assertThat(r.body()).contains("http://localhost:3000/monitor");
    }

    /** The screen at localhost:3000/monitor reads this API from the browser: allowed for the local Next.js origins only. */
    @Test void apiIsReadableFromTheNextJsOriginOnly() throws Exception {
        for (String origin : new String[] {"http://localhost:3000", "http://127.0.0.1:3000"}) {
            HttpResponse<String> r = http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/monitor"))
                    .header("Origin", origin).timeout(Duration.ofSeconds(10)).build(), HttpResponse.BodyHandlers.ofString());
            assertThat(r.statusCode()).isEqualTo(200);
            assertThat(r.headers().firstValue("Access-Control-Allow-Origin")).hasValue(origin);
        }
        HttpResponse<String> other = http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/monitor"))
                .header("Origin", "http://example.com").timeout(Duration.ofSeconds(10)).build(), HttpResponse.BodyHandlers.ofString());
        assertThat(other.statusCode()).isEqualTo(403);
        assertThat(other.headers().firstValue("Access-Control-Allow-Origin")).isEmpty();
    }

    @Test void streamSendsSnapshotImmediately() throws Exception {
        HttpResponse<InputStream> r = http.send(HttpRequest.newBuilder(URI.create("http://127.0.0.1:" + port + "/api/monitor/stream")).build(),
                HttpResponse.BodyHandlers.ofInputStream());
        assertThat(r.headers().firstValue("content-type").orElse("")).startsWith("text/event-stream");
        try (BufferedReader in = new BufferedReader(new InputStreamReader(r.body()))) {
            assertThat(in.readLine()).isEqualTo("event:snapshot");
            String data = in.readLine();
            assertThat(data).startsWith("data:").contains("\"components\"");
        }
    }
}
