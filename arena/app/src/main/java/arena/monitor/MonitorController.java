package arena.monitor;

import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.context.annotation.Configuration;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

/** Monitor API: one snapshot (GET /api/monitor) or a live stream pushed every 3 s (GET /api/monitor/stream, SSE). */
@RestController
@Configuration
@EnableScheduling
@ConditionalOnWebApplication // one-off command runs (web-application-type=none) must not keep a push scheduler alive
public class MonitorController {
    static final int MAX_CLIENTS = 8;
    private final MonitorService monitor;
    private final List<SseEmitter> clients = new CopyOnWriteArrayList<>();

    public MonitorController(MonitorService monitor) { this.monitor = monitor; }

    @GetMapping("/api/monitor")
    public Map<String, Object> snapshot() { return monitor.snapshot(); }

    @GetMapping("/api/monitor/stream")
    public SseEmitter stream() throws Exception {
        SseEmitter e = new SseEmitter(0L); // no timeout; removed when the browser goes away
        if (clients.size() >= MAX_CLIENTS) { e.completeWithError(new IllegalStateException("too many monitor clients")); return e; }
        e.onCompletion(() -> clients.remove(e));
        e.onTimeout(() -> clients.remove(e));
        e.onError(x -> clients.remove(e));
        e.send(SseEmitter.event().name("snapshot").data(monitor.snapshot()));
        clients.add(e);
        return e;
    }

    @Scheduled(fixedDelay = 3000)
    void push() {
        if (clients.isEmpty()) return;
        Map<String, Object> s = monitor.snapshot();
        for (SseEmitter e : clients) {
            try { e.send(SseEmitter.event().name("snapshot").data(s)); }
            catch (Exception x) { clients.remove(e); }
        }
    }
}
