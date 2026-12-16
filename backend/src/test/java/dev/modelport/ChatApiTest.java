package dev.modelport;

import jakarta.servlet.http.Cookie;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import tools.jackson.databind.json.JsonMapper;

import static java.net.http.HttpRequest.BodyPublishers.noBody;
import static java.net.http.HttpRequest.BodyPublishers.ofString;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"modelport.model=demo", "modelport.public.host="})
class ChatApiTest {
    private static final JsonMapper JSON = new JsonMapper();
    private static final String USER = """
            {"role":"user","content":"synthetic storage sentinel"}
            """.strip();
    private static final String ASSISTANT = """
            {"role":"assistant","content":"previous reply"}
            """.strip();
    private static final String BODY = body(USER);

    @LocalServerPort int port;
    @Autowired JdbcClient db;
    @Autowired StringRedisTemplate redis;
    @Autowired RequestStore store;
    private final HttpClient http = HttpClient.newHttpClient();

    private record Guest(String csrf, String session) {
        String cookies() {
            return "MP_CSRF=" + csrf + "; MP_SESSION=" + session;
        }
    }

    private String origin() {
        return "http://127.0.0.1:" + port;
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(URI.create(origin() + "/api/" + path))
                .timeout(Duration.ofSeconds(10));
    }

    private HttpRequest.Builder post(String path, Guest guest) {
        return request(path).header("Origin", origin()).header("X-CSRF-Token", guest.csrf())
                .header("Cookie", guest.cookies()).POST(noBody());
    }

    private HttpResponse<String> send(HttpRequest.Builder request) throws IOException, InterruptedException {
        return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
    }

    private Guest guest() throws Exception {
        var bootstrap = send(request("bootstrap"));
        assertThat(bootstrap.statusCode()).isEqualTo(200);
        var body = JSON.readTree(bootstrap.body());
        assertThat(body.get("sessionActive").asBoolean()).isFalse();
        assertThat(body.get("available").asBoolean()).isTrue();
        assertThat(body.get("model").asString()).isEqualTo("demo");
        assertThat(body.path("turnstileSiteKey").isNull() || !body.has("turnstileSiteKey")).isTrue();
        assertThat(JSON.treeToValue(body.get("limits"), ChatProvider.Limits.class))
                .isEqualTo(new ChatProvider.Limits(31, 4000, 16000, 0, 0, 65536));
        String csrf = body.get("csrfToken").asString();
        assertThat(csrf).isEqualTo(cookie(bootstrap, "MP_CSRF"));
        var created = send(post("sessions/guest", new Guest(csrf, "")));
        assertThat(created.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(created.body()).get("sessionActive").asBoolean()).isTrue();
        return new Guest(csrf, cookie(created, "MP_SESSION"));
    }

    private String cookie(HttpResponse<?> response, String name) {
        String cookie = response.headers().allValues("Set-Cookie").stream()
                .filter(c -> c.startsWith(name + "=")).findFirst().orElseThrow();
        assertThat(cookie).contains("HttpOnly", "SameSite=Strict", "Path=/").doesNotContain("Domain=", "Secure");
        return cookie.substring(name.length() + 1, cookie.indexOf(';'));
    }

    private static String body(String messages) {
        return "{\"model\":\"demo\",\"messages\":[" + messages + "]}";
    }

    private HttpRequest.Builder stream(Guest guest, String id, String body) {
        return post("chat/stream", guest).header("Idempotency-Key", id)
                .header("Accept", "text/event-stream")
                .header("Content-Type", "application/json").POST(ofString(body));
    }

    private void problem(HttpRequest.Builder request, int status, String code) throws Exception {
        var response = send(request);
        assertThat(response.statusCode()).isEqualTo(status);
        assertThat(response.headers().firstValue("Content-Type").orElseThrow())
                .startsWith("application/problem+json");
        var json = JSON.readTree(response.body());
        assertThat(json.get("status").asInt()).isEqualTo(status);
        assertThat(json.get("code").asString()).isEqualTo(code);
        assertThat(json.get("detail").asString()).isNotBlank();
        assertThat(response.body()).doesNotContain("synthetic storage sentinel");
    }

    private String state(UUID id) {
        return db.sql("SELECT state FROM chat_requests WHERE request_id = ?")
                .param(id).query(String.class).single();
    }

