package dev.modelport;

import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.Collections;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;

@Component
final class GuestSessions {
    private static final String GUEST = "MP_SESSION";
    private static final String CSRF = "MP_CSRF";
    private static final Duration TTL = Duration.ofMinutes(30);
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");

    private final StringRedisTemplate redis;
    private final ChatProvider provider;
    private final ChatOrigin origin;
    private final Turnstile turnstile;
    private final LoginDelivery delivery;
    private final GoogleLogin google;
    private static final SecureRandom RANDOM = new SecureRandom();

    GuestSessions(StringRedisTemplate redis, ChatProvider provider, ChatOrigin origin, Turnstile turnstile,
                  LoginDelivery delivery, GoogleLogin google) {
        this.redis = redis;
        this.provider = provider;
        this.origin = origin;
        this.turnstile = turnstile;
        this.delivery = delivery;
        this.google = google;
    }

    record Bootstrap(String model, boolean available, boolean sessionActive, String csrfToken,
                     ChatProvider.Limits limits, String turnstileSiteKey, boolean authEnabled,
                     AccountIdentity account, boolean googleEnabled, boolean localMail, List<RemoteModel> catalog) {}

    private Bootstrap describe(boolean active, String csrf) {
        return new Bootstrap(provider.model(), provider.available(), active, csrf, provider.limits(), turnstile.siteKey(),
                delivery.enabled(), AccountIdentity.current(), google.enabled(), !origin.hosted() && delivery.localMail(),
                RemoteModel.catalog(provider));
    }

    Bootstrap bootstrap(HttpServletRequest request, HttpServletResponse response) {
        origin.check(request, false);
        String csrf = cookie(request, CSRF);
        if (csrf == null) {
            csrf = token();
            setCookie(response, CSRF, csrf);
        }
        return describe(lookup(request) != null, csrf);
    }

    Bootstrap guest(HttpServletRequest request, HttpServletResponse response) {
        String csrf = requireMutation(request);
        if (lookup(request) == null) {
            turnstile.requireGuestVerification(request);
            String value = token();
            redis.opsForValue().set(key(value), UUID.randomUUID().toString(), TTL);
            setCookie(response, GUEST, value);
        }
        return describe(true, csrf);
    }

    Bootstrap accountChanged(HttpServletRequest request, HttpServletResponse response) {
        String guest = cookie(request, GUEST);
        if (guest != null) redis.delete(key(guest));
        // Strict cookies can be absent on a cross-site sign-in redirect.
        response.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(GUEST, "").httpOnly(true)
                .secure(origin.hosted()).path("/").sameSite("Strict").maxAge(Duration.ZERO).build().toString());
        String csrf = token();
        setCookie(response, CSRF, csrf);
        boolean signedIn = AccountIdentity.current() != null;
        return describe(signedIn, csrf);
    }

    UUID requireGuest(HttpServletRequest request) {
        requireMutation(request);
        UUID owner = lookup(request);
        if (owner == null) {
            throw new ApiError(401, "session_expired", "Start a new guest session to continue.");
        }
        return owner;
    }

    private UUID lookup(HttpServletRequest request) {
        UUID account = AccountIdentity.currentId();
        if (account != null) return account;
        String guest = cookie(request, GUEST);
        if (guest == null) return null;
        String ref = redis.opsForValue().get(key(guest));
        return ref == null ? null : UUID.fromString(ref);
    }

    String requireMutation(HttpServletRequest request) {
        origin.check(request, true);
        String csrf = cookie(request, CSRF);
        if (csrf == null || !Collections.list(request.getHeaders("X-CSRF-Token")).equals(List.of(csrf))) {
            throw new ApiError(403, "forbidden", "Refresh the chat before continuing.");
        }
        return csrf;
    }

    static String cookie(HttpServletRequest request, String name) {
        if (request.getCookies() == null) return null;
        String value = null;
        for (Cookie cookie : request.getCookies()) {
            if (!cookie.getName().equals(name)) continue;
            if (value != null || !TOKEN.matcher(cookie.getValue()).matches()) return null;
            value = cookie.getValue();
        }
        return value;
    }

    private void setCookie(HttpServletResponse response, String name, String value) {
        var builder = ResponseCookie.from(name, value).httpOnly(true).secure(origin.hosted())
                .path("/").sameSite("Strict");
        if (GUEST.equals(name)) builder.maxAge(TTL);
        response.addHeader(HttpHeaders.SET_COOKIE, builder.build().toString());
    }

    static String token() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String key(String guest) {
        return "mp:guest:" + digest(guest);
    }

    static String digest(String guest) {
        try {
            var hash = MessageDigest.getInstance("SHA-256").digest(guest.getBytes(StandardCharsets.US_ASCII));
            return HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }
}
