package dev.modelport;

import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.json.JsonMapper;

@Component
final class GoogleOidc {
    private static final String AUTHORIZATION = "https://accounts.google.com/o/oauth2/v2/auth";
    private static final URI TOKEN = URI.create("https://oauth2.googleapis.com/token");
    private static final String KEYS = "https://www.googleapis.com/oauth2/v3/certs";
    private static final Set<String> ISSUERS = Set.of("https://accounts.google.com", "accounts.google.com");
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private final String clientId;
    private final String clientSecret;
    private final String callback;
    private final HttpClient http;
    private final JwtDecoder decoder;

    @Autowired
    GoogleOidc(ChatOrigin origin, @Value("${modelport.google.client.id:}") String clientId,
               @Value("${modelport.google.client.secret:}") String clientSecret) {
        this(origin, clientId, clientSecret, HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER).proxy(HttpClient.Builder.NO_PROXY)
                .connectTimeout(Duration.ofSeconds(3)).build(), null);
    }

    GoogleOidc(ChatOrigin origin, String clientId, String secret, HttpClient http, JwtDecoder decoder) {
        this.clientId = clientId.strip();
        this.clientSecret = secret.strip();
        this.http = http;
        this.callback = origin.hosted() && !this.clientId.isBlank() && !this.clientSecret.isBlank()
                ? "https://" + origin.publicHost() + GoogleLogin.CALLBACK : null;
        this.decoder = enabled() && decoder == null ? decoder(http) : decoder;
    }

    private static JwtDecoder decoder(HttpClient http) {
        var factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(Duration.ofSeconds(5));
        return NimbusJwtDecoder.withJwkSetUri(KEYS).jwsAlgorithm(SignatureAlgorithm.RS256)
                .restOperations(new RestTemplate(factory)).build();
    }

    boolean enabled() { return callback != null; }

    record User(String subject, String email) {
        @Override public String toString() { return "[Google identity]"; }
    }

    String authorizationUrl(String state, String nonce, String verifier) {
        if (!enabled()) throw ApiError.unavailable();
        return OAuth2AuthorizationRequest.authorizationCode().authorizationUri(AUTHORIZATION)
                .clientId(clientId).redirectUri(callback).scopes(Set.of("openid", "email")).state(state)
                .additionalParameters(Map.of("nonce", nonce, "code_challenge", challenge(verifier),
                        "code_challenge_method", "S256")).build().getAuthorizationRequestUri();
    }

    private static String challenge(String verifier) {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
            return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }

    User exchange(String code, String nonce, String verifier) {
        if (!enabled()) throw ApiError.unavailable();
        var form = Map.of("client_id", clientId, "client_secret", clientSecret, "redirect_uri", callback,
                "grant_type", "authorization_code", "code", code, "code_verifier", verifier);
        String encoded = form.entrySet().stream()
                .map(entry -> entry.getKey() + "=" + URLEncoder.encode(entry.getValue(), StandardCharsets.UTF_8))
                .collect(Collectors.joining("&"));
        var request = HttpRequest.newBuilder(TOKEN).timeout(Duration.ofSeconds(10))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .POST(HttpRequest.BodyPublishers.ofString(encoded)).build();
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() != 200 || response.body().length > 65536) throw AccountIdentity.signInRequired();
            var result = JSON.readTree(response.body());
            if (result.has("error") || !result.path("id_token").isString()) throw AccountIdentity.signInRequired();
            return validate(result.get("id_token").asString(), nonce);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException | RuntimeException rejected) {
            // Neither the authorization code nor tokens belong in exceptions, logs or storage.
        }
        throw AccountIdentity.signInRequired();
    }

    User validate(String token, String nonce) {
        var jwt = decoder.decode(token);
        var claims = jwt.getClaims();
        var now = Instant.now();
        var audience = jwt.getAudience();
        var issued = jwt.getIssuedAt();
        var expires = jwt.getExpiresAt();
        Instant notBefore = jwt.getClaimAsInstant("nbf");
        if (!ISSUERS.contains(String.valueOf(claims.get("iss")))
                || audience == null || !audience.contains(clientId)
                || ((audience.size() != 1 || claims.containsKey("azp")) && !clientId.equals(claims.get("azp")))
                || issued == null || issued.isBefore(now.minusSeconds(360)) || issued.isAfter(now.plusSeconds(30))
                || (notBefore != null && notBefore.isAfter(now.plusSeconds(30)))
                || expires == null || !expires.isAfter(now) || !expires.isAfter(issued)
                || !nonce.equals(claims.get("nonce")) || !Boolean.TRUE.equals(claims.get("email_verified"))
                || !(claims.get("sub") instanceof String subject) || !subject.matches("[!-~]{1,255}")
                || !(claims.get("email") instanceof String email)) {
            throw AccountIdentity.signInRequired();
        }
        return new User(subject, LoginCodes.normalize(email));
    }

    @PreDestroy
    void stop() {
        http.shutdownNow();
    }
}
