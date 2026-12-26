package dev.tranzscriber.worker;

import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.inject.Produces;
import jakarta.inject.Inject;
import org.eclipse.microprofile.health.HealthCheck;
import org.eclipse.microprofile.health.HealthCheckResponse;
import org.eclipse.microprofile.health.Liveness;
import org.eclipse.microprofile.health.Readiness;
import org.eclipse.microprofile.health.Startup;

/**
 * What Kubernetes asks, and what each answer means here.
 *
 * <ul>
 *   <li><b>Started</b>: the engine's self-test passed. Until then the other probes are not run.
 *   <li><b>Live</b>: the worker loop's thread exists. If not, restarting the pod is the fix.
 *   <li><b>Ready</b>: the control plane is answering this worker. A restart would not help
 *       if it is not, so this must not be a liveness condition. Nothing routes traffic to the
 *       pod; readiness only tells a roll-out whether the new version works.
 * </ul>
 */
@ApplicationScoped
public class Health {
    @Inject
    WorkerLoop loop;

    @Produces
    @Startup
    HealthCheck selfTest() {
        return () -> HealthCheckResponse.named("engine-self-test").status(loop.selfTestPassed()).build();
    }

    @Produces
    @Liveness
    HealthCheck loopAlive() {
        return () -> HealthCheckResponse.named("worker-loop").status(loop.alive()).build();
    }

    @Produces
    @Readiness
    HealthCheck controlPlane() {
        return () -> HealthCheckResponse.named("control-plane").status(loop.connected()).build();
    }
}
