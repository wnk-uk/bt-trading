package poc;

import jade.core.AID;
import jade.core.Agent;
import jade.core.Profile;
import jade.core.ProfileImpl;
import jade.core.behaviours.CyclicBehaviour;
import jade.lang.acl.ACLMessage;
import jade.wrapper.ContainerController;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Select;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.ai.chat.client.ChatClient;
import org.springframework.ai.converter.BeanOutputConverter;
import org.springframework.ai.ollama.api.OllamaChatOptions;
import org.springframework.boot.CommandLineRunner;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.concurrent.*;

/** Phase 0 compatibility PoC: Spring Boot 4.1 + Spring AI 2.1 (Ollama, JSON schema output) + MyBatis/PostgreSQL + JADE bridge. */
@SpringBootApplication
public class App implements CommandLineRunner {
    static final Logger log = LoggerFactory.getLogger(App.class);

    public static void main(String[] args) { SpringApplication.run(App.class, args); }

    public record Decision(String action, String symbol, double confidence, String reason, String snapshotId) { }

    @Mapper
    public interface Probe { @Select("select version()") String version(); }

    /** Bounded async LLM gateway: 1 slot, bounded queue, deadline. Never called on a JADE thread synchronously. */
    @Service
    public static class LlmGateway {
        private final ChatClient chat;
        private final BeanOutputConverter<Decision> conv = new BeanOutputConverter<>(Decision.class);
        private final ThreadPoolExecutor pool = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(200));
        LlmGateway(ChatClient.Builder b) { this.chat = b.build(); }

        public CompletableFuture<Decision> decide(String snapshotId, String market) {
            return CompletableFuture.supplyAsync(() -> {
                String json = chat.prompt()
                        .system("You are a simulated investor. Reply JSON only. action is BUY, SELL or HOLD. Echo snapshotId. reason in Korean under 200 chars.")
                        .user("snapshotId: " + snapshotId + "\nMARKET: " + market + " close=1000 1h=+0.8% 24h=+3.1% vsMA20=+1.2% value24h=420억\nHOLDINGS: none\nCASH: 1000000 KRW")
                        .options(OllamaChatOptions.builder().format(conv.getJsonSchemaMap()).numCtx(2048).numPredict(128).temperature(0.2).disableThinking())
                        .call().content();
                return conv.convert(json);
            }, pool).orTimeout(60, TimeUnit.SECONDS);
        }
    }

    /** JADE agents are not Spring beans: a static bridge hands them the gateway. */
    static volatile LlmGateway BRIDGE;
    static final CountDownLatch AGENT_DONE = new CountDownLatch(3);
    static final List<String> AGENT_RESULTS = new CopyOnWriteArrayList<>();

    public static class Investor extends Agent {
        @Override protected void setup() {
            setEnabledO2ACommunication(true, 0);
            addBehaviour(new CyclicBehaviour(this) {
                @Override public void action() {
                    Object r = getO2AObject();
                    if (r != null) { AGENT_RESULTS.add(getLocalName() + " -> " + r); AGENT_DONE.countDown(); }
                    ACLMessage m = receive();
                    if (m != null) {
                        Agent self = myAgent;
                        long t = System.nanoTime();
                        BRIDGE.decide(m.getContent(), "KRW-ETH").whenComplete((d, e) -> {
                            try { self.putO2AObject(e != null ? "ERROR " + e : d.toString(), false); } catch (InterruptedException ignored) { }
                        });
                        log.info("{} submitted inference in {} us (behaviour not blocked)", getLocalName(), (System.nanoTime() - t) / 1000);
                    }
                    if (r == null && m == null) block();
                }
            });
        }
    }

    private final Probe probe;
    private final LlmGateway gateway;
    App(Probe probe, LlmGateway gateway) { this.probe = probe; this.gateway = gateway; }

    @Override public void run(String... args) throws Exception {
        log.info("java={} postgres={}", System.getProperty("java.version"), probe.version());

        int valid = 0;
        for (int i = 0; i < 5; i++) {
            long t = System.nanoTime();
            Decision d = gateway.decide("snap-" + i, "KRW-SOL").get();
            boolean ok = List.of("BUY", "SELL", "HOLD").contains(d.action()) && ("snap-" + i).equals(d.snapshotId()) && d.confidence() >= 0 && d.confidence() <= 1;
            if (ok) valid++;
            log.info("spring-ai #{} {} ms valid={} {}", i, (System.nanoTime() - t) / 1_000_000, ok, d);
        }
        log.info("spring-ai structured output valid {}/5", valid);

        BRIDGE = gateway;
        jade.core.Runtime rt = jade.core.Runtime.instance();
        rt.setCloseVM(false);
        Profile p = new ProfileImpl();
        p.setParameter(Profile.GUI, "false");
        p.setParameter(Profile.LOCAL_HOST, "127.0.0.1");
        p.setParameter("nomtp", "true");
        ContainerController c = rt.createMainContainer(p);
        for (int i = 0; i < 3; i++) c.createNewAgent("inv" + i, Investor.class.getName(), null).start();
        Thread.sleep(500);
        Agent sender = new Agent();
        c.acceptNewAgent("market", sender).start();
        Thread.sleep(200);
        for (int i = 0; i < 3; i++) {
            ACLMessage m = new ACLMessage(ACLMessage.INFORM);
            m.addReceiver(new AID("inv" + i, AID.ISLOCALNAME));
            m.setContent("snap-jade-" + i);
            sender.send(m);
        }
        boolean done = AGENT_DONE.await(120, TimeUnit.SECONDS);
        AGENT_RESULTS.forEach(r -> log.info("jade-bridge {}", r));
        log.info("jade-bridge all results back: {}", done);
        c.kill();
        System.exit(0);
    }
}
