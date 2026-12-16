package dev.modelport;

import jakarta.annotation.PreDestroy;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Collections;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

@Component
final class Turnstile {
    private static final URI VERIFY = URI.create("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build();
    private final String hostname;
    private final String siteKey;
    private final String secret;
    private final HttpClient client;

    @Autowired
    Turnstile(ChatOrigin origin, @Value("${modelport.turnstile.sitekey:}") String siteKey) throws IOException {
        this(origin, siteKey, origin.hosted() ? Files.readString(Path.of("/run/secrets/turnstile")) : "",
                origin.hosted() ? HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY)
                        .followRedirects(HttpClient.Redirect.NEVER).connectTimeout(Duration.ofSeconds(3)).build() : null);
    }

    Turnstile(ChatOrigin origin, String siteKey, String secret, HttpClient client) {
        this.hostname = origin.publicHost();
        this.siteKey = origin.hosted() ? siteKey.strip() : null;
        this.secret = secret.strip();
        this.client = client;
        if (origin.hosted() && (this.siteKey.isEmpty() || this.secret.isEmpty() || this.siteKey.equals(this.secret))) {
            throw new IllegalArgumentException("Hosted guest verification requires distinct site and secret keys.");
        }
    }

    String siteKey() {
        return siteKey;
    }

    void requireGuestVerification(HttpServletRequest request) {
        requireVerification(request, "guest");
    }

    void requireEmailVerification(HttpServletRequest request) {
        requireVerification(request, "email");
    }

    private void requireVerification(HttpServletRequest request, String action) {
        if (siteKey == null) return; // Local HTTP never reads a secret or calls Siteverify.
        var tokens = Collections.list(request.getHeaders("X-Turnstile-Token"));
        if (tokens.size() != 1 || tokens.getFirst().isBlank() || tokens.getFirst().length() > 2048
                || !verify(tokens.getFirst(), action)) {
            throw new ApiError(403, "verification_failed", "Please verify again to continue.");
        }
    }

    private boolean verify(String token, String action) {
        // No remote IP, cookies, prompts or client metadata are forwarded.
        String form = "secret=" + URLEncoder.encode(secret, StandardCharsets.UTF_8)
                + "&response=" + URLEncoder.encode(token, StandardCharsets.UTF_8);
        var request = HttpRequest.newBuilder(VERIFY).timeout(Duration.ofSeconds(8))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(form)).build();
        try {
            var pending = client.sendAsync(request, HttpResponse.BodyHandlers.ofByteArray());
            try {
                var reply = pending.get(8, TimeUnit.SECONDS);
                if (reply.statusCode() != 200) return false;
                var result = JSON.readTree(reply.body());
                return result.path("success").isBoolean() && result.get("success").asBoolean()
                        && action.equals(result.path("action").asString(""))
                        && hostname.equals(result.path("hostname").asString(""));
            } finally {
                if (!pending.isDone()) pending.cancel(true);
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (ExecutionException | TimeoutException | RuntimeException ignored) {
            // Fail closed without logging token, server response or exception text.
        }
        return false;
    }

    @PreDestroy
    void stop() {
        if (client != null) client.shutdownNow();
    }
}
