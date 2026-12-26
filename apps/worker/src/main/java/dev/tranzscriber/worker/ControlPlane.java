package dev.tranzscriber.worker;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpRequest.BodyPublishers;
import java.net.http.HttpResponse;
import java.net.http.HttpResponse.BodyHandlers;
import java.time.Duration;
import java.util.Optional;

/**
 * Client for the control plane's worker protocol (/internal/v1).
 *
 * Uses the JDK's HTTP client: the protocol is six calls, so a REST framework would add
 * dependencies without removing code. Safe to use from several threads (the heartbeat
 * thread and the pipeline thread share one instance).
 */
public class ControlPlane {
    /** Another worker holds the job now, or the job no longer exists. */
    public static class LeaseLost extends IOException {}

    /** The job's audio is gone; the control plane has already failed the job. */
    public static class SourceLost extends IOException {}

    /** The control plane answered with an unexpected status. */
    public static class ProtocolError extends IOException {
        private final int status;

        public ProtocolError(int status) {
            super("unexpected status " + status);
            this.status = status;
        }

        /** True for 4xx: the request itself is wrong, so sending it again cannot help. */
        public boolean permanent() {
            return status >= 400 && status < 500;
        }
    }

    public enum Completion { STORED, DUPLICATE, GONE }

    public enum Heartbeat { OK, LOST, STOP }

    private static final ObjectMapper JSON = new ObjectMapper();

    private final HttpClient http;
    private final String base;
    private final String token;
    private final String instanceId;
    private final String pipelineVersion;

    public ControlPlane(String apiUrl, String token, String instanceId, String pipelineVersion) {
        this.http = HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(10))
                .build();
        this.base = apiUrl.replaceAll("/+$", "") + "/internal/v1";
        this.token = token;
        this.instanceId = instanceId;
        this.pipelineVersion = pipelineVersion;
    }

    public Optional<Job> claim(String arch) throws IOException, InterruptedException {
        ObjectNode body = JSON.createObjectNode()
                .put("instance_id", instanceId)
                .put("pipeline_version", pipelineVersion)
                .put("arch", arch);
        HttpResponse<String> res = send(post("/claim", body), BodyHandlers.ofString());
        if (res.statusCode() == 204) return Optional.empty();
        expect(res, 200);
        return Optional.of(JSON.treeToValue(JSON.readTree(res.body()).get("job"), Job.class));
    }

    /** Stream the job's encrypted audio. The caller closes the stream. */
    public InputStream audio(Job job) throws IOException, InterruptedException {
        HttpRequest req = request("/jobs/" + job.id() + "/audio?epoch=" + job.epoch()).GET().build();
        // No overall timeout: a large download may take minutes. A stalled one ends with the attempt deadline.
        HttpResponse<InputStream> res = http.send(req, BodyHandlers.ofInputStream());
        if (res.statusCode() == 200) return res.body();
        res.body().close();
        if (res.statusCode() == 409) throw new LeaseLost();
        if (res.statusCode() == 404) throw new SourceLost();
        throw new ProtocolError(res.statusCode());
    }

    public Heartbeat heartbeat(Job job, Double progress, Integer durationS) throws IOException, InterruptedException {
        ObjectNode body = JSON.createObjectNode().put("epoch", job.epoch());
        if (progress != null) body.put("progress", progress);
        if (durationS != null) body.put("duration_s", durationS);
        HttpResponse<String> res = send(post("/jobs/" + job.id() + "/heartbeat", body), BodyHandlers.ofString());
        expect(res, 200);
        return Heartbeat.valueOf(JSON.readTree(res.body()).get("state").asText().toUpperCase());
    }

    /** Submit a sealed transcript. All three answers mean "do not send it again". */
    public Completion complete(String jobId, byte[] sealed, Integer durationS) throws IOException, InterruptedException {
        HttpRequest.Builder req = request("/jobs/" + jobId + "/complete")
                .timeout(Duration.ofSeconds(60))
                .header("Content-Type", "application/octet-stream")
                .header("X-Pipeline-Version", pipelineVersion)
                .POST(BodyPublishers.ofByteArray(sealed));
        if (durationS != null) req.header("X-Duration-S", String.valueOf(durationS));
        HttpResponse<String> res = http.send(req.build(), BodyHandlers.ofString());
        if (res.statusCode() == 410) return Completion.GONE;
        expect(res, 200);
        return Completion.valueOf(JSON.readTree(res.body()).get("result").asText().toUpperCase());
    }

    public void fail(Job job, String failureClass, String code) throws IOException, InterruptedException {
        ObjectNode body = JSON.createObjectNode().put("epoch", job.epoch()).put("class", failureClass).put("code", code);
        HttpResponse<String> res = send(post("/jobs/" + job.id() + "/fail", body), BodyHandlers.ofString());
        if (res.statusCode() != 409) expect(res, 200); // 409: the lease is no longer ours, so neither is the failure
    }

    public void release(Job job) throws IOException, InterruptedException {
        ObjectNode body = JSON.createObjectNode().put("epoch", job.epoch());
        HttpResponse<String> res = send(post("/jobs/" + job.id() + "/release", body), BodyHandlers.ofString());
        if (res.statusCode() != 409) expect(res, 200);
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create(base + path)).header("Authorization", "Bearer " + token);
    }

    private HttpRequest post(String path, JsonNode body) {
        return request(path)
                .timeout(Duration.ofSeconds(30))
                .header("Content-Type", "application/json")
                .POST(BodyPublishers.ofString(body.toString()))
                .build();
    }

    private <T> HttpResponse<T> send(HttpRequest req, HttpResponse.BodyHandler<T> handler) throws IOException, InterruptedException {
        return http.send(req, handler);
    }

    private static void expect(HttpResponse<?> res, int status) throws ProtocolError {
        if (res.statusCode() != status) throw new ProtocolError(res.statusCode());
    }
}
