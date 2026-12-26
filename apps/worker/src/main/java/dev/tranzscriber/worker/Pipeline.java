package dev.tranzscriber.worker;

import dev.tranzscriber.worker.ControlPlane.Completion;
import dev.tranzscriber.worker.ControlPlane.Heartbeat;
import dev.tranzscriber.worker.engine.Engine;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** Processes one claimed job: fetch, decrypt, transcribe, seal, submit. */
public class Pipeline {
    private final ControlPlane controlPlane;
    private final Engine engine;
    private final List<String> identities;
    private final Path workDir;
    private final Spool spool;
    private final Duration heartbeatEvery;
    private final Duration submitRetryEvery;

    public Pipeline(ControlPlane controlPlane, Engine engine, List<String> identities, Path workDir, Spool spool,
            Duration heartbeatEvery, Duration submitRetryEvery) {
        this.controlPlane = controlPlane;
        this.engine = engine;
        this.identities = identities;
        this.workDir = workDir;
        this.spool = spool;
        this.heartbeatEvery = heartbeatEvery;
        this.submitRetryEvery = submitRetryEvery;
    }

    public record Outcome(String name, Integer audioSeconds) {}

    /** What the heartbeat thread and the pipeline thread share about the job in hand. */
    private static final class Progress implements Engine.Context {
        final Job job;
        volatile Double fraction;
        volatile Integer durationS;
        volatile boolean cancelled;

        Progress(Job job) {
            this.job = job;
        }

        @Override
        public int maxDurationS() {
            return job.maxDurationS();
        }

        @Override
        public Instant deadline() {
            return Instant.ofEpochSecond(job.attemptDeadlineAt());
        }

        @Override
        public void duration(int seconds) {
            durationS = seconds;
        }

        @Override
        public void progress(double value) {
            fraction = value;
        }
    }

    /**
     * Run one job and report its outcome. Never throws for a job-level problem: each kind of
     * failure is reported to the control plane as the class it should act on.
     *
     * <ul>
     *   <li>{@code input}: the file's fault; not retried.
     *   <li>{@code infrastructure}: the network's or the control plane's fault; retried without counting against the job.
     *   <li>{@code worker}: anything unexpected; counts as a failed attempt.
     * </ul>
     */
    public Outcome process(Job job) {
        Progress progress = new Progress(job);
        Thread pipelineThread = Thread.currentThread();
        Path source = workDir.resolve(job.id() + ".src");

        // The heartbeat runs on its own thread, so the lease is renewed however busy or
        // blocked the pipeline is. It is the only thing that keeps another worker from
        // taking the job over.
        ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(
                r -> Thread.ofPlatform().daemon().name("heartbeat-" + job.id()).unstarted(r));
        heartbeat.scheduleAtFixedRate(() -> {
            try {
                Heartbeat state = controlPlane.heartbeat(job, progress.fraction, progress.durationS);
                if (state == Heartbeat.STOP) {
                    // Cancelled, deleted or already done: nobody wants this result. Stop working.
                    progress.cancelled = true;
                    pipelineThread.interrupt();
                }
                // LOST: another worker holds the lease. Keep going: a finished result is
                // accepted from any attempt, and ours may well be first.
            } catch (IOException e) {
                // Unreachable control plane: keep working and try again at the next tick.
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }, heartbeatEvery.toMillis(), heartbeatEvery.toMillis(), TimeUnit.MILLISECONDS);

        String outcome;
        try {
            byte[] key = Crypto.unwrapContentKey(job.keyEnvelope(), identities);
            try (InputStream in = controlPlane.audio(job); OutputStream out = Files.newOutputStream(source)) {
                Crypto.decryptParts(in, out, key, job);
            } catch (ControlPlane.LeaseLost | ControlPlane.SourceLost e) {
                throw e;
            } catch (IOException e) {
                // The download failed or broke off: not the job's fault and not the engine's.
                throw new Infrastructure();
            }
            Engine.Result result = engine.transcribe(source, progress);
            progress.durationS = result.durationS() != null ? result.durationS() : progress.durationS;
            spool.put(job.id(), Crypto.sealTranscript(result.text(), job.transcriptRecipient()));
            // The heartbeat keeps running while the result is delivered, so a slow or briefly
            // unavailable control plane does not let the lease lapse and the work be repeated.
            outcome = submit(job.id(), progress.durationS, 20);
        } catch (ControlPlane.LeaseLost e) {
            outcome = "lease_lost";
        } catch (ControlPlane.SourceLost e) {
            outcome = "source_lost";
        } catch (Crypto.DecryptionException e) {
            // No retry can help. The code says which class of problem, never anything from the content.
            outcome = report(job, "input", "undecryptable");
        } catch (Engine.InputException e) {
            outcome = report(job, "input", e.code());
        } catch (InterruptedException e) {
            if (progress.cancelled) {
                outcome = "cancelled";
            } else {
                // Interrupted for another reason (forced shutdown): hand the job back unspent.
                try {
                    controlPlane.release(job);
                } catch (IOException | InterruptedException ignored) {
                    // the lease will lapse on its own
                }
                outcome = "released";
            }
        } catch (Infrastructure e) {
            outcome = report(job, "infrastructure", "control_plane");
        } catch (IOException e) {
            outcome = report(job, "worker", "engine");
        } catch (RuntimeException e) {
            WorkerLog.problem("pipeline_error", e);
            outcome = report(job, "worker", "exception");
        } finally {
            heartbeat.shutdownNow();
            Thread.interrupted(); // clear a late interrupt so it cannot leak into the next job
            try {
                Files.deleteIfExists(source);
            } catch (IOException ignored) {
                // the work volume is emptied when the pod goes
            }
        }
        return new Outcome(outcome, progress.durationS);
    }

    /**
     * Send a spooled result until the control plane answers. Any answer ends it: "stored",
     * "duplicate" and "gone" all mean the result need not be sent again.
     */
    public String submit(String jobId, Integer durationS, int attempts) throws InterruptedException {
        for (int attempt = 1; ; attempt++) {
            try {
                Completion completion = controlPlane.complete(jobId, spool.get(jobId), durationS);
                spool.remove(jobId);
                return completion.name().toLowerCase();
            } catch (ControlPlane.ProtocolError e) {
                if (e.permanent()) {
                    try {
                        spool.remove(jobId);
                    } catch (IOException ignored) {
                        // harmless: it will be tried and rejected again
                    }
                    return "rejected";
                }
                if (attempt >= attempts) return "spooled";
            } catch (IOException e) {
                if (attempt >= attempts) return "spooled";
            }
            Thread.sleep(submitRetryEvery.toMillis());
        }
    }

    private String report(Job job, String failureClass, String code) {
        try {
            controlPlane.fail(job, failureClass, code);
        } catch (IOException e) {
            // Unreachable control plane: the lease will lapse and the job will be retried.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return failureClass + ":" + code;
    }

    /** The control plane or the network failed while the audio was being fetched. */
    private static final class Infrastructure extends Exception {}
}
