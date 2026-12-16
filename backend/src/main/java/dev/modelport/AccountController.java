package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@RestController
@RequestMapping("/api")
final class AccountController {
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build();
    private final LoginCodes codes;
    private final GuestSessions guests;
    private final AccountSessions accounts;
    private final GoogleLogin google;
    private final Turnstile turnstile;

    AccountController(LoginCodes codes, GuestSessions guests, AccountSessions accounts, GoogleLogin google,
                      Turnstile turnstile) {
        this.codes = codes;
        this.guests = guests;
        this.accounts = accounts;
        this.google = google;
        this.turnstile = turnstile;
    }

    @PostMapping(path = "/auth/request", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.ACCEPTED)
    void requestCode(HttpServletRequest request) {
        var json = body(request, "email");
        String csrf = guests.requireMutation(request);
        String email = LoginCodes.normalize(json.get("email").asString());
        turnstile.requireEmailVerification(request);
        codes.request(email, csrf);
    }

    @PostMapping(path = "/auth/verify", consumes = MediaType.APPLICATION_JSON_VALUE)
    GuestSessions.Bootstrap verify(HttpServletRequest request, HttpServletResponse response) {
        var json = body(request, "email", "code");
        String email = LoginCodes.normalize(json.get("email").asString());
        codes.verify(email, json.get("code").asString(), guests.requireMutation(request));
        accounts.signIn(request, response, email);
        return guests.accountChanged(request, response);
    }

    @PostMapping(path = "/auth/google", consumes = MediaType.APPLICATION_JSON_VALUE)
    Map<String, String> google(HttpServletRequest request, HttpServletResponse response) {
        body(request);
        return Map.of("url", google.begin(request, response, guests.requireMutation(request)));
    }

    @GetMapping("/auth/google/callback")
    void callback(HttpServletRequest request, HttpServletResponse response) {
        String destination = "/?signin=failed";
        try {
            var result = google.finish(request, response);
            if (result == null) {
                destination = "/?signin=cancelled";
            } else {
                accounts.signInGoogle(request, response, result);
                guests.accountChanged(request, response);
                destination = "/";
            }
        } catch (RuntimeException rejected) {
            // Never echo or log authorization codes, claims, tokens or provider errors.
        }
        response.setStatus(303);
        response.setHeader("Cache-Control", "no-store");
        response.setHeader("Referrer-Policy", "no-referrer");
        response.setHeader("Location", destination);
    }

    @PostMapping(path = "/auth/logout", consumes = MediaType.APPLICATION_JSON_VALUE)
    GuestSessions.Bootstrap logout(HttpServletRequest request, HttpServletResponse response) {
        body(request);
        accounts.signOut(request, response);
        return guests.accountChanged(request, response);
    }

    @PostMapping(path = "/account", consumes = MediaType.APPLICATION_JSON_VALUE)
    GuestSessions.Bootstrap update(HttpServletRequest request, HttpServletResponse response) {
        var header = Collections.list(request.getHeaders("X-ModelPort-Account"));
        if (!header.equals(List.of(AccountIdentity.requireId().toString()))) throw AccountIdentity.signInRequired();
        var json = body(request, "displayName", "theme");
        accounts.update(json.get("displayName").asString(), json.get("theme").asString());
        return guests.bootstrap(request, response);
    }

    private static JsonNode body(HttpServletRequest request, String... fields) {
        try {
            var raw = request.getInputStream().readNBytes(4097);
            if (raw.length > 4096) throw new ApiError(413, "payload_too_large", "Account request too large.");
            var json = JSON.readTree(raw);
            if (json == null || !json.isObject() || json.size() != fields.length) {
                throw ApiError.invalid("Unexpected account fields.");
            }
            for (String field : fields) {
                if (!json.path(field).isString()) throw ApiError.invalid("Check the account fields.");
            }
            return json;
        } catch (IOException | JacksonException ex) {
            throw ApiError.invalid("Send one JSON object.");
        }
    }
}
