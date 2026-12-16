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
import java.util.HexFormat;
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
    private static final Pattern LOCAL = Pattern.compile("(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?");
    private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9_-]{43}");

    private final StringRedisTemplate redis;
    private final ChatProvider provider;
    private final SecureRandom random = new SecureRandom();

    GuestSessions(StringRedisTemplate redis, ChatProvider provider) {
        this.redis = redis;
        this.provider = provider;
    }

    record Bootstrap(String model, boolean available, boolean sessionActive, String csrfToken,
                     ChatProvider.Limits limits) {}

    private Bootstrap describe(boolean active, String csrf) {
        return new Bootstrap(provider.model(), provider.available(), active, csrf, provider.limits());
    }

    Bootstrap bootstrap(HttpServletRequest request, HttpServletResponse response) {
        requireHost(request);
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
            String value = token();
            redis.opsForValue().set(key(value), UUID.randomUUID().toString(), TTL);
            setCookie(response, GUEST, value);
        }
        return describe(true, csrf);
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
        String guest = cookie(request, GUEST);
        if (guest == null) return null;
        String ref = redis.opsForValue().get(key(guest));
        return ref == null ? null : UUID.fromString(ref);
    }

    private static String requireHost(HttpServletRequest request) {
        String host = request.getHeader(HttpHeaders.HOST);
        if (host == null || !LOCAL.matcher(host).matches()) {
            throw new ApiError(403, "forbidden", "Use the local chat address.");
        }
        return host;
    }

    private static String requireMutation(HttpServletRequest request) {
        String csrf = cookie(request, CSRF);
        String origin = "http://" + requireHost(request);
        if (!origin.equals(request.getHeader(HttpHeaders.ORIGIN))
                || csrf == null || !csrf.equals(request.getHeader("X-CSRF-Token"))) {
            throw new ApiError(403, "forbidden", "Refresh the local chat before continuing.");
        }
        return csrf;
    }

    private static String cookie(HttpServletRequest request, String name) {
        if (request.getCookies() == null) return null;
        String value = null;
        for (Cookie cookie : request.getCookies()) {
            if (!cookie.getName().equals(name)) continue;
            if (value != null || !TOKEN.matcher(cookie.getValue()).matches()) return null;
            value = cookie.getValue();
        }
        return value;
    }

    private static void setCookie(HttpServletResponse response, String name, String value) {
        var builder = ResponseCookie.from(name, value).httpOnly(true).secure(false)
                .path("/").sameSite("Strict");
        if (GUEST.equals(name)) builder.maxAge(TTL);
        response.addHeader(HttpHeaders.SET_COOKIE, builder.build().toString());
    }

    private String token() {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    static String key(String guest) {
        try {
            var hash = MessageDigest.getInstance("SHA-256").digest(guest.getBytes(StandardCharsets.US_ASCII));
            return "mp:guest:" + HexFormat.of().formatHex(hash);
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
    }
}
