package dev.modelport;

import java.io.BufferedReader;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;
import tools.jackson.core.StreamReadFeature;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static dev.modelport.ChatProvider.*;

/** Only provider-specific, public text deltas are eligible for the client stream. */
final class ProviderEvents {
    private static final JsonMapper JSON = JsonMapper.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS).build();
    private final String provider;
    private final String key;
    private final Consumer<Event> receiver;
    private String held = "";
    private int outputChars;
    private String stopReason;

    ProviderEvents(String provider, String key, Consumer<Event> receiver) {
        this.provider = provider;
        this.key = key;
        this.receiver = receiver;
    }

    Event read(InputStream body) throws IOException {
        // Bound the raw SSE response too, including ignored metadata and unterminated lines.
        var bounded = new FilterInputStream(body) {
            private int remaining = 4 * 1024 * 1024;

            @Override public int read(byte[] bytes, int offset, int count) throws IOException {
                if (remaining <= 0) throw new IOException();
                int read = super.read(bytes, offset, Math.min(count, remaining));
                if (read > 0) remaining -= read;
                return read;
            }
        };
        var reader = new BufferedReader(new InputStreamReader(bounded, StandardCharsets.UTF_8.newDecoder()));
        var data = new StringBuilder();
        int eventCount = 0;
        String line;
        while ((line = reader.readLine()) != null) {
            if (Thread.currentThread().isInterrupted()) throw new IOException();
            if (line.startsWith("data:")) {
                if (!data.isEmpty()) data.append('\n');
                data.append(line, line.startsWith("data: ") ? 6 : 5, line.length());
                if (data.length() > 524288) return Failure.STREAM_FAILED;
            } else if (line.isEmpty() && !data.isEmpty()) {
                if (++eventCount > 16384) return Failure.STREAM_FAILED;
                var frame = JSON.readTree(data.toString());
                data.setLength(0);
                if (frame == null || !frame.isObject()) return Failure.STREAM_FAILED;
                if (frame.has("error")) return classify(frame.path("error"), Failure.PROVIDER_REJECTED);
                Event result = switch (provider) {
                    case "openai" -> openai(frame);
                    case "anthropic" -> anthropic(frame);
                    case "google" -> google(frame);
                    default -> Failure.STREAM_FAILED;
                };
                if (result != null) return result;
            }
        }
        return Failure.STREAM_FAILED; // EOF alone cannot certify completion.
    }

    private Event openai(JsonNode frame) {
        var response = frame.path("response");
        return switch (frame.path("type").asString("")) {
            case "response.output_text.delta" -> text(frame.path("delta"));
            case "response.completed" -> complete(false);
            case "response.incomplete" -> "max_output_tokens".equals(
                    response.path("incomplete_details").path("reason").asString(""))
                    ? complete(true) : Failure.PROVIDER_REJECTED;
            case "response.failed" -> classify(response.path("error"), Failure.PROVIDER_REJECTED);
            case "response.refusal.delta" -> Failure.PROVIDER_REJECTED;
            case "error" -> classify(frame, Failure.PROVIDER_REJECTED);
            default -> null;
        };
    }

    private Event anthropic(JsonNode frame) {
        var delta = frame.path("delta");
        return switch (frame.path("type").asString("")) {
            case "content_block_delta" -> "text_delta".equals(delta.path("type").asString(""))
                    ? text(delta.path("text")) : null;
            case "message_delta" -> {
                if (delta.path("stop_reason").isString()) stopReason = delta.get("stop_reason").asString();
                yield null;
            }
            case "message_stop" -> switch (stopReason) {
                case "end_turn", "stop_sequence" -> complete(false);
                case "max_tokens", "model_context_window_exceeded" -> complete(true);
                case null -> Failure.STREAM_FAILED;
                default -> Failure.PROVIDER_REJECTED;
            };
            case "error" -> Failure.PROVIDER_REJECTED;
            default -> null;
        };
    }

    private Event google(JsonNode frame) {
        if (frame.path("promptFeedback").has("blockReason")) return Failure.PROVIDER_REJECTED;
        var candidate = frame.path("candidates").path(0);
        String finish = candidate.path("finishReason").asString("");
        if (!(finish.isEmpty() || finish.equals("STOP") || finish.equals("MAX_TOKENS"))) {
            return Failure.PROVIDER_REJECTED;
        }
        var parts = candidate.path("content").path("parts");
        if (parts.isArray()) {
            for (var part : parts) {
                if (part.has("thought") && (!part.get("thought").isBoolean() || part.get("thought").asBoolean())) continue;
                if (part.has("text")) {
                    Event error = text(part.get("text"));
                    if (error != null) return error;
                }
            }
        }
        return finish.isEmpty() ? null : complete(finish.equals("MAX_TOKENS"));
    }

    private Event text(JsonNode node) {
        if (!node.isString()) return Failure.STREAM_FAILED;
        String value = node.asString();
        outputChars += value.length();
        if (outputChars > 65536 || value.indexOf('\0') >= 0) return Failure.STREAM_FAILED;
        // Guard against a provider echoing the header, even across two or more SSE events.
        String combined = held + value;
        if (combined.contains(key)) return Failure.PROVIDER_REJECTED;
        int prefix = Math.min(combined.length(), key.length() - 1);
        while (prefix > 0 && !combined.regionMatches(combined.length() - prefix, key, 0, prefix)) prefix--;
        int split = combined.length() - prefix;
        held = combined.substring(split);
        if (split > 0) receiver.accept(new Delta(combined.substring(0, split)));
        return null;
    }

    private Event complete(boolean truncated) {
        if (outputChars == 0) return Failure.STREAM_FAILED;
        if (!held.isEmpty()) receiver.accept(new Delta(held));
        return new Complete(truncated);
    }

    static Failure httpFailure(int status, InputStream body) {
        return switch (status) {
            case 401, 403 -> Failure.INVALID_KEY;
            case 402, 429 -> Failure.PROVIDER_QUOTA;
            case 404 -> Failure.MODEL_UNAVAILABLE;
            case 400 -> {
                try {
                    var error = JSON.readTree(body.readNBytes(16384)).path("error");
                    yield classify(error, Failure.PROVIDER_REJECTED);
                } catch (IOException | RuntimeException malformed) {
                    yield Failure.PROVIDER_REJECTED;
                }
            }
            default -> status >= 500 || status == 408 ? Failure.PROVIDER_UNAVAILABLE : Failure.PROVIDER_REJECTED;
        };
    }

    // Never use upstream messages, identifiers or diagnostic details in a downstream event.
    private static Failure classify(JsonNode error, Failure fallback) {
        for (String field : new String[]{"code", "type", "status"}) {
            Failure kind = switch (error.path(field).asString("")) {
                case "invalid_api_key", "authentication_error", "UNAUTHENTICATED", "PERMISSION_DENIED" -> Failure.INVALID_KEY;
                case "insufficient_quota", "rate_limit_exceeded", "rate_limit_error", "RESOURCE_EXHAUSTED" -> Failure.PROVIDER_QUOTA;
                case "model_not_found", "not_found_error", "NOT_FOUND" -> Failure.MODEL_UNAVAILABLE;
                case "server_error", "overloaded_error", "api_error", "UNAVAILABLE" -> Failure.PROVIDER_UNAVAILABLE;
                default -> null;
            };
            if (kind != null) return kind;
        }
        for (var info : error.path("details")) {
            if ("API_KEY_INVALID".equals(info.path("reason").asString(""))) return Failure.INVALID_KEY;
        }
        return fallback;
    }
}