    @Test
    void hostedCookiesAreSecureHostOnlyAndUseStrictSameSite() {
        var origin = new ChatOrigin("chat.example.test");
        var challenge = mock(Turnstile.class);
        when(challenge.siteKey()).thenReturn("public-site");
        var sessions = new GuestSessions(redis, new ModelPort().chatProvider("demo", origin), origin, challenge,
                mock(LoginDelivery.class), mock(AccessIdentity.class));
        var request = new MockHttpServletRequest();
        request.addHeader("Host", "chat.example.test");
        var response = new MockHttpServletResponse();
        var info = sessions.bootstrap(request, response);
        assertThat(info.turnstileSiteKey()).isEqualTo("public-site");
        String csrf = info.csrfToken();
        request.setCookies(new Cookie("MP_CSRF", csrf));
        request.addHeader("Origin", "https://chat.example.test");
        assertThatThrownBy(() -> sessions.guest(request, response)).isInstanceOf(ApiError.class);
        verify(challenge, never()).requireGuestVerification(request);
        request.addHeader("X-CSRF-Token", csrf);
        request.addHeader("X-Turnstile-Token", "sample-token");
        assertThat(sessions.guest(request, response).sessionActive()).isTrue();
        assertThat(response.getHeaders("Set-Cookie")).hasSize(2).allSatisfy(header ->
                assertThat(header).contains("Secure", "HttpOnly", "SameSite=Strict", "Path=/")
                        .doesNotContain("Domain="));
        request.setCookies(new Cookie("MP_CSRF", csrf), response.getCookie("MP_SESSION"));
        request.removeHeader("X-Turnstile-Token");
        assertThat(sessions.guest(request, new MockHttpServletResponse()).sessionActive()).isTrue();
        verify(challenge, times(1)).requireGuestVerification(request);
    }

    @Test
    void completedStreamPersistsOnlyMetadataAndRejectsReuse() throws Exception {
        var owner = guest();
        var id = UUID.randomUUID();
        var response = send(stream(owner, id.toString(), body(String.join(",", USER, ASSISTANT, USER))));
        assertThat(response.statusCode()).isEqualTo(200);
        assertThat(response.headers().firstValue("Content-Type").orElseThrow()).startsWith("text/event-stream");
        String[] frames = response.body().split("\n\n");
        assertThat(frames).hasSize(5);
        assertThat(frames[0]).startsWith("event:start\ndata:").contains(id.toString(), "\"demo\"");
        assertThat(frames).endsWith("event:delta\ndata:{\"text\":\"Hello\"}",
                "event:delta\ndata:{\"text\":\", \"}", "event:delta\ndata:{\"text\":\"world!\"}",
                "event:done\ndata:{\"reason\":\"stop\"}");

        var row = db.sql("SELECT * FROM chat_requests WHERE request_id = ?").param(id).query().singleRow();
        assertThat(row).containsOnlyKeys("request_id", "session_ref", "provider", "state", "started_at", "finished_at")
                .containsEntry("request_id", id).containsEntry("state", "completed").containsEntry("provider", "demo")
                .doesNotContainValue(null);
        String key = GuestSessions.key(owner.session());
        assertThat(key).doesNotContain(owner.session());
        assertThat(redis.opsForValue().get(key)).isEqualTo(row.get("session_ref").toString());
        assertThat(redis.getExpire(key)).isBetween(1L, 1800L);
        problem(stream(owner, id.toString(), BODY), 409, "duplicate_request");
        assertThat(state(id)).isEqualTo("completed");
    }

    @Test
    void onlyOwnerCanStopAndNoMoreDeltasArrive() throws Exception {
        var owner = guest();
        var other = guest();
        var id = UUID.randomUUID();
        String cancel = "chat/" + id + "/cancel";
        var response = http.send(stream(owner, id.toString(), BODY).build(), HttpResponse.BodyHandlers.ofLines());
        assertThat(response.statusCode()).isEqualTo(200);
        try (Stream<String> lines = response.body()) {
            var it = lines.iterator();
            assertThat(it.next()).isEqualTo("event:start");
            assertThat(it.next()).contains(id.toString());
            assertThat(it.next()).isEmpty();
            problem(post(cancel, other), 404, "not_found");
            problem(stream(owner, id.toString(), BODY), 409, "duplicate_request");
            assertThat(state(id)).isEqualTo("active");
            assertThat(it.next()).isEqualTo("event:delta");
            assertThat(it.next()).contains("Hello");
            assertThat(it.next()).isEmpty();
            assertThat(send(post(cancel, owner)).statusCode()).isEqualTo(204);
            assertThat(it.next()).isEqualTo("event:done");
            assertThat(it.next()).isEqualTo("data:{\"reason\":\"canceled\"}");
            assertThat(it.next()).isEmpty();
            assertThat(it.hasNext()).isFalse();
        }
        assertThat(state(id)).isEqualTo("canceled");
        assertThat(send(post(cancel, owner)).statusCode()).isEqualTo(204);
        problem(post(cancel, other), 404, "not_found");
        assertThat(send(stream(owner, UUID.randomUUID().toString(), BODY)).statusCode()).isEqualTo(200);
    }

