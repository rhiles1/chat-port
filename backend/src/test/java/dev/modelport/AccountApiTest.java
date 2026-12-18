package dev.modelport;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"modelport.model=demo", "modelport.public.host="})
class AccountApiTest {
    private static final JsonMapper JSON = new JsonMapper();
    private static final HttpClient HTTP = HttpClient.newHttpClient();
    private final LinkedBlockingQueue<String> outbox = new LinkedBlockingQueue<>();
    private final String address = UUID.randomUUID() + "@example.test";
    @LocalServerPort int port;
    @Autowired StringRedisTemplate redis;
    @MockitoBean LoginDelivery delivery;
    @MockitoBean ProviderTransport transport;

    @BeforeEach
    void setup() {
        when(delivery.enabled()).thenReturn(true);
        doAnswer(invocation -> {
            outbox.add(invocation.getArgument(1));
            return null;
        }).when(delivery).send(anyString(), anyString());
    }

    @Test
    void callbackFailureRedirectsWithoutReturningProviderParameters() throws Exception {
        var response = new Browser().get("auth/google/callback?state=invalid-state&code=invalid-callback-marker");
        assertThat(response.statusCode()).isEqualTo(303);
        assertThat(response.headers().firstValue("Location")).contains("/?signin=failed");
        assertThat(response.headers().firstValue("Referrer-Policy")).contains("no-referrer");
        assertThat(response.headers().firstValue("Cache-Control")).contains("no-store");
        assertThat(response.body()).isEmpty();
    }

    @Test
    void codeIsBrowserBoundSingleUseAndLogoutRevokesTheOriginalSession() throws Exception {
        var owner = new Browser();
        var other = new Browser();
        assertThat(owner.get("conversations").statusCode()).isEqualTo(401);
        assertThat(owner.bootstrap().path("googleEnabled").asBoolean()).isFalse();
        assertThat(owner.post("auth/google", Map.of()).statusCode()).isEqualTo(503);
        assertThat(owner.post("auth/request", Map.of("email", " " + address.toUpperCase() + " ")).statusCode())
                .isEqualTo(202);
        String code = outbox.poll(3, TimeUnit.SECONDS);
        assertThat(code != null && code.matches("[0-9]{6}")).isTrue();
        var limited = other.post("auth/request", Map.of("email", address));
        assertThat(limited.statusCode()).isEqualTo(429);
        assertThat(JSON.readTree(limited.body()).path("code").asString()).isEqualTo("rate_limited");
        assertThat(Integer.parseInt(limited.headers().firstValue("Retry-After").orElseThrow())).isBetween(1, 60);
        assertThat(other.verifyCode(code).statusCode()).isEqualTo(401);
        var replay = new Browser();
        replay.cookies.putAll(owner.cookies);
        var response = owner.verifyCode(code);
        assertThat(response.statusCode()).isEqualTo(200);
        var signedIn = JSON.readTree(response.body());
        assertThat(signedIn.path("sessionActive").asBoolean()).isTrue();
        assertThat(signedIn.at("/account/email").asString()).isEqualTo(address);
        assertThat(replay.verifyCode(code).statusCode()).isEqualTo(401);
        assertThat(outbox.isEmpty()).isTrue();

        String sessionKey = "mp:account:" + GuestSessions.digest(owner.cookies.get("MP_ACCOUNT"));
        assertThat(redis.getExpire(sessionKey)).isBetween(1L, 86400L);
        assertThat(owner.cookies).doesNotContainKey("MP_SESSION");
        var account = Map.of("displayName", "River", "theme", "dark");
        assertThat(owner.post("account", account).statusCode()).isEqualTo(401);
        owner.owner = UUID.randomUUID().toString();
        assertThat(owner.post("account", account).statusCode()).isEqualTo(401);
        owner.owner = signedIn.at("/account/id").asString();
        assertThat(owner.post("account", account).statusCode()).isEqualTo(200);
        var changed = owner.bootstrap();
        assertThat(changed.at("/account/displayName").asString()).isEqualTo("River");
        assertThat(changed.at("/account/theme").asString()).isEqualTo("dark");
        var stream = owner.post("chat/stream", Map.of("model", "demo",
                "messages", java.util.List.of(Map.of("role", "user", "content", "synthetic"))));
        assertThat(stream.statusCode()).isEqualTo(200);
        assertThat(stream.body()).contains("event:done");

        replay.cookies.putAll(owner.cookies);
        assertThat(owner.post("auth/logout", Map.of()).statusCode()).isEqualTo(200);
        assertThat(redis.hasKey(sessionKey)).isFalse();
        assertThat(replay.bootstrap().path("account").isNull()).isTrue();
        assertThat(replay.get("conversations").statusCode()).isEqualTo(401);
    }

