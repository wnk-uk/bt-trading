package arena.monitor;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.servlet.config.annotation.CorsRegistry;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * The monitor screen lives in the bt Next.js app (localhost:3000/monitor, decided 2026-12-06); its browser page reads
 * this read-only monitor API across origins. Only GET on /api/monitor/** and only from the local Next.js origins.
 */
@Configuration
public class MonitorCors implements WebMvcConfigurer {
    static final String[] ORIGINS = {"http://localhost:3000", "http://127.0.0.1:3000"};

    @Override
    public void addCorsMappings(CorsRegistry registry) {
        registry.addMapping("/api/monitor/**").allowedOrigins(ORIGINS).allowedMethods("GET");
    }
}
