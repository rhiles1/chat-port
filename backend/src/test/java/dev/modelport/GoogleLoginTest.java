package dev.modelport;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import jakarta.servlet.http.Cookie;
import java.io.ByteArrayOutputStream;
import java.net.URI;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.interfaces.RSAPublicKey;
import java.time.Instant;
import java.util.Base64;
import java.util.Date;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.mockito.ArgumentMatchers;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.*;

// Real Redis, PostgreSQL and RSA verification, with no external identity or mail calls.
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"modelport.model=demo", "modelport.public.host="})
class GoogleLoginTest {
    private static final String CLIENT = "fixture.apps.googleusercontent.com";
    private static final String HOST = "chat.example.test";
    private static final String SECRET = "fake-client-credential";
    private static KeyPair signingKey;
    private final String subject = UUID.randomUUID().toString();
    private final String email = UUID.randomUUID() + "@example.test";
    private final ChatOrigin origin = new ChatOrigin(HOST);
    private final HttpClient http = mock(HttpClient.class);
    private final LoginDelivery mail = mock(LoginDelivery.class);
    private final Turnstile turnstile = mock(Turnstile.class);
    private final String csrf = GuestSessions.token();
    @Autowired StringRedisTemplate redis;
    @Autowired JdbcClient db;
    private AccountController controller;
    private AccountSessions sessions;
    private GoogleOidc oidc;

    @BeforeAll
    static void keys() throws Exception {
        var keys = KeyPairGenerator.getInstance("RSA");
        keys.initialize(2048);
        signingKey = keys.generateKeyPair();
    }

    @BeforeEach
    void setup() {
        var decoder = NimbusJwtDecoder.withPublicKey((RSAPublicKey) signingKey.getPublic()).build();
        oidc = new GoogleOidc(origin, CLIENT, SECRET, http, decoder);
        var google = new GoogleLogin(redis, oidc);
        sessions = new AccountSessions(redis, db, origin, mail);
        var guests = new GuestSessions(redis, mock(ChatProvider.class), origin, turnstile, mail, google);
        controller = new AccountController(mock(LoginCodes.class), guests, sessions, google, turnstile);
    }

    @AfterEach
    void clear() {
        SecurityContextHolder.clearContext();
    }

    @Test
    @SuppressWarnings("unchecked")
    void singleUseBrowserBindingAndPkceProtectTheCodeExchange() throws Exception {
        var start = new MockHttpServletResponse();
        var params = launch(start);
        var browser = start.getCookie(GoogleLogin.COOKIE);
        assertThat(start.getHeader("Set-Cookie")).contains("Secure", "HttpOnly", "SameSite=Lax",
                "Path=" + GoogleLogin.CALLBACK, "Max-Age=300").doesNotContain("Domain=");
        assertThat(params).containsEntry("client_id", CLIENT).containsEntry("response_type", "code")
                .containsEntry("redirect_uri", "https://" + HOST + GoogleLogin.CALLBACK)
                .containsEntry("code_challenge_method", "S256").doesNotContainKeys("client_secret", "code_verifier");
        assertThat(params.get("scope").split(" ")).containsExactlyInAnyOrder("openid", "email");
        String state = params.get("state");
        var badBrowser = new Cookie(GoogleLogin.COOKIE, GuestSessions.token());
        assertThat(callback(state, badBrowser, false).getHeader("Location")).isEqualTo("/?signin=failed");
        verifyNoInteractions(http);

        String idToken = sign(signingKey, claims(params.get("nonce")));
        HttpResponse<byte[]> token = mock(HttpResponse.class);
        when(token.statusCode()).thenReturn(200);
        when(token.body()).thenReturn(new JsonMapper().writeValueAsBytes(Map.of("id_token", idToken)));
        var sent = ArgumentCaptor.forClass(HttpRequest.class);
        when(http.send(sent.capture(), ArgumentMatchers.<HttpResponse.BodyHandler<byte[]>>any())).thenReturn(token);
        var result = callback(state, browser, false);
        assertThat(result.getHeader("Location")).isEqualTo("/");
        assertThat(result.getContentAsByteArray()).isEmpty();
        assertThat(result.getCookie(GoogleLogin.COOKIE).getMaxAge()).isZero();
        assertThat(result.getCookie("MP_CSRF").getValue()).isNotEqualTo(csrf);
        assertThat(sent.getValue().uri().toString()).isEqualTo("https://oauth2.googleapis.com/token");
        var form = parameters(body(sent.getValue()));
        var hash = MessageDigest.getInstance("SHA-256").digest(form.get("code_verifier").getBytes(StandardCharsets.US_ASCII));
        assertThat(Base64.getUrlEncoder().withoutPadding().encodeToString(hash)).isEqualTo(params.get("code_challenge"));
        assertThat(form).containsEntry("code", "example/code").containsEntry("client_id", CLIENT)
                .containsEntry("redirect_uri", params.get("redirect_uri"));
        var login = result.getCookie(AccountSessions.COOKIE);
        var authenticated = sessions.authenticate(UsernamePasswordAuthenticationToken
                .unauthenticated("session", login.getValue()));
        assertThat(((AccountIdentity) authenticated.getPrincipal()).email()).isEqualTo(email);
        assertThat(callback(state, browser, false).getHeader("Location")).isEqualTo("/?signin=failed");
        assertThat(sent.getAllValues()).hasSize(1);
    }