    @Test
    void closingTheHttpConnectionCancelsPlayback() throws Exception {
        var owner = guest();
        var id = UUID.randomUUID();
        var response = http.send(stream(owner, id.toString(), BODY).build(), HttpResponse.BodyHandlers.ofLines());
        try (var lines = response.body()) {
            assertThat(lines.findFirst()).contains("event:start");
        }
        long deadline = System.nanoTime() + Duration.ofSeconds(4).toNanos();
        while (System.nanoTime() < deadline && state(id).equals("active")) {
            Thread.sleep(50);
        }
        assertThat(state(id)).isEqualTo("canceled");
    }

    @Test
    void originCsrfAndExpiredSessionAreRejectedBeforeDispatch() throws Exception {
        var owner = guest();
        String id = UUID.randomUUID().toString();
        var reused = send(post("sessions/guest", owner));
        assertThat(reused.statusCode()).isEqualTo(200);
        assertThat(reused.headers().allValues("Set-Cookie")).isEmpty();
        problem(stream(owner, id, BODY).setHeader("Origin", "http://localhost:12345"), 403, "forbidden");
        problem(stream(owner, id, BODY).setHeader("X-CSRF-Token", "invalid"), 403, "forbidden");
        problem(request("sessions/guest").header("Cookie", owner.cookies()).POST(noBody()), 403, "forbidden");
        redis.delete(GuestSessions.key(owner.session()));
        problem(stream(owner, id, BODY), 401, "session_expired");
        var bootstrap = send(request("bootstrap").header("Cookie", owner.cookies()));
        assertThat(JSON.readTree(bootstrap.body()).get("sessionActive").asBoolean()).isFalse();
        var fresh = send(post("sessions/guest", owner));
        var renewed = new Guest(owner.csrf(), cookie(fresh, "MP_SESSION"));
        assertThat(renewed.session()).isNotEqualTo(owner.session());
        assertThat(send(stream(renewed, id, BODY)).statusCode()).isEqualTo(200);
    }

    @Test
    void rejectsMalformedOversizedOrUnrecognizedInputWithoutWritingRows() throws Exception {
        var owner = guest();
        var id = UUID.randomUUID();
        String key = id.toString();
        String full = USER.replace("synthetic storage sentinel", "x".repeat(4000));
        String thirtyThree = Stream.generate(() -> USER + "," + ASSISTANT).limit(16)
                .collect(Collectors.joining(",")) + "," + USER;
        for (String bad : List.of("", "{", "null", BODY + "{}", BODY.replace("demo", "other"),
                BODY.replace("demo", "demo\",\"model\":\"demo"), BODY.replace("user", "system"),
                BODY.replace("\"synthetic storage sentinel\"", "42"), BODY.replace("user", "assistant"),
                BODY.replace("synthetic storage sentinel", "  "), BODY.replace("synthetic storage sentinel", "x".repeat(4001)),
                BODY.replace("synthetic storage sentinel", "\u00a0\u202f\ufeff"),
                BODY.replace("\"role\"", "\"flag\":true,\"role\""),
                BODY.replace("\"model\"", "\"flag\":true,\"model\""), body(""), body(USER + "," + ASSISTANT),
                body(USER + "," + USER + "," + USER), body(thirtyThree),
                body(String.join(",", full, full.replace("user", "assistant"), full, full.replace("user", "assistant"), USER)))) {
            problem(stream(owner, key, bad), 400, "invalid_request");
        }
        problem(stream(owner, "1-1-1-1-1", BODY), 400, "invalid_request");
        problem(stream(owner, key, BODY).setHeader("Content-Type", "text/plain"), 415, "unsupported_media_type");
        problem(stream(owner, key, " ".repeat(65536) + BODY), 413, "payload_too_large");
        assertThat(db.sql("SELECT COUNT(*) FROM chat_requests WHERE request_id = ?").param(id)
                .query(Integer.class).single()).isZero();
    }

    @Test
    void localModelMetadataUsesTheSelectedTag() {
        var id = UUID.randomUUID();
        store.begin(id, UUID.randomUUID(), "gemma3:12b");
        store.finish(id, "failed");
        assertThat(state(id)).isEqualTo("failed");
        assertThat(db.sql("SELECT provider FROM chat_requests WHERE request_id = ?").param(id)
                .query(String.class).single()).isEqualTo("gemma3:12b");
    }

    @Test
    void abandonedRequestTransitionsToStaleExactlyOnce() {
        var id = UUID.randomUUID();
        store.begin(id, UUID.randomUUID(), "demo");
        store.recover();
        store.finish(id, "completed");
        assertThat(state(id)).isEqualTo("stale");
    }
}
