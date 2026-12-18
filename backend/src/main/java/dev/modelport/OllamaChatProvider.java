package dev.modelport;

import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.MappingIterator;
import tools.jackson.databind.json.JsonMapper;

final class OllamaChatProvider implements ChatProvider {
    static final String MODEL = "gemma3:12b";
    // Reserve space for the chat template and output even for byte-fallback input.
    private static final Limits LIMITS = new Limits(31, 4000, 16000, 8192, 512, 7000);
    private static final JsonMapper JSON = new JsonMapper();
    private final HttpClient http = HttpClient.newBuilder()
            .proxy(HttpClient.Builder.NO_PROXY)
            .followRedirects(HttpClient.Redirect.NEVER)
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(2))
            .build();
    private final URI runtime;

    OllamaChatProvider() {
        this(URI.create("http://ollama:11434"));
    }

    // Package-private for loopback transport tests. No URL is accepted from the browser.
    OllamaChatProvider(URI runtime) {
        this.runtime = runtime;
    }

    @Override public String model() { return MODEL; }
    @Override public Limits limits() { return LIMITS; }
    @Override public int capacity() { return 4; }

    @Override
    public boolean available() {
        var request = HttpRequest.newBuilder(runtime.resolve("/api/tags"))
                .timeout(Duration.ofSeconds(3)).GET().build();
        try {
            var response = http.send(request, HttpResponse.BodyHandlers.ofByteArray());
            if (response.statusCode() != 200) return false;
            var models = JSON.readTree(response.body()).path("models");
            if (!models.isArray()) return false;
            for (JsonNode model : models) {
                if (MODEL.equals(model.path("name").asString(""))) return true;
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (IOException | RuntimeException ignored) {
            // The app stays usable offline. The next bootstrap checks again.
        }
        return false;
    }

    @Override
    public Cancellation stream(List<Turn> turns, Consumer<Event> receiver) {
        var payload = Map.of("model", MODEL, "messages", turns, "stream", true,
                "options", Map.of("num_ctx", LIMITS.contextTokens(), "num_predict", LIMITS.maxOutputTokens()));
        var request = HttpRequest.newBuilder(runtime.resolve("/api/chat"))
                .timeout(Duration.ofSeconds(120))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(payload)))
                .build();

        // Interrupt a cold start before headers. After headers, close the body
        // directly so cancellation does not depend on the next blocking read.
        var canceled = new AtomicBoolean();
        var active = new AtomicReference<InputStream>();
        Thread worker = Thread.startVirtualThread(() -> {
            try {
                generate(request, receiver, canceled, active);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                if (!canceled.get()) receiver.accept(Failure.STREAM_FAILED);
            } catch (IOException | RuntimeException failed) {
                if (!canceled.get()) receiver.accept(Failure.STREAM_FAILED);
            } finally {
                active.set(null);
            }
        });
        return () -> {
            if (canceled.getAndSet(true)) return;
            var body = active.getAndSet(null);
            if (body != null) {
                try {
                    body.close();
                } catch (IOException ignored) {
                    // The worker still releases resources in try-with-resources.
                }
            }
            if (Thread.currentThread() != worker) worker.interrupt();
        };
    }

    private void generate(HttpRequest request, Consumer<Event> receiver, AtomicBoolean canceled,
                          AtomicReference<InputStream> active)
            throws IOException, InterruptedException {
        var response = http.send(request, HttpResponse.BodyHandlers.ofInputStream());
        try (var body = response.body()) {
            active.set(body);
            if (canceled.get()) return;
            if (response.statusCode() != 200) throw new IOException();
            // Parse each JSON value as it arrives, independent of TCP and UTF-8 boundaries.
            try (MappingIterator<JsonNode> frames = JSON.readerFor(JsonNode.class).readValues(body)) {
                boolean hasText = false;
                while (!canceled.get() && frames.hasNextValue()) {
                    var frame = frames.nextValue();
                    // Either read can unblock after cancellation with one last buffered frame.
                    if (canceled.get()) return;
                    if (frame.has("error") || !MODEL.equals(frame.path("model").asString(""))
                            || !frame.path("done").isBoolean()) {
                        throw new IOException();
                    }
                    var text = frame.path("message").path("content");
                    if (!text.isString()) throw new IOException();
                    if (!text.asString().isEmpty()) {
                        hasText = true;
                        receiver.accept(new Delta(text.asString()));
                    }
                    if (frame.get("done").asBoolean()) {
                        String reason = frame.path("done_reason").asString("stop");
                        if (!hasText || !("stop".equals(reason) || "length".equals(reason))) {
                            throw new IOException();
                        }
                        if (!canceled.get()) receiver.accept(new Complete("length".equals(reason)));
                        return;
                    }
                }
                if (!canceled.get()) throw new IOException(); // EOF without a done frame
            }
        }
    }

    @PreDestroy
    void stop() {
        http.shutdownNow();
    }
}
