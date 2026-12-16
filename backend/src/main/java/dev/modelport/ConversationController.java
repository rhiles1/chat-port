package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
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
@RequestMapping("/api/conversations")
final class ConversationController {
    private static final int MAX_BYTES = 1024 * 1024;
    private static final Set<String> STATES = Set.of("complete", "length", "stopped", "interrupted", "failed");
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build();
    private final ConversationStore store;
    private final GuestSessions sessions;
    private final ChatOrigin origin;

    ConversationController(ConversationStore store, GuestSessions sessions, ChatOrigin origin) {
        this.store = store;
        this.sessions = sessions;
        this.origin = origin;
    }

    @ModelAttribute
    void noCache(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    private UUID owner(HttpServletRequest request) {
        if ("GET".equals(request.getMethod())) origin.check(request, false);
        else sessions.requireMutation(request);
        var owner = AccountIdentity.requireId();
        // A stale tab must not write an earlier user's in-memory chat into a new session.
        if (!Collections.list(request.getHeaders("X-ModelPort-Account")).equals(List.of(owner.toString())))
            throw new ApiError(401, "account_changed", "Sign in again before syncing.");
        return owner;
    }

    @GetMapping
    List<ConversationStore.Chat> list(HttpServletRequest request) {
        return store.list(owner(request));
    }

    @PostMapping(path = "/save", consumes = MediaType.APPLICATION_JSON_VALUE)
    ConversationStore.Chat save(HttpServletRequest request) {
        var user = owner(request);
        var bytes = readBody(request, MAX_BYTES);
        return store.save(user, parse(bytes), bytes.length);
    }

    @PostMapping(path = "/delete", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void delete(HttpServletRequest request) {
        var user = owner(request);
        var body = object(readBody(request, 1024));
        if (body.size() != 2 || version(body) < 1) throw invalid();
        store.delete(user, id(body), version(body));
    }

    @PostMapping(path = "/clear", consumes = MediaType.APPLICATION_JSON_VALUE)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void clear(HttpServletRequest request) {
        var user = owner(request);
        if (!object(readBody(request, 1024)).isEmpty()) throw invalid();
        store.clear(user);
    }

    static ConversationStore.Chat parse(byte[] bytes) {
        var body = object(bytes);
        var title = text(body, "title", 160, false);
        var items = body.path("turns");
        if (!items.isArray() || items.isEmpty() || items.size() > 500 || !body.path("archived").isBoolean())
            throw invalid();
        var turns = new ArrayList<ConversationStore.Turn>();
        for (var item : items) {
            String state = text(item, "state", 16, false);
            if (!STATES.contains(state)) throw invalid();
            var prompt = text(item, "user", 4000, false);
            var reply = text(item, "reply", 65536, !state.equals("complete") && !state.equals("length"));
            turns.add(new ConversationStore.Turn(prompt, reply, state));
        }
        return new ConversationStore.Chat(id(body), title, 0, body.path("archived").asBoolean(), version(body), turns);
    }

    private static byte[] readBody(HttpServletRequest request, int max) {
        try {
            var raw = request.getInputStream().readNBytes(max + 1);
            if (raw.length > max) throw new ApiError(413, "payload_too_large", "The conversation is too large.");
            return raw;
        } catch (IOException malformed) {
            throw invalid();
        }
    }

    private static JsonNode object(byte[] raw) {
        try {
            var value = JSON.readTree(raw);
            if (value == null || !value.isObject()) throw invalid();
            return value;
        } catch (JacksonException malformed) {
            throw invalid();
        }
    }

    private static UUID id(JsonNode body) {
        var id = text(body, "id", 36, false);
        if (id.length() != 36) throw invalid();
        try {
            UUID uuid = UUID.fromString(id);
            if (uuid.toString().equalsIgnoreCase(id)) return uuid;
        } catch (IllegalArgumentException malformed) { /* use one generic error */ }
        throw invalid();
    }

    private static long version(JsonNode body) {
        var version = body.path("version");
        if (!version.isIntegralNumber() || !version.canConvertToLong() || version.asLong() < 0) throw invalid();
        return version.asLong();
    }

    private static String text(JsonNode body, String key, int max, boolean allowEmpty) {
        var field = body.path(key);
        if (!field.isString()) throw invalid();
        String value = field.asString();
        if ((!allowEmpty && value.isBlank()) || value.indexOf(0) >= 0
                || value.codePointCount(0, value.length()) > max
                || value.codePoints().anyMatch(cp -> cp >= 0xD800 && cp <= 0xDFFF)) throw invalid();
        return value;
    }

    private static ApiError invalid() {
        return ApiError.invalid("Send a valid conversation and version.");
    }
}
