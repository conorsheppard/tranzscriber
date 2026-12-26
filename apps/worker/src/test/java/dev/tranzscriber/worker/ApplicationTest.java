package dev.tranzscriber.worker;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.quarkus.test.common.http.TestHTTPResource;
import io.quarkus.test.junit.QuarkusTest;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import org.junit.jupiter.api.Test;

/** Boots the application (without the polling loop) and checks what Kubernetes and Prometheus will ask for. */
@QuarkusTest
class ApplicationTest {
    @TestHTTPResource("/q/health/live")
    URI live;

    @TestHTTPResource("/q/health/started")
    URI started;

    @TestHTTPResource("/q/metrics")
    URI metrics;

    static HttpResponse<String> get(URI uri) throws Exception {
        return HttpClient.newHttpClient().send(HttpRequest.newBuilder(uri).build(), HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void probesReportTheLoopsStateHonestly() throws Exception {
        // The loop is not started in tests, so "live" and "started" must both say no (503), not a blanket yes.
        assertEquals(503, get(live).statusCode());
        assertEquals(503, get(started).statusCode());
        assertTrue(get(live).body().contains("worker-loop"));
    }

    @Test
    void metricsAreExposedInPrometheusFormat() throws Exception {
        HttpResponse<String> res = get(metrics);
        assertEquals(200, res.statusCode());
        assertTrue(res.body().contains("jvm_memory_used_bytes"));
    }
}
