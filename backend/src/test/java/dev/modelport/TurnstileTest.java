package dev.modelport;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.HttpTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.springframework.mock.web.MockHttpServletRequest;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

class TurnstileTest {
    private static final String VALID = """
            {"success":true,"action":"guest","hostname":"chat.example.test"}
            """;
    private final ChatOrigin host = new ChatOrigin("chat.example.test");
    private final HttpClient client = mock(HttpClient.class);
    private final Turnstile verifier = new Turnstile(host, "site", "fixture\n", client);
    private final MockHttpServletRequest request = new MockHttpServletRequest();

    @Test
    void hostedConfigurationRequiresBothKeysAndLocalUsesNeither() throws Exception {
        assertThatThrownBy(() -> new Turnstile(host, "", "fixture", client))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new Turnstile(host, "site", "  ", client))
                .isInstanceOf(IllegalArgumentException.class);
        var local = new Turnstile(new ChatOrigin(""), "unused");
        assertThat(local.siteKey()).isNull();
        local.requireGuestVerification(request);
    }

    @Test
    void refusesMissingOversizedAndAmbiguousTokensWithoutContactingCloudflare() {
        denied();
        request.addHeader("X-Turnstile-Token", "x".repeat(2049));
        denied();
        request.removeHeader("X-Turnstile-Token");
        request.addHeader("X-Turnstile-Token", "first");
        request.addHeader("X-Turnstile-Token", "second");
        denied();
        verifyNoInteractions(client);
    }

    @Test
    void emailAndGuestActionsCannotBeSubstituted() {
        request.addHeader("X-Turnstile-Token", "test-only");
        when(client.sendAsync(any(HttpRequest.class), ArgumentMatchers.<HttpResponse.BodyHandler<byte[]>>any()))
                .thenAnswer(invocation -> reply(200, VALID))
                .thenAnswer(invocation -> reply(200, VALID.replace("guest", "email")));
        assertThatThrownBy(() -> verifier.requireEmailVerification(request)).isInstanceOf(ApiError.class);
        verifier.requireEmailVerification(request);
        denied();
    }

    @Test
    void acceptsOnlyTheCorrectSiteAndActionAndRejectsReplaysOrServiceFailure() {
        request.addHeader("X-Turnstile-Token", "test-only");
        var sent = ArgumentCaptor.forClass(HttpRequest.class);
        when(client.sendAsync(sent.capture(), ArgumentMatchers.<HttpResponse.BodyHandler<byte[]>>any()))
                .thenAnswer(invocation -> reply(200, VALID))
                .thenAnswer(invocation -> reply(200, "{\"success\":false,\"error-codes\":[\"timeout-or-duplicate\"]}"))
                .thenAnswer(invocation -> reply(200, VALID.replace("guest", "other")))
                .thenAnswer(invocation -> reply(200, VALID.replace("chat.example.test", "other.example.test")))
                .thenAnswer(invocation -> reply(200, VALID.replace("true", "\"true\"")))
                .thenAnswer(invocation -> reply(200, "not json"))
                .thenAnswer(invocation -> reply(503, VALID))
                .thenReturn(CompletableFuture.failedFuture(new HttpTimeoutException("timeout")));
        verifier.requireGuestVerification(request);
        assertThat(sent.getValue().method()).isEqualTo("POST");
        assertThat(sent.getValue().uri().toString())
                .isEqualTo("https://challenges.cloudflare.com/turnstile/v0/siteverify");
        assertThat(sent.getValue().timeout()).isPresent();
        for (int i = 0; i < 7; i++) denied();
        assertThat(sent.getAllValues()).hasSize(8);
    }

    private void denied() {
        assertThatThrownBy(() -> verifier.requireGuestVerification(request))
                .isInstanceOfSatisfying(ApiError.class, ex -> {
                    assertThat(ex.status).isEqualTo(403);
                    assertThat(ex.code).isEqualTo("verification_failed");
                });
    }

    @SuppressWarnings("unchecked")
    private CompletableFuture<HttpResponse<byte[]>> reply(int status, String body) {
        HttpResponse<byte[]> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(status);
        when(response.body()).thenReturn(body.getBytes(StandardCharsets.UTF_8));
        return CompletableFuture.completedFuture(response);
    }
}
