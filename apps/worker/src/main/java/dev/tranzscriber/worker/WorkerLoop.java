package dev.tranzscriber.worker;

import dev.tranzscriber.worker.engine.Engine;
import dev.tranzscriber.worker.engine.FakeEngine;
import dev.tranzscriber.worker.engine.WhisperEngine;
import io.micrometer.core.instrument.MeterRegistry;
import io.quarkus.runtime.ShutdownEvent;
import io.quarkus.runtime.StartupEvent;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.enterprise.event.Observes;
import jakarta.inject.Inject;
import java.io.IOException;
import java.net.InetAddress;
import java.nio.file.Files;
import java.time.Duration;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** The worker's main loop and its lifecycle: start with the application, stop gracefully with it. */
@ApplicationScoped
public class WorkerLoop {
    public static final String PIPELINE_VERSION = "whisper.cpp-1.9.6";

    private static final Duration IDLE_POLL_MIN = Duration.ofSeconds(5);
    private static final Duration IDLE_POLL_MAX = Duration.ofSeconds(30);

    @Inject
    WorkerConfig config;

    @Inject
    MeterRegistry metrics;

    private final CountDownLatch stopRequested = new CountDownLatch(1);
    private final AtomicBoolean busy = new AtomicBoolean();
    private volatile boolean selfTestPassed;
    private volatile Instant lastContact = Instant.EPOCH;
    private Thread thread;

    void onStart(@Observes StartupEvent event) {
        if (!config.autostart()) return;
        thread = Thread.ofPlatform().name("worker-loop").start(this::run);
    }

    /**
     * Kubernetes sends SIGTERM on every roll-out and node drain. Quarkus turns that into
     * this event and waits for it to return. The loop stops claiming at once; a job in
     * hand is finished and submitted first, so a roll-out never throws work away.
     */
    void onStop(@Observes ShutdownEvent event) throws InterruptedException {
        if (thread == null) return;
        WorkerLog.event("shutdown_requested");
        stopRequested.countDown();
        thread.join();
        WorkerLog.event("worker_stopped");
    }

    public boolean alive() {
        return thread != null && thread.isAlive();
    }

    public boolean selfTestPassed() {
        return selfTestPassed;
    }

    /** True if the control plane answered recently, or a job is in hand (a busy worker does not poll). */
    public boolean connected() {
        return busy.get() || Duration.between(lastContact, Instant.now()).compareTo(Duration.ofMinutes(2)) < 0;
    }

    private void run() {
        try {
            Engine engine = switch (config.engine()) {
                case "fake" -> new FakeEngine(Long.getLong("tz.fake-delay-ms", 0));
                case "whisper" -> new WhisperEngine(config.modelsDir(), config.model(), config.threads(), config.workDir());
                default -> throw new IllegalArgumentException("unknown engine: " + config.engine());
            };
            engine.selfTest();
            selfTestPassed = true;

            String token = Files.readString(config.tokenFile()).strip();
            List<String> identities = Files.readAllLines(config.identityFile()).stream()
                    .map(String::strip).filter(l -> !l.isEmpty() && !l.startsWith("#")).toList();
            if (identities.isEmpty()) throw new IllegalStateException("no identities in " + config.identityFile());

            // A fresh id per process. The token identifies the pool; this identifies the lease
            // holder, so a replacement pod is never mistaken for the one it replaces.
            byte[] random = new byte[4];
            new java.security.SecureRandom().nextBytes(random);
            String instance = InetAddress.getLocalHost().getHostName() + "-" + HexFormat.of().formatHex(random);
            String arch = System.getProperty("os.arch");

            ControlPlane controlPlane = new ControlPlane(config.apiUrl(), token, instance, PIPELINE_VERSION + "/" + config.model());
            Spool spool = new Spool(config.spoolDir());
            Files.createDirectories(config.workDir());
            Pipeline pipeline = new Pipeline(controlPlane, engine, identities, config.workDir(), spool,
                    Duration.ofSeconds(30), Duration.ofSeconds(15));
            metrics.gauge("tz_worker_busy", busy, b -> b.get() ? 1 : 0);
            WorkerLog.started(instance, engine.name(), arch);

            Duration delay = IDLE_POLL_MIN;
            while (stopRequested.getCount() > 0) {
                // Results left over from an earlier outage, or an earlier life of this pod, go first.
                for (String jobId : spool.pending()) {
                    String outcome = pipeline.submit(jobId, null, 1);
                    WorkerLog.event("spool_flush_" + outcome, jobId);
                }
                Optional<Job> claimed;
                try {
                    claimed = controlPlane.claim(arch);
                    lastContact = Instant.now();
                } catch (IOException e) {
                    WorkerLog.problem("claim_failed", e);
                    claimed = Optional.empty();
                }
                if (claimed.isEmpty()) {
                    // Sleeps until the delay passes or shutdown is requested, whichever is first.
                    stopRequested.await(delay.toMillis(), TimeUnit.MILLISECONDS);
                    delay = delay.multipliedBy(3).dividedBy(2).compareTo(IDLE_POLL_MAX) > 0 ? IDLE_POLL_MAX : delay.multipliedBy(3).dividedBy(2);
                    continue;
                }
                Job job = claimed.get();
                WorkerLog.claimed(job);
                busy.set(true);
                long started = System.nanoTime();
                Pipeline.Outcome outcome;
                try {
                    outcome = pipeline.process(job);
                } finally {
                    busy.set(false);
                    lastContact = Instant.now();
                }
                double seconds = (System.nanoTime() - started) / 1e9;
                WorkerLog.finished(job, outcome.name(), seconds, outcome.audioSeconds());
                String kind = outcome.name().split(":")[0]; // keeps the label's value set small
                metrics.counter("tz_jobs_total", "outcome", kind).increment();
                metrics.timer("tz_job_seconds", "outcome", kind).record(Duration.ofMillis((long) (seconds * 1000)));
                if (outcome.audioSeconds() != null && kind.equals("stored")) {
                    metrics.counter("tz_audio_seconds_total").increment(outcome.audioSeconds());
                }
                delay = IDLE_POLL_MIN; // there may be more work: ask again soon
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            // Start-up failed (self-test, missing secret). The liveness probe will see the
            // dead thread and Kubernetes will restart the pod with back-off.
            WorkerLog.problem("worker_fatal", e);
        }
    }
}
