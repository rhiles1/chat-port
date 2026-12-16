package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.time.Duration;
import java.util.List;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

@Component
final class GoogleLogin {
    static final String CALLBACK = "/api/auth/google/callback";
    static final String COOKIE = "__Secure-MP_OIDC";
    private static final Duration TTL = Duration.ofMinutes(5);
    private static final DefaultRedisScript<Long> LIMIT = new DefaultRedisScript<>("""
            local count = redis.call('incr', KEYS[1])
            if count == 1 then redis.call('expire', KEYS[1], 60) end
            if count > 120 then return 0 end
            local browser = redis.call('incr', KEYS[2])
            if browser == 1 then redis.call('expire', KEYS[2], 60) end
            if browser > 5 then return 0 end
            return 1
            """, Long.class);
    private final StringRedisTemplate redis;
    private final GoogleOidc provider;

    GoogleLogin(StringRedisTemplate redis, GoogleOidc provider) {
        this.redis = redis;
        this.provider = provider;
    }

    boolean enabled() {
        return provider.enabled();
    }

    record Result(GoogleOidc.User user, String priorGuest, String priorAccount) {
        @Override public String toString() { return "[Google login]"; }
    }

    String begin(HttpServletRequest request, HttpServletResponse response, String csrf) {
        if (!enabled()) throw ApiError.unavailable();
        if (!Long.valueOf(1).equals(redis.execute(LIMIT,
                List.of("mp:oidc:starts", "mp:oidc:browser:" + GuestSessions.digest(csrf))))) {
            throw new ApiError(429, "rate_limited", "Wait a minute before signing in again.");
        }
        String state = GuestSessions.token();
        String browser = GuestSessions.token();
        String binding = state + "." + browser;
        // A Google callback cannot rely on our Strict session cookies. Save only
        // their digests so a successful exchange can revoke earlier sessions.
        String old = digest(request, "MP_SESSION") + "." + digest(request, AccountSessions.COOKIE);
        redis.opsForValue().set(key(binding), old, TTL);
        cookie(response, browser, TTL);
        return provider.authorizationUrl(state, nonce(binding), verifier(binding));
    }

    Result finish(HttpServletRequest request, HttpServletResponse response) {
        if (!enabled() || !"GET".equals(request.getMethod())) throw AccountIdentity.signInRequired();
        String state = parameter(request, "state");
        String browser = GuestSessions.cookie(request, COOKIE);
        if (browser == null || state == null || !state.matches("[A-Za-z0-9_-]{43}")) {
            throw AccountIdentity.signInRequired();
        }
        String binding = state + "." + browser;
        String prior = redis.opsForValue().getAndDelete(key(binding));
        if (prior == null) throw AccountIdentity.signInRequired();
        cookie(response, "", Duration.ZERO);
        String error = parameter(request, "error");
        String code = parameter(request, "code");
        if ("access_denied".equals(error) && code == null) return null;
        if (error != null || code == null || code.isBlank() || code.length() > 2048) {
            throw AccountIdentity.signInRequired();
        }
        String[] previous = prior.split("[.]", -1);
        var user = provider.exchange(code, nonce(binding), verifier(binding));
        return new Result(user, previous[0], previous[1]);
    }

    private static String parameter(HttpServletRequest request, String name) {
        var values = request.getParameterValues(name);
        if (values == null) return null;
        if (values.length != 1) throw AccountIdentity.signInRequired();
        return values[0];
    }

    private static String digest(HttpServletRequest request, String name) {
        var value = GuestSessions.cookie(request, name);
        return value == null ? "" : GuestSessions.digest(value);
    }

    // Domain-separated digests bind all three values to independent 256-bit
    // state and cookie secrets. Redis holds neither the verifier nor the cookie.
    private static String key(String binding) { return "mp:oidc:pending:" + GuestSessions.digest("state:" + binding); }
    private static String nonce(String binding) { return GuestSessions.digest("nonce:" + binding); }
    private static String verifier(String binding) { return GuestSessions.digest("pkce:" + binding); }

    private static void cookie(HttpServletResponse response, String value, Duration ttl) {
        response.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(COOKIE, value)
                .httpOnly(true).secure(true).sameSite("Lax").path(CALLBACK).maxAge(ttl).build().toString());
    }
}