    @Test
    void cancellationConsumesStateAndExpiredStateNeverReachesTheProvider() {
        var start = new MockHttpServletResponse();
        var params = launch(start);
        var browser = start.getCookie(GoogleLogin.COOKIE);
        String state = params.get("state");
        String key = "mp:oidc:pending:" + GuestSessions.digest("state:" + state + "." + browser.getValue());
        assertThat(redis.getExpire(key)).isBetween(295L, 300L);
        assertThat(callback(state, browser, true).getHeader("Location")).isEqualTo("/?signin=cancelled");
        assertThat(redis.hasKey(key)).isFalse();
        assertThat(callback(state, browser, false).getHeader("Location")).isEqualTo("/?signin=failed");
        var next = new MockHttpServletResponse();
        String expired = launch(next).get("state");
        var second = next.getCookie(GoogleLogin.COOKIE);
        String expiredKey = "mp:oidc:pending:" + GuestSessions.digest("state:" + expired + "." + second.getValue());
        redis.expire(expiredKey, java.time.Duration.ZERO);
        assertThat(callback(expired, second, false).getHeader("Location")).isEqualTo("/?signin=failed");
        verifyNoInteractions(http);
    }

    @Test
    void checksSignatureNonceIssuerAudienceAuthorizedPartyTimesAndVerifiedEmail() throws Exception {
        String nonce = GuestSessions.token();
        assertThat(oidc.validate(sign(signingKey, claims(nonce)), nonce).subject()).isEqualTo(subject);
        var keys = KeyPairGenerator.getInstance("RSA");
        keys.initialize(2048);
        String forged = sign(keys.generateKeyPair(), claims(nonce));
        assertThatThrownBy(() -> oidc.validate(forged, nonce)).isInstanceOf(RuntimeException.class);
        for (var invalid : java.util.List.of(
                claims(nonce).issuer("https://other.example.test"),
                claims(nonce).audience("other"),
                claims(nonce).claim("azp", "other"),
                claims(nonce).claim("email_verified", false),
                claims(nonce).subject(""),
                claims(nonce).expirationTime(Date.from(Instant.now().minusSeconds(1))),
                claims(nonce).notBeforeTime(Date.from(Instant.now().plusSeconds(45))),
                claims(nonce).issueTime(Date.from(Instant.now().plusSeconds(120))),
                claims(nonce).issueTime(Date.from(Instant.now().minusSeconds(600))),
                claims("wrong"))) {
            String token = sign(signingKey, invalid);
            assertThatThrownBy(() -> oidc.validate(token, nonce)).isInstanceOf(RuntimeException.class);
        }
    }

    @Test
    void onlyVerifiedGmailLinksAndSubjectAlwaysWinsOverEmail() {
        String gmail = UUID.randomUUID() + "@gmail.com";
        UUID owner = create(gmail);
        create(email);
        assertThat(sessions.googleAccount(new GoogleOidc.User(subject, gmail)).id()).isEqualTo(owner);
        assertThat(sessions.mailboxAccount(gmail).id()).isEqualTo(owner);
        var returning = sessions.googleAccount(new GoogleOidc.User(subject, email));
        assertThat(returning.id()).isEqualTo(owner);
        assertThat(returning.email()).isEqualTo(gmail);
        assertThatThrownBy(() -> sessions.googleAccount(new GoogleOidc.User(UUID.randomUUID().toString(), gmail)))
                .isInstanceOf(ApiError.class);
        String other = UUID.randomUUID() + "@gmail.com";
        var first = sessions.googleAccount(new GoogleOidc.User(UUID.randomUUID().toString(), other));
        assertThat(sessions.mailboxAccount(other)).isEqualTo(first);
    }

