package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

final class ChatInput {
    private static final int MAX_BYTES = 65536;
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .build();

    static UUID requestId(String raw) {
        if (raw != null && raw.length() == 36) {
            try {
                UUID id = UUID.fromString(raw);
                if (id.toString().equalsIgnoreCase(raw)) return id;
            } catch (IllegalArgumentException ignored) {
                // Use one safe validation response for all invalid IDs.
            }
        }
        throw ApiError.invalid("Use a unique UUID as the request ID.");
    }

    static List<ChatProvider.Turn> parse(HttpServletRequest request) {
        JsonNode body;
        try {
            byte[] bytes = request.getInputStream().readNBytes(MAX_BYTES + 1);
            if (bytes.length > MAX_BYTES) {
                throw new ApiError(413, "payload_too_large", "The request exceeds 64 KiB.");
            }
            body = JSON.readTree(bytes);
        } catch (IOException | JacksonException ex) {
            throw ApiError.invalid("Send a single valid JSON object.");
        }
        if (body == null || !body.isObject() || body.size() != 2 || !body.has("model") || !body.has("messages")) {
            throw ApiError.invalid("Provide only model and messages.");
        }
        if (!body.get("model").isString() || !"demo".equals(body.get("model").asString())) {
            throw ApiError.invalid("The available model is demo.");
        }
        JsonNode messages = body.get("messages");
        if (!messages.isArray() || messages.size() > 31 || messages.size() % 2 == 0) {
            throw ApiError.invalid("Provide up to 31 alternating messages ending with a user message.");
        }
        List<ChatProvider.Turn> turns = new ArrayList<>();
        int total = 0;
        for (JsonNode turn : messages) {
            if (!turn.isObject() || turn.size() != 2 || !turn.path("role").isString()
                    || !turn.path("content").isString()) {
                throw ApiError.invalid("Each message needs only a text role and text content.");
            }
            String role = turn.get("role").asString();
            if (!(turns.size() % 2 == 0 ? "user" : "assistant").equals(role)) {
                throw ApiError.invalid("Alternate user and assistant roles, starting with user.");
            }
            String text = turn.get("content").asString();
            if (text.length() > 4000 || (total += text.length()) > 16000 || isBlank(text)) {
                throw ApiError.invalid("Use nonblank messages up to 4000 characters and 16000 total.");
            }
            turns.add(new ChatProvider.Turn(role, text));
        }
        return List.copyOf(turns);
    }

    private static boolean isBlank(String text) {
        // Browser trim also treats nonbreaking spaces and the byte order mark as whitespace.
        return text.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c) || c == 0xfeff);
    }
}
