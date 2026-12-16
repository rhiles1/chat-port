package dev.modelport;

import jakarta.annotation.PreDestroy;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

@Component
final class LoginCodes {
    private static final Pattern LOCAL = Pattern.compile("[a-z0-9!#$%&'*+/=?^_`{|}~.-]+");
    private static final Pattern LABEL = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?");

    // Reserve all limits in one operation. Issuance caps per 15 minutes apply
    // globally, per normalized address, and per browser in that order.
    private static final DefaultRedisScript<Long> ISSUE = new DefaultRedisScript<>("""
            if redis.call('exists', KEYS[1]) == 1 then return 0 end
            local caps = {100, 5, 10}
            for i = 2, 4 do
                if tonumber(redis.call('get', KEYS[i]) or '0') >= caps[i-1] then return 0 end
            end
            for i = 2, 4 do
                if redis.call('incr', KEYS[i]) == 1 then redis.call('expire', KEYS[i], 900) end
            end
            redis.call('set', KEYS[1], '1', 'EX', 60)
            redis.call('hset', KEYS[5], 'browser', ARGV[1], 'proof', ARGV[2], 'remaining', 5)
            redis.call('expire', KEYS[5], 600)
            return 1
            """, Long.class);
    private static final DefaultRedisScript<Long> CONSUME = new DefaultRedisScript<>("""
            if redis.call('hget', KEYS[1], 'browser') ~= ARGV[1] then return 0 end
            if redis.call('hget', KEYS[1], 'proof') == ARGV[2] then
                redis.call('del', KEYS[1])
                return 1
            end
            if redis.call('hincrby', KEYS[1], 'remaining', -1) <= 0 then redis.call('del', KEYS[1]) end
            return 0
            """, Long.class);
    private static final DefaultRedisScript<Long> DISCARD = new DefaultRedisScript<>("""
            if redis.call('hget', KEYS[1], 'proof') == ARGV[1] then return redis.call('del', KEYS[1]) end
            return 0
            """, Long.class);

    private final StringRedisTemplate redis;
    private final LoginDelivery delivery;
    private final SecureRandom random = new SecureRandom();
    private final SecretKeySpec pepper;
    private final ThreadPoolExecutor mail = new ThreadPoolExecutor(2, 2, 30, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(32), Thread.ofPlatform().daemon().name("login-mail-", 0).factory());

    LoginCodes(StringRedisTemplate redis, LoginDelivery delivery) {
        this.redis = redis;
        this.delivery = delivery;
        // The single API process never persists its HMAC key. Pending codes expire on restart.
        byte[] secret = new byte[32];
        random.nextBytes(secret);
        pepper = new SecretKeySpec(secret, "HmacSHA256");
    }

    static String normalize(String raw) {
        if (raw.codePoints().anyMatch(c -> c > 127 || Character.isISOControl(c))) throw invalidAddress();
        String email = raw.strip().toLowerCase(Locale.ROOT);
        int at = email.indexOf('@');
        if (email.length() > 254 || at < 1 || at > 64 || email.contains("..")) throw invalidAddress();
        String local = email.substring(0, at);
        String[] domain = email.substring(at + 1).split("[.]", -1);
        if (!LOCAL.matcher(local).matches() || local.startsWith(".") || local.endsWith(".") || domain.length < 2) {
            throw invalidAddress();
        }
        for (String label : domain) if (!LABEL.matcher(label).matches()) throw invalidAddress();
        if (domain[domain.length - 1].chars().allMatch(Character::isDigit)) throw invalidAddress();
        return email;
    }

    private static ApiError invalidAddress() {
        return ApiError.invalid("Enter a valid email address.");
    }

    void request(String email, String csrf) {
        if (!delivery.enabled()) throw ApiError.unavailable();
        String address = mac("address:" + email);
        String browser = mac("browser:" + csrf);
        String code = String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000));
        String proof = mac(address + browser + code);
        String key = "mp:otp:" + address;
        List<String> keys = List.of("mp:resend:" + address, "mp:mail:total", "mp:mail:address:" + address,
                "mp:mail:browser:" + browser, key);
        if (!Long.valueOf(1).equals(redis.execute(ISSUE, keys, browser, proof))) return;
        // Never reveal address eligibility or mail service timing in the HTTP response.
        try {
            mail.execute(() -> {
                try {
                    if (delivery.allowed(email)) delivery.send(email, code);
                    else discard(key, proof);
                } catch (RuntimeException unavailable) {
                    discard(key, proof);
                }
            });
        } catch (RejectedExecutionException busy) {
            discard(key, proof);
        }
    }

    private void discard(String key, String proof) {
        try {
            redis.execute(DISCARD, List.of(key), proof);
        } catch (RuntimeException unavailable) {
            // The Redis expiry still bounds the lifetime of an undelivered challenge.
        }
    }

    void verify(String email, String code, String csrf) {
        String address = mac("address:" + email);
        String browser = mac("browser:" + csrf);
        if (!delivery.enabled() || !code.matches("[0-9]{6}")
                || !Long.valueOf(1).equals(redis.execute(CONSUME, List.of("mp:otp:" + address),
                        browser, mac(address + browser + code))) || !delivery.allowed(email)) {
            throw new ApiError(401, "invalid_code", "The code is invalid or has expired.");
        }
    }

    private String mac(String value) {
        try {
            Mac hmac = Mac.getInstance("HmacSHA256");
            hmac.init(pepper);
            return HexFormat.of().formatHex(hmac.doFinal(value.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException unsupported) {
            throw new IllegalStateException("Login verification unavailable.");
        }
    }

    @PreDestroy
    void stop() {
        mail.shutdownNow();
    }
}
