package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import tools.jackson.core.JacksonException;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

record ChatInput(RemoteModel remote, String reasoning, List<ChatProvider.Turn> turns) {
    static final String KEY_HEADER = "X-ModelPort-Key";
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

    @Override public String toString() { return "[chat input]"; }

    // Read once after session and input validation. The credential is never a field of this record.
    String key(HttpServletRequest request) {
        var keys = Collections.list(request.getHeaders(KEY_HEADER));
        if (remote == null) {
            if (!keys.isEmpty()) throw ApiError.invalid("This model does not accept an API key.");
            return null;
        }
        if (keys.isEmpty() || (keys.size() == 1 && keys.getFirst().isBlank())) {
            throw new ApiError(400, "missing_key", "Add an API key for the selected provider.");
        }
        if (keys.size() != 1 || !keys.getFirst().matches("[A-Za-z0-9_.=-]{8,512}")) {
            throw ApiError.invalid("Check the API key format.");
        }
        String key = keys.getFirst();
        String expected = key.startsWith("sk-ant-") ? "anthropic" : key.startsWith("sk-") ? "openai"
                : key.startsWith("AIza") || key.startsWith("AQ.") ? "google" : remote.provider();
        if (!expected.equals(remote.provider())) throw ApiError.invalid("Check the API key provider.");
        if (turns.stream().anyMatch(turn -> turn.content().contains(key))) {
            throw ApiError.invalid("Remove credentials from the conversation.");
        }
        return key;
    }

    static ChatInput parse(HttpServletRequest request, ChatProvider provider) {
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
        if (body == null || !body.isObject() || !body.path("model").isString() || !body.has("messages")
                || body.size() != (body.has("reasoning") ? 3 : 2)) {
            throw ApiError.invalid("Provide model, messages and an optional reasoning level.");
        }
        String id = body.get("model").asString();
        RemoteModel remote = provider.model().equals(id) ? null : RemoteModel.catalog(provider).stream()
                .filter(model -> model.id().equals(id)).findFirst()
                .orElseThrow(() -> ApiError.invalid("Select an available model."));
        String reasoning = null;
        if (body.has("reasoning")) {
            var level = body.get("reasoning");
            if (remote == null || !level.isString() || !remote.reasoning().contains(level.asString())) {
                throw ApiError.invalid("Select a supported reasoning level.");
            }
            reasoning = level.asString();
        }
        var limits = provider.limits();
        JsonNode messages = body.get("messages");
        if (!messages.isArray() || messages.size() > limits.maxMessages() || messages.size() % 2 == 0) {
            throw ApiError.invalid("Provide up to 31 alternating messages ending with a user message.");
        }
        List<ChatProvider.Turn> turns = new ArrayList<>();
        int total = 0;
        int inputBytes = 0;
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
            total += text.length();
            if (text.length() > limits.maxMessageChars() || total > limits.maxContextChars() || isBlank(text)) {
                throw ApiError.invalid("Use nonblank messages up to 4000 characters and 16000 total.");
            }
            inputBytes += text.getBytes(StandardCharsets.UTF_8).length;
            if (inputBytes > limits.maxInputBytes()) {
                throw new ApiError(413, "payload_too_large", "The conversation exceeds the model's input limit.");
            }
            turns.add(new ChatProvider.Turn(role, text));
        }
        return new ChatInput(remote, reasoning, List.copyOf(turns));
    }

    private static boolean isBlank(String text) {
        // Browser trim also treats nonbreaking spaces and the byte order mark as whitespace.
        return text.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c) || c == 0xfeff);
    }
}