    @Test
    void independentNonGmailIdentitiesKeepTheirOwnAccountsInEitherOrder() {
        for (boolean googleFirst : new boolean[]{true, false}) {
            String address = UUID.randomUUID() + "@outlook.com";
            var user = new GoogleOidc.User(UUID.randomUUID().toString(), address);
            var first = googleFirst ? sessions.googleAccount(user) : sessions.mailboxAccount(address);
            var second = googleFirst ? sessions.mailboxAccount(address) : sessions.googleAccount(user);
            assertThat(first.id()).isNotEqualTo(second.id());
            assertThat(first.email()).isEqualTo(address);
            assertThat(second.email()).isEqualTo(address);
            assertThat(sessions.mailboxAccount(address)).isEqualTo(googleFirst ? second : first);
            assertThat(sessions.googleAccount(user)).isEqualTo(googleFirst ? first : second);
            assertThatThrownBy(() -> sessions.googleAccount(new GoogleOidc.User(UUID.randomUUID().toString(), address)))
                    .isInstanceOf(ApiError.class);
        }
    }

    @Test
    void deletingOneIdentityLeavesTheOtherIntactAndNeverTransfersAProfileOrSession() {
        when(mail.enabled()).thenReturn(true);
        for (boolean googleFirst : new boolean[]{true, false}) {
            String address = UUID.randomUUID() + "@outlook.com";
            var user = new GoogleOidc.User(UUID.randomUUID().toString(), address);
            var deleted = new MockHttpServletResponse();
            if (googleFirst) sessions.signInGoogle(post(), deleted, new GoogleLogin.Result(user, "", ""));
            else sessions.signIn(post(), deleted, address);
            var first = AccountIdentity.requireId();
            sessions.update("Former profile", "dark");
            var token = UsernamePasswordAuthenticationToken.unauthenticated("session",
                    deleted.getCookie(AccountSessions.COOKIE).getValue());
            var signedIn = (AccountIdentity) sessions.authenticate(token).getPrincipal();
            assertThat(signedIn.email()).isEqualTo(address);
            assertThat(signedIn.displayName()).isEqualTo("Former profile");
            var survivor = googleFirst ? sessions.mailboxAccount(address) : sessions.googleAccount(user);
            assertThat(survivor.id()).isNotEqualTo(first);
            assertThat(db.sql("DELETE FROM app_users WHERE id = ?").param(first).update()).isOne();
            var returning = googleFirst ? sessions.mailboxAccount(address) : sessions.googleAccount(user);
            assertThat(returning).isEqualTo(survivor);
            var replacement = googleFirst ? sessions.googleAccount(user) : sessions.mailboxAccount(address);
            assertThat(replacement.id()).isNotIn(first, survivor.id());
            assertThat(replacement.displayName()).isEmpty();
            assertThat(returning.displayName()).isEmpty();
            assertThatThrownBy(() -> sessions.authenticate(token)).isInstanceOf(BadCredentialsException.class);
        }
    }

    @Test
    void concurrentFirstSignInsConvergeOnOneAccountPerIdentity() throws Exception {
        try (var tasks = Executors.newVirtualThreadPerTaskExecutor()) {
            for (String domain : new String[]{"@gmail.com", "@outlook.com"}) {
                String address = UUID.randomUUID() + domain;
                var user = new GoogleOidc.User(UUID.randomUUID().toString(), address);
                var start = new CyclicBarrier(4);
                var results = new java.util.ArrayList<java.util.concurrent.Future<AccountIdentity>>();
                for (int i = 0; i < 4; i++) {
                    boolean viaGoogle = i % 2 == 0;
                    results.add(tasks.submit(() -> {
                        start.await(5, TimeUnit.SECONDS);
                        return viaGoogle ? sessions.googleAccount(user) : sessions.mailboxAccount(address);
                    }));
                }
                var google = results.get(0).get(10, TimeUnit.SECONDS);
                var mailbox = results.get(1).get(10, TimeUnit.SECONDS);
                assertThat(results.get(2).get(10, TimeUnit.SECONDS)).isEqualTo(google);
                assertThat(results.get(3).get(10, TimeUnit.SECONDS)).isEqualTo(mailbox);
                assertThat(google.id().equals(mailbox.id())).isEqualTo(domain.equals("@gmail.com"));
                int count = db.sql("SELECT count(*) FROM app_users WHERE email = ? OR google_email = ?")
                        .params(address, address).query(Integer.class).single();
                assertThat(count).isEqualTo(domain.equals("@gmail.com") ? 1 : 2);
            }
        }
    }

