package dev.modelport;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

// Exercise transport behavior against a loopback fixture. Real inference is tested separately.
class OllamaChatProviderTest {
    private static final List<ChatProvider.Turn> TURNS = List.of(
            new ChatProvider.Turn("user", "First"),
            new ChatProvider.Turn("assistant", "Second"),
            new ChatProvider.Turn("user", "Third"));
    private static final String DELTA = """
            {"model":"gemma3:12b","message":{"role":"assistant","content":"🍊"},"done":false}
            """;
    private final JsonMapper json = new JsonMapper();
    private final LinkedBlockingQueue<ChatProvider.Event> events = new LinkedBlockingQueue<>();
    private HttpServer runtime;
    private OllamaChatProvider provider;

    @BeforeEach
    void setup() throws IOException {
        runtime = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        runtime.start();
        provider = new OllamaChatProvider(URI.create("http://127.0.0.1:" + runtime.getAddress().getPort()));
    }

    @AfterEach
    void cleanup() {
        provider.stop();
        runtime.stop(0);
    }

    @Test
    void checksExactTagAndNeverFallsBack() {
        var replies = List.of("{\"models\":[{\"name\":\"gemma3:12b-cloud\"}]}",
                "{\"models\":[{\"name\":\"gemma3:12b\"}]}").iterator();
        runtime.createContext("/api/tags", exchange -> respond(exchange, 200, replies.next()));
        assertThat(provider.available()).isFalse();
        assertThat(provider.available()).isTrue();
        runtime.stop(0);
        assertThat(provider.available()).isFalse();
        assertThatThrownBy(() -> new ModelPort().chatProvider("bad", new ChatOrigin("")))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void sendsOrderedContextAndMapsUnicodeAndOutputCap() throws Exception {
        var requests = new LinkedBlockingQueue<JsonNode>();
        runtime.createContext("/api/chat", exchange -> {
            requests.add(json.readTree(exchange.getRequestBody()));
            respond(exchange, 200, DELTA + """
                    {"model":"gemma3:12b","message":{"content":"!"},"done":true,"done_reason":"length"}
                    """);
        });
        provider.stream(TURNS, events::add);
        var request = requests.poll(4, TimeUnit.SECONDS);
        assertThat(request.get("model").asString()).isEqualTo("gemma3:12b");
        assertThat(request.get("messages")).isEqualTo(json.valueToTree(TURNS));
        assertThat(request.get("stream").asBoolean()).isTrue();
        assertThat(request.get("options")).isEqualTo(json.valueToTree(Map.of("num_ctx", 8192, "num_predict", 512)));
        assertThat(next()).isEqualTo(new ChatProvider.Delta("🍊"));
        assertThat(next()).isEqualTo(new ChatProvider.Delta("!"));
        assertThat(next()).isEqualTo(new ChatProvider.Complete(true));
        assertThat(requests).isEmpty();
    }

    @Test
    void errorsAndPrematureEofFailWithoutReplayingOrLeaking() throws Exception {
        var replies = List.of("{\"error\":\"private\"}", DELTA, DELTA + "{\"error\":\"private\"}", "{");
        var pending = new LinkedBlockingQueue<>(replies);
        runtime.createContext("/api/chat", exchange -> {
            String body = pending.remove();
            respond(exchange, body.equals(replies.getFirst()) ? 503 : 200, body);
        });
        for (String reply : replies) {
            provider.stream(TURNS, events::add);
            if (reply.startsWith(DELTA)) assertThat(next()).isEqualTo(new ChatProvider.Delta("🍊"));
            assertThat(next()).isEqualTo(ChatProvider.Failure.STREAM_FAILED);
        }
        assertThat(events).isEmpty();
        assertThat(pending).isEmpty();
    }

    @RepeatedTest(10)
    void cancellationClosesTheRuntimeConnectionWhileReading() throws Exception {
        var closed = new CountDownLatch(1);
        var canceled = new CountDownLatch(1);
        runtime.createContext("/api/chat", exchange -> {
            try (exchange) {
                exchange.sendResponseHeaders(200, 0);
                var body = exchange.getResponseBody();
                body.write(DELTA.getBytes(StandardCharsets.UTF_8));
                body.flush();
                if (!canceled.await(5, TimeUnit.SECONDS)) return;
                for (int i = 0; i < 100; i++) {
                    body.write(DELTA.getBytes(StandardCharsets.UTF_8));
                    body.flush();
                    Thread.sleep(20);
                }
            } catch (IOException disconnected) {
                closed.countDown();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        });
        var handle = provider.stream(TURNS, events::add);
        assertThat(next()).isEqualTo(new ChatProvider.Delta("🍊"));
        handle.cancel();
        canceled.countDown();
        assertThat(closed.await(4, TimeUnit.SECONDS)).isTrue();
        assertThat(events).isEmpty();
    }

    @Test
    void enforcesTheSelectedModelAndUtf8ByteBudget() {
        assertThat(provider.limits()).isEqualTo(new ChatProvider.Limits(31, 4000, 16000, 8192, 512, 7000));
        String limit = "é".repeat(3500);
        assertThat(parse("gemma3:12b", limit)).hasSize(1);
        assertThatThrownBy(() -> parse("gemma3:12b", limit + "a"))
                .isInstanceOfSatisfying(ApiError.class, error -> assertThat(error.status).isEqualTo(413));
        assertThatThrownBy(() -> parse("demo", "hello"))
                .isInstanceOfSatisfying(ApiError.class, error -> assertThat(error.status).isEqualTo(400));
    }

    private List<ChatProvider.Turn> parse(String model, String text) {
        var request = new MockHttpServletRequest();
        request.setContent(json.writeValueAsBytes(Map.of("model", model,
                "messages", List.of(new ChatProvider.Turn("user", text)))));
        return ChatInput.parse(request, provider).turns();
    }

    private ChatProvider.Event next() throws InterruptedException {
        return events.poll(5, TimeUnit.SECONDS);
    }

    private void respond(HttpExchange exchange, int status, String body) throws IOException {
        try (exchange) {
            exchange.sendResponseHeaders(status, 0);
            exchange.getResponseBody().write(body.getBytes(StandardCharsets.UTF_8));
        }
    }
}
