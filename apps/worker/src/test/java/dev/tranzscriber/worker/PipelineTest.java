package dev.tranzscriber.worker;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.tranzscriber.worker.engine.Engine;
import dev.tranzscriber.worker.engine.FakeEngine;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.time.Duration;
import java.util.HexFormat;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class PipelineTest {
    @TempDir
    Path tmp;

    FakeControlPlane cp;
    Spool spool;

    @BeforeEach
    void start() throws Exception {
        cp = new FakeControlPlane();
        spool = new Spool(tmp.resolve("spool"));
        Files.createDirectories(tmp.resolve("work"));
    }

    @AfterEach
    void stop() {
        cp.close();
    }

    Pipeline pipeline(Engine engine, List<String> identities) {
        return new Pipeline(cp.client(), engine, identities, tmp.resolve("work"), spool,
                Duration.ofMillis(50), Duration.ofMillis(50));
    }

    Pipeline.Outcome run(Engine engine) throws Exception {
        Job job = cp.client().claim("test").orElseThrow();
        return pipeline(engine, List.of(cp.pool.identity())).process(job);
    }

    long workFiles() throws IOException {
        try (Stream<Path> files = Files.list(tmp.resolve("work"))) {
            return files.count();
        }
    }

    @Test
    void runsEndToEndAndOnlyTheBrowserCanReadTheResult() throws Exception {
        assertEquals("stored", run(new FakeEngine()).name());

        String text = new String(TestCrypto.ageDecrypt(cp.completed, cp.browser.identity()), StandardCharsets.UTF_8);
        String sha = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(FakeControlPlane.AUDIO));
        assertTrue(text.contains(sha)); // the engine saw exactly the original bytes
        assertEquals(List.of("claim", "audio", "complete"), cp.calls);
        assertEquals("pod-a", cp.bodies.get(0).get("instance_id").asText());
        assertEquals(0, workFiles()); // no decrypted audio is left behind
        assertTrue(spool.pending().isEmpty());
    }

    @Test
    void tamperedAudioIsAnInputFailure() throws Exception {
        cp.stored[100] ^= 1;
        assertEquals("input:undecryptable", run(new FakeEngine()).name());
        assertEquals("input", cp.lastBody().get("class").asText());
        assertEquals("undecryptable", cp.lastBody().get("code").asText());
        assertNull(cp.completed);
        assertEquals(0, workFiles());
    }

    @Test
    void wrongPoolKeyIsAnInputFailure() throws Exception {
        Job job = cp.client().claim("test").orElseThrow();
        var outcome = pipeline(new FakeEngine(), List.of(TestCrypto.newAgeKey().identity())).process(job);
        assertEquals("input:undecryptable", outcome.name());
    }

    @Test
    void engineInputErrorCarriesItsCode() throws Exception {
        Engine noSpeech = engine((audio, context) -> {
            throw new Engine.InputException("no_speech");
        });
        assertEquals("input:no_speech", run(noSpeech).name());
        assertEquals("no_speech", cp.lastBody().get("code").asText());
    }

    @Test
    void engineCrashIsAWorkerFailure() throws Exception {
        assertEquals("worker:exception", run(engine((a, c) -> { throw new IllegalStateException("boom"); })).name());
        assertEquals("worker", cp.lastBody().get("class").asText());
        assertEquals("worker:engine", run(engine((a, c) -> { throw new IOException("whisper-cli exited with 3"); })).name());
    }

    @Test
    void lostLeaseAndLostSourceAreNotReportedAsFailures() throws Exception {
        cp.audioStatus = 409;
        assertEquals("lease_lost", run(new FakeEngine()).name());
        cp.audioStatus = 404;
        assertEquals("source_lost", run(new FakeEngine()).name());
        assertFalse(cp.calls.contains("fail"));
    }

    @Test
    void serverErrorOnDownloadIsAnInfrastructureFailure() throws Exception {
        cp.audioStatus = 503;
        assertEquals("infrastructure:control_plane", run(new FakeEngine()).name());
        assertEquals("infrastructure", cp.lastBody().get("class").asText());
    }

    @Test
    void heartbeatsContinueWhileTheEngineIsBusyAndCarryProgress() throws Exception {
        Engine slow = engine((audio, context) -> {
            context.duration(120);
            context.progress(0.5);
            Thread.sleep(400); // the pipeline thread is blocked; heartbeats must still go out
            return new Engine.Result("text", 120);
        });
        assertEquals("stored", run(slow).name());
        long beats = cp.calls.stream().filter("heartbeat"::equals).count();
        assertTrue(beats >= 3, "expected several heartbeats, got " + beats);
        var beat = cp.bodies.stream().filter(b -> b.has("progress")).findFirst().orElseThrow();
        assertEquals(0.5, beat.get("progress").asDouble());
        assertEquals(120, beat.get("duration_s").asInt());
        assertEquals(1, beat.get("epoch").asInt());
    }

    @Test
    void aStopAnswerCancelsTheJobWithoutSubmittingOrFailingIt() throws Exception {
        cp.heartbeatState = "stop";
        Engine endless = engine((audio, context) -> {
            Thread.sleep(10_000);
            return new Engine.Result("never", 1);
        });
        long started = System.nanoTime();
        assertEquals("cancelled", run(endless).name());
        assertTrue((System.nanoTime() - started) / 1e6 < 5_000, "cancellation should interrupt the engine");
        assertFalse(cp.calls.contains("complete"));
        assertFalse(cp.calls.contains("fail"));
        assertEquals(0, workFiles());
    }

    @Test
    void aLostLeaseDoesNotStopTheWorkAndTheResultIsStillSubmitted() throws Exception {
        cp.heartbeatState = "lost";
        Engine slow = engine((audio, context) -> {
            Thread.sleep(200);
            return new Engine.Result("finished anyway", 1);
        });
        assertEquals("stored", run(slow).name());
        assertEquals("finished anyway", new String(TestCrypto.ageDecrypt(cp.completed, cp.browser.identity())));
    }

    @Test
    void aResultSurvivesAnUnreachableControlPlaneAndIsDeliveredLater() throws Exception {
        cp.completeStatus = 503;
        Job job = cp.client().claim("test").orElseThrow();
        Pipeline pipeline = pipeline(new FakeEngine(), List.of(cp.pool.identity()));
        // process() would retry for five minutes; exercise the same path with fewer attempts.
        spool.put(job.id(), Crypto.sealTranscript("kept", cp.browser.recipient()));
        assertEquals("spooled", pipeline.submit(job.id(), null, 2));
        assertEquals(List.of("job-1"), spool.pending());

        cp.completeStatus = 200; // the control plane is back; a restarted worker flushes its spool
        assertEquals("stored", pipeline.submit("job-1", null, 1));
        assertTrue(spool.pending().isEmpty());
        assertEquals("kept", new String(TestCrypto.ageDecrypt(cp.completed, cp.browser.identity())));
    }

    @Test
    void aResultNobodyWantsIsDroppedFromTheSpool() throws Exception {
        cp.completeStatus = 410;
        spool.put("job-1", new byte[] {1});
        assertEquals("gone", pipeline(new FakeEngine(), List.of()).submit("job-1", null, 1));
        assertTrue(spool.pending().isEmpty());
    }

    interface Body {
        Engine.Result run(Path audio, Engine.Context context) throws Exception;
    }

    static Engine engine(Body body) {
        return new Engine() {
            @Override
            public String name() {
                return "test";
            }

            @Override
            public Result transcribe(Path audio, Context context) throws InputException, IOException, InterruptedException {
                try {
                    return body.run(audio, context);
                } catch (InputException | IOException | InterruptedException | RuntimeException e) {
                    throw e;
                } catch (Exception e) {
                    throw new IllegalStateException(e);
                }
            }
        };
    }
}
