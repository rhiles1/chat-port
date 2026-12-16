package dev.modelport;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Semaphore;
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
    private static final DefaultRedisScript<Long> RESERVE = new DefaultRedisScript<>("""
            local cooldown = redis.call('ttl', KEYS[1])
            local wait = cooldown >= 0 and math.max(1, cooldown) or 0
            local caps = {100, 5, 10}
            for i = 2, 4 do
                if tonumber(redis.call('get', KEYS[i]) or '0') >= caps[i-1] then
                    wait = math.max(wait, 1, redis.call('ttl', KEYS[i]))
                end
            end
            if wait > 0 then return wait end
            for i = 2, 4 do
                if redis.call('incr', KEYS[i]) == 1 then redis.call('expire', KEYS[i], 900) end
            end
            redis.call('set', KEYS[1], '1', 'EX', 60)
            return 0
            """, Long.class);
    private static final DefaultRedisScript<Long> STORE = new DefaultRedisScript<>("""
            redis.call('hset', KEYS[1], 'browser', ARGV[1], 'proof', ARGV[2], 'remaining', 5)
            return redis.call('expire', KEYS[1], 600)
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

    private final StringRedisTemplate redis;
    private final LoginDelivery delivery;
    private final SecureRandom random = new SecureRandom();
    private final SecretKeySpec pepper;
    private final Semaphore sendSlots = new Semaphore(4);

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
        if (!delivery.enabled() || !sendSlots.tryAcquire()) throw ApiError.mailUnavailable();
        try {
            String address = mac("address:" + email);
            String browser = mac("browser:" + csrf);
            List<String> keys = List.of("mp:resend:" + address, "mp:mail:total", "mp:mail:address:" + address,
                    "mp:mail:browser:" + browser);
            Long retryAfter = redis.execute(RESERVE, keys);
            if (retryAfter == null) throw ApiError.mailUnavailable();
            if (retryAfter > 0) throw ApiError.mailThrottled(retryAfter);
            // Charge failures against the limits. Replace this browser's proof only
            // once the sender acknowledges the message, preserving pending codes.
            String code = String.format(Locale.ROOT, "%06d", random.nextInt(1_000_000));
            delivery.send(email, code);
            if (!Long.valueOf(1).equals(redis.execute(STORE, challenge(address, browser),
                    browser, mac(address + browser + code)))) throw ApiError.mailUnavailable();
        } finally {
            sendSlots.release();
        }
    }

    private List<String> challenge(String address, String browser) {
        return List.of("mp:otp:" + mac(address + browser));
    }

    void verify(String email, String code, String csrf) {
        String address = mac("address:" + email);
        String browser = mac("browser:" + csrf);
        if (!delivery.enabled() || !code.matches("[0-9]{6}")
                || !Long.valueOf(1).equals(redis.execute(CONSUME, challenge(address, browser),
                        browser, mac(address + browser + code)))) {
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
}
