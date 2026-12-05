package arena.agent;

import jade.core.Profile;
import jade.core.ProfileImpl;
import jade.wrapper.ContainerController;

/**
 * The one in-process JADE main container of this JVM (the JADE runtime is a JVM singleton). Started on first use, local
 * only: no GUI, no message transport (MTP), intra-platform port (JICP 1099) bound to 127.0.0.1. All JADE API use stays in this package.
 */
public final class AgentPlatform {
    private static ContainerController main;

    private AgentPlatform() {}

    public static synchronized ContainerController container() {
        if (main == null) {
            jade.core.Runtime rt = jade.core.Runtime.instance();
            rt.setCloseVM(false);
            Profile p = new ProfileImpl();
            p.setParameter(Profile.GUI, "false");
            p.setParameter(Profile.LOCAL_HOST, "127.0.0.1");
            p.setParameter("nomtp", "true");
            // without this the JICP server listens on 0.0.0.0:1099 even with LOCAL_HOST set (measured 2026-12-05)
            p.setParameter("jade_imtp_leap_JICP_JICPServer_acceptlocalhostonly", "true");
            main = rt.createMainContainer(p);
            if (main == null) throw new IllegalStateException("JADE main container did not start");
        }
        return main;
    }
}
