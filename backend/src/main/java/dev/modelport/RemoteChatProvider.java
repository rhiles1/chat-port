package dev.modelport;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpRequest;
import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

@Component
final class RemoteChatProvider {
    private static final JsonMapper JSON = new JsonMapper();
    private static final int OUTPUT_TOKENS = 4096;
    private final ProviderTransport transport;

    RemoteChatProvider(ProviderTransport transport) {
        this.transport = transport;
    }

    ChatProvider.Cancellation stream(ChatInput input, String key, Consumer<ChatProvider.Event> receiver) {
        var canceled = new AtomicBoolean();
        var active = new AtomicReference<InputStream>();
        var worker = Thread.startVirtualThread(() -> {
            try {
                if (canceled.get()) return;
                var response = transport.send(request(input, key));
                try (var body = response.body()) {
                    active.set(body);
                    if (canceled.get()) return;
                    ChatProvider.Event terminal = response.statusCode() == 200
                            ? new ProviderEvents(input.remote().provider(), key, receiver).read(body)
                            : ProviderEvents.httpFailure(response.statusCode(), body);
                    if (!canceled.get()) receiver.accept(terminal);
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                if (!canceled.get()) receiver.accept(ChatProvider.Failure.STREAM_FAILED);
            } catch (IOException | RuntimeException rejected) {
                if (!canceled.get()) receiver.accept(active.get() == null
                        ? ChatProvider.Failure.PROVIDER_UNAVAILABLE : ChatProvider.Failure.STREAM_FAILED);
            } finally {
                active.set(null);
            }
        });
        return () -> {
            if (canceled.getAndSet(true)) return;
            var body = active.getAndSet(null);
            if (body != null) {
                try { body.close(); } catch (IOException ignored) { }
            }
            // A failed SSE write calls back on this very worker. The upstream
            // body still needs closing even when there is no thread to interrupt.
            if (worker != Thread.currentThread()) worker.interrupt();
        };
    }

    private static HttpRequest request(ChatInput input, String key) {
        String model = input.remote().upstreamId();
        String effort = input.reasoning();
        var builder = HttpRequest.newBuilder().timeout(Duration.ofSeconds(120))
                .header("Content-Type", "application/json").header("Accept", "text/event-stream");
        var payload = new HashMap<String, Object>();
        switch (input.remote().provider()) {
            case "openai" -> {
                builder.uri(URI.create("https://api.openai.com/v1/responses"))
                        .header("Authorization", "Bearer " + key);
                payload.put("model", model);
                payload.put("input", input.turns());
                payload.put("stream", true);
                payload.put("store", false);
                payload.put("max_output_tokens", OUTPUT_TOKENS);
                if (effort != null) payload.put("reasoning", Map.of("effort", effort));
            }
            case "anthropic" -> {
                builder.uri(URI.create("https://api.anthropic.com/v1/messages"))
                        .header("anthropic-version", "2023-06-01").header("x-api-key", key);
                payload.put("model", model);
                payload.put("messages", input.turns());
                payload.put("stream", true);
                payload.put("max_tokens", OUTPUT_TOKENS);
                if (effort != null) {
                    payload.put("output_config", Map.of("effort", effort));
                    if (model.startsWith("claude-opus-4-") || model.equals("claude-sonnet-4-6")) {
                        payload.put("thinking", Map.of("type", "adaptive"));
                    }
                }
            }
            case "google" -> {
                builder.uri(URI.create("https://generativelanguage.googleapis.com/v1beta/models/"
                        + model + ":streamGenerateContent?alt=sse")).header("x-goog-api-key", key);
                payload.put("contents", input.turns().stream().map(turn -> Map.of(
                        "role", turn.role().equals("assistant") ? "model" : "user",
                        "parts", java.util.List.of(Map.of("text", turn.content())))).toList());
                var config = new HashMap<String, Object>();
                config.put("maxOutputTokens", OUTPUT_TOKENS);
                // Gemini 4 requires a level. Use its documented default when omitted.
                if (effort == null && model.startsWith("gemini-4-")) {
                    effort = model.equals("gemini-4-carbon") ? "medium" : "high";
                }
                if (effort != null) config.put("thinkingConfig", Map.of("thinkingLevel", effort));
                payload.put("generationConfig", config);
            }
            default -> throw ApiError.invalid("Select an available provider.");
        }
        // A second subscription cannot replay the conversation or trigger another generation.
        byte[] body = JSON.writeValueAsBytes(payload);
        var source = new AtomicReference<InputStream>(new ByteArrayInputStream(body));
        var oneShot = HttpRequest.BodyPublishers.ofInputStream(() -> source.getAndSet(null));
        return builder.POST(HttpRequest.BodyPublishers.fromPublisher(oneShot, body.length)).build();
    }
}
