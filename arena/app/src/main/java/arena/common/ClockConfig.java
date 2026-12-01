package arena.common;

import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

import java.time.Clock;

/** All time reads go through an injected {@link Clock}: system clock for live, {@link ReplayClock} for replay/tests. */
@Configuration
public class ClockConfig {
    @Bean @ConditionalOnMissingBean
    public Clock clock() { return Clock.systemUTC(); }
}