    @Test
    @SuppressWarnings("unchecked")
    void signedInAccountCanStreamRemoteTextWithoutCreatingAGuest() throws Exception {
        var browser = new Browser();
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
        var account = JSON.readTree(browser.verifyCode(outbox.remove()).body());
        browser.owner = account.at("/account/id").asString();
        assertThat(account.path("catalog").size()).isPositive();
        String frames = """
                data: {"type":"response.output_text.delta","delta":"visible reply"}

                data: {"type":"response.completed"}

                """;
        HttpResponse<InputStream> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn(new ByteArrayInputStream(frames.getBytes()));
        when(transport.send(any())).thenReturn(response);
        browser.providerKey = "sk-synthetic-account-only";
        var stream = browser.post("chat/stream", Map.of("model", "openai/gpt-5.4-mini", "reasoning", "low",
                "messages", java.util.List.of(Map.of("role", "user", "content", "question"))));
        assertThat(stream.statusCode()).isEqualTo(200);
        assertThat(stream.body()).contains("openai/gpt-5.4-mini", "visible reply", "event:done")
                .doesNotContain(browser.providerKey);
        assertThat(browser.cookies).doesNotContainKey("MP_SESSION");
        verify(transport).send(any());
    }

    @Test
    void redisHoldsOnlyExpiringProofsAndAnExpiredCodeCannotSignIn() throws Exception {
        var browser = new Browser();
        var before = redis.keys("mp:otp:*");
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
        var code = outbox.poll(3, TimeUnit.SECONDS);
        assertThat(code != null).isTrue();
        var pending = redis.keys("mp:otp:*");
        pending.removeAll(before);
        assertThat(pending).hasSize(1);
        var key = pending.iterator().next();
        assertThat(key).matches("mp:otp:[0-9a-f]{64}");
        assertThat(redis.getExpire(key)).isBetween(590L, 600L);
        var proof = redis.opsForHash().entries(key);
        assertThat(proof).containsOnlyKeys("browser", "proof", "remaining").containsEntry("remaining", "5");
        assertThat(proof.get("proof").toString()).matches("[0-9a-f]{64}");
        assertThat(proof.get("browser").toString()).matches("[0-9a-f]{64}");
        redis.expire(key, Duration.ZERO);
        assertThat(browser.verifyCode(code).statusCode()).isEqualTo(401);
    }

    @Test
    void guardsAnonymousMutationsAndLocksOutRepeatedGuesses() throws Exception {
        var browser = new Browser();
        browser.csrf = false;
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(403);
        browser.csrf = true;
        browser.originHeader = "https://unrelated.example";
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(403);
        browser.originHeader = browser.origin;
        assertThat(browser.post("auth/request", Map.of("email", "not an email")).statusCode()).isEqualTo(400);
        assertThat(browser.post("auth/request", Map.of("email", "bad..dots@example.test")).statusCode()).isEqualTo(400);
        assertThat(browser.post("auth/request", Map.of("email", "bad\n@example.test")).statusCode()).isEqualTo(400);
        verify(delivery, never()).send(anyString(), anyString());
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
        var code = outbox.poll(3, TimeUnit.SECONDS);
        assertThat(code != null).isTrue();
        String wrong = "000000".equals(code) ? "111111" : "000000";
        for (int i = 0; i < 5; i++) assertThat(browser.verifyCode(wrong).statusCode()).isEqualTo(401);
        assertThat(browser.verifyCode(code).statusCode()).isEqualTo(401);
        assertThat(browser.bootstrap().path("account").isNull()).isTrue();
    }

