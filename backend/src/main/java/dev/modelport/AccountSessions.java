package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;

@Component
final class AccountSessions implements AuthenticationManager {
    static final String COOKIE = "MP_ACCOUNT";
    private static final Duration TTL = Duration.ofHours(24);
    private final StringRedisTemplate redis;
    private final JdbcClient db;
    private final ChatOrigin origin;
    private final LoginDelivery delivery;

    AccountSessions(StringRedisTemplate redis, JdbcClient db, ChatOrigin origin, LoginDelivery delivery) {
        this.redis = redis;
        this.db = db;
        this.origin = origin;
        this.delivery = delivery;
    }

    private static String key(String value) {
        return "mp:account:" + GuestSessions.digest(value);
    }

    private static AccountIdentity account(ResultSet row, int index) throws SQLException {
        return new AccountIdentity(row.getObject("id", UUID.class), row.getString("email"),
                row.getString("display_name"), row.getString("theme"));
    }

    @Override
    public Authentication authenticate(Authentication authentication) {
        String ref = redis.opsForValue().get(key((String) authentication.getCredentials()));
        if (ref == null) throw new BadCredentialsException("Expired session");
        var account = db.sql("""
                SELECT id, coalesce(email, google_email) AS email, display_name, theme FROM app_users WHERE id = ?
                """).param(UUID.fromString(ref)).query(AccountSessions::account).optional()
                .orElseThrow(() -> new BadCredentialsException("Invalid session"));
        return identity(account);
    }

    private static Authentication identity(AccountIdentity account) {
        return UsernamePasswordAuthenticationToken.authenticated(account, null, List.of());
    }

    void signIn(HttpServletRequest request, HttpServletResponse response, String email) {
        if (!delivery.enabled()) throw AccountIdentity.signInRequired();
        establish(request, response, mailboxAccount(email));
    }

    AccountIdentity mailboxAccount(String email) {
        // A third-party email claim from Google lives in a separate namespace.
        return db.sql("""
                INSERT INTO app_users (id, email) VALUES (?, ?)
                ON CONFLICT (email) DO UPDATE SET last_login_at = clock_timestamp()
                WHERE app_users.google_sub IS NULL OR app_users.email LIKE '%@gmail.com'
                RETURNING id, email, display_name, theme
                """).params(UUID.randomUUID(), email).query(AccountSessions::account).optional()
                .orElseThrow(AccountIdentity::signInRequired);
    }

    void signInGoogle(HttpServletRequest request, HttpServletResponse response, GoogleLogin.Result result) {
        if (!origin.hosted()) throw AccountIdentity.signInRequired();
        var account = googleAccount(result.user());
        if (!result.priorGuest().isEmpty()) redis.delete("mp:guest:" + result.priorGuest());
        if (!result.priorAccount().isEmpty()) redis.delete("mp:account:" + result.priorAccount());
        establish(request, response, account);
    }

    private Optional<AccountIdentity> bySubject(String subject) {
        return db.sql("""
                UPDATE app_users SET last_login_at = clock_timestamp() WHERE google_sub = ?
                RETURNING id, coalesce(email, google_email) AS email, display_name, theme
                """).param(subject).query(AccountSessions::account).optional();
    }

    AccountIdentity googleAccount(GoogleOidc.User user) {
        // A changed email claim cannot redirect a returning subject to someone
        // else's account or alter the original login address.
        var known = bySubject(user.subject());
        if (known.isPresent()) return known.get();

        boolean gmail = user.email().endsWith("@gmail.com");
        var created = db.sql(gmail ? """
                INSERT INTO app_users (id, email, google_sub) VALUES (?, ?, ?)
                ON CONFLICT DO NOTHING RETURNING id, email, display_name, theme
                """ : """
                INSERT INTO app_users (id, google_email, google_sub) VALUES (?, ?, ?)
                ON CONFLICT DO NOTHING RETURNING id, google_email AS email, display_name, theme
                """).params(UUID.randomUUID(), user.email(), user.subject())
                .query(AccountSessions::account).optional();
        if (created.isPresent()) return created.get();

        if (gmail) {
            // Google is authoritative only for the exact verified Gmail address.
            var linked = db.sql("""
                    UPDATE app_users SET google_sub = ?, last_login_at = clock_timestamp()
                    WHERE email = ? AND google_sub IS NULL
                    RETURNING id, email, display_name, theme
                    """).params(user.subject(), user.email()).query(AccountSessions::account).optional();
            if (linked.isPresent()) return linked.get();
        }
        // A concurrent sign-in for this same subject may have won the insert.
        return bySubject(user.subject()).orElseThrow(AccountIdentity::signInRequired);
    }

    private void establish(HttpServletRequest request, HttpServletResponse response, AccountIdentity account) {
        revoke(request);
        String cookie = GuestSessions.token();
        redis.opsForValue().set(key(cookie), account.id().toString(), TTL);
        setCookie(response, cookie, TTL);
        SecurityContextHolder.getContext().setAuthentication(identity(account));
    }

    void signOut(HttpServletRequest request, HttpServletResponse response) {
        revoke(request);
        setCookie(response, "", Duration.ZERO);
        SecurityContextHolder.clearContext();
    }

    private void revoke(HttpServletRequest request) {
        String existing = GuestSessions.cookie(request, COOKIE);
        if (existing != null) redis.delete(key(existing));
    }

    private void setCookie(HttpServletResponse response, String value, Duration lifetime) {
        response.addHeader(HttpHeaders.SET_COOKIE, ResponseCookie.from(COOKIE, value)
                .httpOnly(true).sameSite("Strict").secure(origin.hosted())
                .path("/").maxAge(lifetime).build().toString());
    }

    void update(String displayName, String theme) {
        if (displayName.length() > 60 || displayName.codePoints().anyMatch(
                c -> Character.isISOControl(c) || c >= 0xd800 && c <= 0xdfff)
                || !List.of("light", "dark", "system").contains(theme)) {
            throw ApiError.invalid("Use a name up to 60 characters and a supported theme.");
        }
        var account = db.sql("""
                UPDATE app_users SET display_name = ?, theme = ?, updated_at = clock_timestamp()
                WHERE id = ? RETURNING id, coalesce(email, google_email) AS email, display_name, theme
                """).params(displayName.strip(), theme, AccountIdentity.requireId()).query(AccountSessions::account).single();
        SecurityContextHolder.getContext().setAuthentication(identity(account));
    }
}
