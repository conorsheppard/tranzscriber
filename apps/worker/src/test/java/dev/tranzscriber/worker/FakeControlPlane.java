package dev.tranzscriber.worker;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;

/** A real HTTP server speaking the worker protocol for one job, so tests cover the actual wire format. */
final class FakeControlPlane implements AutoCloseable {
    static final ObjectMapper JSON = new ObjectMapper();
    static final byte[] KEY = new byte[32];
    static final byte[] AUDIO = "not really audio ".repeat(300).getBytes(StandardCharsets.UTF_8);

    final HttpServer server;
    final TestCrypto.AgeKey pool = TestCrypto.newAgeKey();
    final TestCrypto.AgeKey browser = TestCrypto.newAgeKey();
    final List<String> calls = new CopyOnWriteArrayList<>();
    final List<JsonNode> bodies = new CopyOnWriteArrayList<>();
    volatile byte[] stored;
    volatile int audioStatus = 200;
    volatile int completeStatus = 200;
    volatile String heartbeatState = "ok";
    volatile byte[] completed;
    volatile long deadline = System.currentTimeMillis() / 1000 + 300;

    FakeControlPlane() throws Exception {
        stored = TestCrypto.encryptParts(AUDIO, KEY, "job-1", 2000);
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/v1", this::handle);
        server.start();
    }

    String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    ControlPlane client() {
        return new ControlPlane(url(), "token", "pod-a", "test-1");
    }

    private void handle(HttpExchange ex) throws IOException {
        try (ex) {
            if (!"Bearer token".equals(ex.getRequestHeaders().getFirst("Authorization"))) {
                ex.sendResponseHeaders(401, -1);
                return;
            }
            String path = ex.getRequestURI().getPath().substring("/internal/v1".length());
            byte[] body = ex.getRequestBody().readAllBytes();
            if (path.equals("/claim")) {
                record("claim", body);
                int count = (AUDIO.length + 1999) / 2000;
                reply(ex, 200, Map.of("heartbeat_s", 30, "job", Map.of(
                        "id", "job-1", "epoch", 1, "source_bytes", AUDIO.length, "part_count", count, "part_bytes", 2000,
                        "key_envelope", TestCrypto.envelope(KEY, pool.recipient()),
                        "transcript_recipient", browser.recipient(), "max_duration_s", 3900,
                        "attempt_deadline_at", deadline, "a_field_added_later", true)));
            } else if (path.endsWith("/audio")) {
                calls.add("audio");
                if (audioStatus == 200) {
                    ex.sendResponseHeaders(200, stored.length);
                    ex.getResponseBody().write(stored);
                } else {
                    reply(ex, audioStatus, Map.of("reason", "x"));
                }
            } else if (path.endsWith("/heartbeat")) {
                record("heartbeat", body);
                reply(ex, 200, Map.of("state", heartbeatState));
            } else if (path.endsWith("/complete")) {
                calls.add("complete");
                if (completeStatus == 200) {
                    completed = body;
                    reply(ex, 200, Map.of("result", "stored"));
                } else {
                    reply(ex, completeStatus, Map.of("result", "gone"));
                }
            } else if (path.endsWith("/fail")) {
                record("fail", body);
                reply(ex, 200, Map.of("applied", true));
            } else if (path.endsWith("/release")) {
                record("release", body);
                reply(ex, 200, Map.of("applied", true));
            } else {
                ex.sendResponseHeaders(404, -1);
            }
        } catch (Exception e) {
            throw new IOException(e);
        }
    }

    private void record(String call, byte[] body) throws IOException {
        calls.add(call);
        bodies.add(JSON.readTree(body));
    }

    JsonNode lastBody() {
        return bodies.get(bodies.size() - 1);
    }

    private static void reply(HttpExchange ex, int status, Object body) throws IOException {
        byte[] bytes = JSON.writeValueAsBytes(body);
        ex.getResponseHeaders().add("Content-Type", "application/json");
        ex.sendResponseHeaders(status, bytes.length);
        ex.getResponseBody().write(bytes);
    }

    @Override
    public void close() {
        server.stop(0);
    }
}