    @Test
    void independentBrowsersKeepTheirPendingCodesAndReturnToTheSameMailbox() throws Exception {
        var first = new Browser();
        var second = new Browser();
        var before = redis.keys("mp:resend:*");
        assertThat(first.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
        String firstCode = outbox.remove();
        expireCooldown(before);
        assertThat(second.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
        String secondCode = outbox.remove();
        var firstLogin = first.verifyCode(firstCode);
        assertThat(firstLogin.statusCode()).isEqualTo(200);
        var secondLogin = second.verifyCode(secondCode);
        assertThat(secondLogin.statusCode()).isEqualTo(200);
        assertThat(JSON.readTree(firstLogin.body()).at("/account/id").asString())
                .isEqualTo(JSON.readTree(secondLogin.body()).at("/account/id").asString());
    }

    @Test
    void distinctPublicAddressesSignInOnlyAfterVerification() throws Exception {
        var ids = new java.util.HashSet<String>();
        for (String domain : new String[]{"@gmail.com", "@outlook.com", "@proton.me"}) {
            String email = UUID.randomUUID() + "+fixture" + domain;
            var browser = new Browser();
            var accepted = browser.post("auth/request", Map.of("email", email));
            assertThat(accepted.statusCode()).isEqualTo(202);
            assertThat(accepted.body()).isEmpty();
            assertThat(browser.bootstrap().path("account").isNull()).isTrue();
            String code = outbox.remove();
            verify(delivery).send(email, code);
            var login = browser.post("auth/verify", Map.of("email", email, "code", code));
            assertThat(login.statusCode()).isEqualTo(200);
            var account = browser.bootstrap().path("account");
            assertThat(account.path("email").asString()).isEqualTo(email);
            ids.add(account.path("id").asString());
        }
        assertThat(ids).hasSize(3);
    }

    @Test
    void failedSenderNeverCreatesAChallengeOrLeaksAnAddressAndStillConsumesRateLimits() throws Exception {
        var browser = new Browser();
        var before = redis.keys("mp:otp:*");
        doThrow(ApiError.mailUnavailable()).when(delivery).send(eq(address), anyString());
        var rejected = browser.post("auth/request", Map.of("email", address));
        assertThat(rejected.statusCode()).isEqualTo(503);
        assertThat(rejected.body()).contains("mail_unavailable").doesNotContain(address);
        assertThat(redis.keys("mp:otp:*")).isSubsetOf(before);
        assertThat(browser.post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(429);
        verify(delivery, times(1)).send(anyString(), anyString());
    }

    @Test
    void addressLimitSurvivesCooldownExpiryAndChangingBrowsers() throws Exception {
        var before = redis.keys("mp:resend:*");
        for (int i = 0; i < 5; i++) {
            assertThat(new Browser().post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(202);
            expireCooldown(before);
        }
        var limited = new Browser().post("auth/request", Map.of("email", address));
        assertThat(limited.statusCode()).isEqualTo(429);
        assertThat(Integer.parseInt(limited.headers().firstValue("Retry-After").orElseThrow())).isBetween(61, 900);
        assertThat(outbox).hasSize(5);
    }

    private void expireCooldown(Set<String> before) {
        var keys = redis.keys("mp:resend:*");
        keys.removeAll(before);
        assertThat(keys).hasSize(1);
        redis.expire(keys.iterator().next(), Duration.ZERO);
    }

    @Test
    void concurrentSendsAreBoundedAndSuccessWaitsForAcknowledgement() throws Exception {
        var busy = new CountDownLatch(4);
        var release = new CountDownLatch(1);
        doAnswer(invocation -> {
            busy.countDown();
            if (!release.await(8, TimeUnit.SECONDS)) throw ApiError.mailUnavailable();
            return null;
        }).when(delivery).send(anyString(), anyString());
        try (var tasks = Executors.newVirtualThreadPerTaskExecutor()) {
            var requests = new ArrayList<Future<HttpResponse<String>>>();
            try {
                for (int i = 0; i < 4; i++) {
                    requests.add(tasks.submit(() -> new Browser().post("auth/request",
                            Map.of("email", UUID.randomUUID() + "@example.test"))));
                }
                assertThat(busy.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(new Browser().post("auth/request", Map.of("email", address)).statusCode()).isEqualTo(503);
                assertThat(requests).noneMatch(Future::isDone);
            } finally {
                release.countDown();
            }
            for (var pending : requests) assertThat(pending.get(5, TimeUnit.SECONDS).statusCode()).isEqualTo(202);
        }
    }

    private final class Browser {
        final String origin = "http://127.0.0.1:" + port;
        final Map<String, String> cookies = new HashMap<>();
        boolean csrf = true;
        String owner;
        String providerKey;
        String originHeader = origin;

        Browser() throws Exception {
            bootstrap();
        }

        JsonNode bootstrap() throws Exception {
            var response = get("bootstrap");
            assertThat(response.statusCode()).isEqualTo(200);
            return JSON.readTree(response.body());
        }

        HttpResponse<String> verifyCode(String value) throws Exception {
            return post("auth/verify", Map.of("email", address, "code", value));
        }

        HttpResponse<String> get(String path) throws Exception {
            return post(path, null);
        }

        HttpResponse<String> post(String path, Object data) throws Exception {
            var request = HttpRequest.newBuilder(URI.create(origin + "/api/" + path))
                    .timeout(Duration.ofSeconds(10));
            if (!cookies.isEmpty()) {
                request.header("Cookie", String.join("; ", cookies.entrySet().stream().map(Object::toString).toList()));
            }
            if (owner != null) request.header("X-ModelPort-Account", owner);
            if (providerKey != null && path.equals("chat/stream")) request.header(ChatInput.KEY_HEADER, providerKey);
            if (data != null) {
                request.header("Content-Type", "application/json").header("Origin", originHeader);
                if (csrf) request.header("X-CSRF-Token", cookies.get("MP_CSRF"));
                request.header("Idempotency-Key", UUID.randomUUID().toString());
                request.POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(data)));
            }
            var response = HTTP.send(request.build(), HttpResponse.BodyHandlers.ofString());
            for (String header : response.headers().allValues("Set-Cookie")) {
                String[] pair = header.split(";", 2)[0].split("=", 2);
                if (pair[1].isEmpty()) cookies.remove(pair[0]);
                else cookies.put(pair[0], pair[1]);
            }
            return response;
        }
    }
}