    @Test
    void hostedMailFlagIsIgnoredLocallyAndMailpitIsLocalOnly() {
        var local = new ChatOrigin("");
        assertThat(new LoginDelivery(local, true, "").enabled()).isFalse();
        assertThat(new LoginDelivery(local, false, "http://mailpit:8025").enabled()).isTrue();
        assertThat(new LoginDelivery(origin, true, "").enabled()).isTrue();
        assertThat(new LoginDelivery(origin, false, "").enabled()).isFalse();
        assertThatThrownBy(() -> new LoginDelivery(origin, true, "http://mailpit:8025"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void localOrMissingConfigurationDisablesGoogleAndEmailRequiresItsOwnChallenge() {
        assertThat(new GoogleOidc(new ChatOrigin(""), CLIENT, SECRET, http, null).enabled()).isFalse();
        assertThat(new GoogleOidc(origin, CLIENT, "", http, null).enabled()).isFalse();
        var request = post();
        request.setContent(new JsonMapper().writeValueAsBytes(Map.of("email", email)));
        doThrow(AccountIdentity.signInRequired()).when(turnstile).requireEmailVerification(request);
        assertThatThrownBy(() -> controller.requestCode(request)).isInstanceOf(ApiError.class);
        verify(turnstile).requireEmailVerification(request);
    }

    private UUID create(String email) {
        var id = UUID.randomUUID();
        db.sql("INSERT INTO app_users (id, email) VALUES (?, ?)").params(id, email).update();
        return id;
    }

    private MockHttpServletRequest post() {
        var request = new MockHttpServletRequest("POST", "/api/auth/google");
        request.addHeader("Host", HOST);
        request.addHeader("Origin", "https://" + HOST);
        request.setCookies(new Cookie("MP_CSRF", csrf));
        request.addHeader("X-CSRF-Token", csrf);
        request.setContent("{}".getBytes(StandardCharsets.UTF_8));
        return request;
    }

    private Map<String, String> launch(MockHttpServletResponse response) {
        String url = controller.google(post(), response).get("url");
        assertThat(url).startsWith("https://accounts.google.com/o/oauth2/v2/auth?").doesNotContain(SECRET);
        return parameters(URI.create(url).getRawQuery());
    }

    private MockHttpServletResponse callback(String state, Cookie browser, boolean canceled) {
        var request = new MockHttpServletRequest("GET", GoogleLogin.CALLBACK);
        request.setCookies(browser);
        request.setParameter("state", state);
        if (canceled) request.setParameter("error", "access_denied");
        else request.setParameter("code", "example/code");
        var response = new MockHttpServletResponse();
        controller.callback(request, response);
        assertThat(response.getStatus()).isEqualTo(303);
        return response;
    }

    private JWTClaimsSet.Builder claims(String nonce) {
        return new JWTClaimsSet.Builder().issuer("https://accounts.google.com").audience(CLIENT)
                .issueTime(Date.from(Instant.now())).expirationTime(Date.from(Instant.now().plusSeconds(3600)))
                .subject(subject).claim("azp", CLIENT).claim("nonce", nonce)
                .claim("email", email).claim("email_verified", true);
    }

    private static String sign(KeyPair key, JWTClaimsSet.Builder claims) throws Exception {
        var jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.RS256), claims.build());
        jwt.sign(new RSASSASigner(key.getPrivate()));
        return jwt.serialize();
    }

    private static Map<String, String> parameters(String raw) {
        var values = new HashMap<String, String>();
        for (String pair : raw.split("&")) {
            String[] parts = pair.split("=", 2);
            values.put(parts[0], URLDecoder.decode(parts[1], StandardCharsets.UTF_8));
        }
        return values;
    }

    private static String body(HttpRequest request) {
        var output = new ByteArrayOutputStream();
        request.bodyPublisher().orElseThrow().subscribe(new Flow.Subscriber<>() {
            @Override public void onSubscribe(Flow.Subscription s) { s.request(Long.MAX_VALUE); }
            @Override public void onNext(ByteBuffer buffer) {
                byte[] bytes = new byte[buffer.remaining()];
                buffer.get(bytes);
                output.writeBytes(bytes);
            }
            @Override public void onError(Throwable ex) { throw new AssertionError(ex); }
            @Override public void onComplete() {}
        });
        return output.toString(StandardCharsets.UTF_8);
    }
}
