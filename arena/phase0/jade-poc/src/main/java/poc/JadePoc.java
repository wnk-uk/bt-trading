package poc;

import jade.core.AID;
import jade.core.Agent;
import jade.core.Profile;
import jade.core.ProfileImpl;
import jade.core.behaviours.CyclicBehaviour;
import jade.core.behaviours.TickerBehaviour;
import jade.lang.acl.ACLMessage;
import jade.wrapper.AgentController;
import jade.wrapper.ContainerController;

import java.lang.management.ManagementFactory;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Phase 0 JADE PoC: 200 investor agents, shared snapshot broadcast, async (fake) inference
 * delivered back through the O2A queue so behaviours never block, kill/recreate lifecycle.
 */
public class JadePoc {
    static final int N = Integer.getInteger("agents", 200);
    static final int ROUNDS = Integer.getInteger("rounds", 20);
    static final long PERIOD_MS = Long.getLong("period", 500);

    // shared fake "inference server": bounded queue, 1 slot like a single GPU
    static final ThreadPoolExecutor INFER = new ThreadPoolExecutor(1, 1, 0, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<>(200), new ThreadPoolExecutor.AbortPolicy());

    static final AtomicLong delivered = new AtomicLong(), decided = new AtomicLong(),
            skippedInFlight = new AtomicLong(), rejected = new AtomicLong(), replies = new AtomicLong(),
            maxBehaviourNanos = new AtomicLong();
    static final List<Long> deliveryMicros = Collections.synchronizedList(new ArrayList<>());
    static volatile CountDownLatch roundDone;

    public static class Investor extends Agent {
        private boolean inFlight;

        @Override protected void setup() {
            setEnabledO2ACommunication(true, 0);
            addBehaviour(new CyclicBehaviour(this) {
                @Override public void action() {
                    long t0 = System.nanoTime();
                    Object done = getO2AObject();
                    if (done != null) { // inference result: reply decision
                        inFlight = false;
                        decided.incrementAndGet();
                        ACLMessage r = new ACLMessage(ACLMessage.PROPOSE);
                        r.addReceiver(new AID("market", AID.ISLOCALNAME));
                        r.setContent("decision:" + done);
                        send(r);
                    }
                    ACLMessage m = receive();
                    if (m != null) {
                        String[] p = m.getContent().split(":");
                        deliveryMicros.add((System.nanoTime() - Long.parseLong(p[2])) / 1000);
                        delivered.incrementAndGet();
                        if (inFlight) skippedInFlight.incrementAndGet();
                        else {
                            inFlight = true;
                            String seq = p[1];
                            Agent self = myAgent;
                            try {
                                INFER.execute(() -> {
                                    try { Thread.sleep(2); } catch (InterruptedException ignored) { }
                                    try { self.putO2AObject(seq, false); } catch (InterruptedException ignored) { }
                                });
                            } catch (RejectedExecutionException e) { // overload => skip decision
                                inFlight = false;
                                rejected.incrementAndGet();
                            }
                        }
                    }
                    maxBehaviourNanos.accumulateAndGet(System.nanoTime() - t0, Math::max);
                    if (done == null && m == null) block();
                }
            });
        }
    }

    public static class Market extends Agent {
        @Override protected void setup() {
            addBehaviour(new CyclicBehaviour(this) {
                @Override public void action() {
                    if (receive() != null) replies.incrementAndGet(); else block();
                }
            });
        }
        void broadcast(int seq) {
            ACLMessage m = new ACLMessage(ACLMessage.INFORM);
            for (int i = 0; i < N; i++) m.addReceiver(new AID("inv" + i, AID.ISLOCALNAME));
            m.setContent("snap:" + seq + ":" + System.nanoTime());
            send(m);
        }
    }

    static double pct(List<Long> xs, double q) {
        List<Long> s; synchronized (xs) { s = new ArrayList<>(xs); }
        Collections.sort(s);
        return s.isEmpty() ? 0 : s.get((int) Math.min(s.size() - 1, Math.floor(q * s.size()))) / 1000.0;
    }

    static void report(String label) {
        Runtime rt = Runtime.getRuntime();
        System.out.printf("[%s] threads=%d heapUsedMB=%d delivered=%d decided=%d skippedInFlight=%d rejected=%d replies=%d deliveryP50=%.2fms P95=%.2fms max=%.2fms maxBehaviour=%.2fms%n",
                label, ManagementFactory.getThreadMXBean().getThreadCount(), (rt.totalMemory() - rt.freeMemory()) >> 20,
                delivered.get(), decided.get(), skippedInFlight.get(), rejected.get(), replies.get(),
                pct(deliveryMicros, 0.5), pct(deliveryMicros, 0.95), pct(deliveryMicros, 1.0), maxBehaviourNanos.get() / 1e6);
    }

    static void runRounds(Market market, int rounds) throws Exception {
        for (int s = 0; s < rounds; s++) { market.broadcast(s); Thread.sleep(PERIOD_MS); }
        Thread.sleep(1000); // drain
    }

    public static void main(String[] args) throws Exception {
        System.out.println("java " + System.getProperty("java.version") + " agents=" + N + " rounds=" + ROUNDS);
        jade.core.Runtime rt = jade.core.Runtime.instance();
        rt.setCloseVM(false);
        Profile p = new ProfileImpl();
        p.setParameter(Profile.GUI, "false");
        p.setParameter(Profile.LOCAL_HOST, "127.0.0.1");
        p.setParameter("nomtp", "true");
        ContainerController main = rt.createMainContainer(p);

        long t0 = System.nanoTime();
        Market market = new Market();
        main.acceptNewAgent("market", market).start();
        List<AgentController> ctl = new ArrayList<>();
        for (int i = 0; i < N; i++) { AgentController a = main.createNewAgent("inv" + i, Investor.class.getName(), null); a.start(); ctl.add(a); }
        System.out.printf("startup %d agents: %.0f ms%n", N, (System.nanoTime() - t0) / 1e6);
        report("after-start");

        runRounds(market, ROUNDS);
        report("rounds");
        long expected = (long) N * ROUNDS;
        System.out.printf("check1 delivered==expected: %s (%d/%d), decided+rejected+skipped==delivered: %s, replies==decided: %s%n",
                delivered.get() == expected, delivered.get(), expected,
                decided.get() + rejected.get() + skippedInFlight.get() == delivered.get(), replies.get() == decided.get());

        // lifecycle: kill 20 agents and recreate with the same names, then run again
        Random rnd = new Random(1);
        long killT = System.nanoTime();
        for (int k = 0; k < 20; k++) {
            int i = rnd.nextInt(N);
            try { ctl.get(i).kill(); } catch (Exception ignored) { }
            Thread.sleep(20);
            AgentController a = main.createNewAgent("inv" + i, Investor.class.getName(), null); a.start(); ctl.set(i, a);
        }
        System.out.printf("kill+recreate 20: %.0f ms%n", (System.nanoTime() - killT) / 1e6);
        long before = delivered.get();
        runRounds(market, 5);
        System.out.printf("check2 after recreate delivered==%d: %s (%d)%n", N * 5, delivered.get() - before == N * 5L, delivered.get() - before);
        report("after-recreate");

        long killC = System.nanoTime();
        main.kill();
        INFER.shutdown();
        System.out.printf("container shutdown: %.0f ms, threads after=%d%n", (System.nanoTime() - killC) / 1e6, ManagementFactory.getThreadMXBean().getThreadCount());
        System.exit(0);
    }
}
