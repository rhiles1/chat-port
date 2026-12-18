package dev.modelport;

import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpRequest;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static dev.modelport.ChatProvider.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/** Capture the exact production request but route the HTTP exchange only to loopback. */
class RemoteChatProviderTest {
    private static final JsonMapper JSON = new JsonMapper();
    private static final String KEY = "synthetic-local-credential";
    private static final String HIDDEN = "private-reasoning-marker";
    private static final String DELTA = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"hello\"}\n\n";
    private final ProviderTransport local = new ProviderTransport();
    private final DemoChatProvider demo = new DemoChatProvider();
    private final LinkedBlockingQueue<Event> events = new LinkedBlockingQueue<>();
    private final AtomicInteger calls = new AtomicInteger();
    private final CountDownLatch disconnected = new CountDownLatch(1);
    private HttpServer server;
    private RemoteChatProvider provider;
    private volatile HttpRequest captured;
    private volatile String payload;
    private volatile String response = "";
    private volatile int status = 200;
    private volatile boolean hold;

    @BeforeEach
    void setup() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        var loopback = URI.create("http://127.0.0.1:" + server.getAddress().getPort() + "/events");
        server.createContext("/events", exchange -> {
            try (exchange) {
                calls.incrementAndGet();
                payload = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                if (status == 307) exchange.getResponseHeaders().add("Location", loopback.toString());
                exchange.sendResponseHeaders(status, 0);
                var out = exchange.getResponseBody();
                out.write(response.getBytes(StandardCharsets.UTF_8));
                out.flush();
                while (hold) {
                    Thread.sleep(20);
                    out.write(":ping\n\n".getBytes(StandardCharsets.UTF_8));
                    out.flush();
                }
            } catch (IOException closed) {
                disconnected.countDown();
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            }
        });
        server.start();
        var transport = mock(ProviderTransport.class);
        when(transport.send(any())).thenAnswer(invocation -> {
            captured = invocation.getArgument(0);
            var redirected = HttpRequest.newBuilder(captured, (name, value) -> true).uri(loopback).build();
            return local.send(redirected);
        });
        provider = new RemoteChatProvider(transport);
    }

    @AfterEach
    void cleanup() {
        hold = false;
        server.stop(0);
        local.stop();
        demo.stop();
    }

    private Cancellation start(String id, String effort) {
        var request = new MockHttpServletRequest();
        request.addHeader(ChatInput.KEY_HEADER, KEY);
        var body = JSON.createObjectNode().put("model", id);
        if (effort != null) body.put("reasoning", effort);
        var turns = List.of(new Turn("user", "question"), new Turn("assistant", "answer"), new Turn("user", "next"));
        body.set("messages", JSON.valueToTree(turns));
        request.setContent(JSON.writeValueAsBytes(body));
        ChatInput input = ChatInput.parse(request, demo);
        assertThat(input.toString()).doesNotContain(KEY, "question");
        return provider.stream(input, input.key(request), events::add);
    }

    private Event next() throws InterruptedException {
        return events.poll(5, TimeUnit.SECONDS);
    }

    private JsonNode requestBody(String url, String authHeader, String headerValue) {
        assertThat(captured.uri().toString()).isEqualTo(url);
        assertThat(captured.method()).isEqualTo("POST");
        assertThat(captured.headers().allValues(authHeader)).containsExactly(headerValue);
        assertThat(payload).doesNotContain(KEY, HIDDEN);
        assertThat(captured.toString()).doesNotContain(KEY);
        assertThat(calls.get()).isOne();
        return JSON.readTree(payload);
    }

    @Test
    void openaiStreamsOnlyTextAndDistinguishesTheOutputCap() throws Exception {
        response = """
                event: response.reasoning_text.delta
                data: {"type":"response.reasoning_text.delta","delta":"private-reasoning-marker"}

                : keepalive

                data: {"type":"response.output_text.delta",
                data: "delta":"été 💡"}

                data: {"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"}}}

                """.replace("\n", "\r\n");
        start("openai/gpt-5.4-mini", "medium");
        assertThat(next()).isEqualTo(new Delta("été 💡"));
        assertThat(next()).isEqualTo(new Complete(true));
        var body = requestBody("https://api.openai.com/v1/responses", "authorization", "Bearer " + KEY);
        assertThat(body.path("model").asString()).isEqualTo("gpt-5.4-mini");
        assertThat(body.get("store").asBoolean()).isFalse();
        assertThat(body.get("stream").asBoolean()).isTrue();
        assertThat(body.get("max_output_tokens").asInt()).isEqualTo(4096);
        assertThat(body.at("/reasoning/effort").asString()).isEqualTo("medium");
        assertThat(body.at("/input/1/role").asString()).isEqualTo("assistant");
        assertThat(body.at("/input/2/content").asString()).isEqualTo("next");
    }

    @Test
    void anthropicOmitsThinkingAndSignaturesAndRequiresMessageStop() throws Exception {
        response = """
                data: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"private-reasoning-marker"}}

                data: {"type":"content_block_delta","delta":{"type":"signature_delta","signature":"private-reasoning-marker"}}

                data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"visible"}}

                data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}

                data: {"type":"message_stop"}

                """;
        start("anthropic/claude-sonnet-4-6", "low");
        assertThat(next()).isEqualTo(new Delta("visible"));
        assertThat(next()).isEqualTo(new Complete(false));
        var body = requestBody("https://api.anthropic.com/v1/messages", "x-api-key", KEY);
        assertThat(captured.headers().firstValue("anthropic-version")).contains("2023-06-01");
        assertThat(body.get("model").asString()).isEqualTo("claude-sonnet-4-6");
        assertThat(body.at("/messages/1/content").asString()).isEqualTo("answer");
        assertThat(body.at("/output_config/effort").asString()).isEqualTo("low");
        assertThat(body.at("/thinking/type").asString()).isEqualTo("adaptive");
        assertThat(body.get("max_tokens").asInt()).isEqualTo(4096);
        assertThat(body.get("stream").asBoolean()).isTrue();
    }

    @Test
    void googleConvertsRolesFiltersThoughtsAndUsesHeaderAuth() throws Exception {
        response = """
                data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"private-reasoning-marker"},{"text":"display"}]},"finishReason":"STOP"}]}

                """;
        start("google/gemini-4-hydrogen", "low");
        assertThat(next()).isEqualTo(new Delta("display"));
        assertThat(next()).isEqualTo(new Complete(false));
        var body = requestBody("https://generativelanguage.googleapis.com/v1beta/models/"
                + "gemini-4-hydrogen:streamGenerateContent?alt=sse", "x-goog-api-key", KEY);
        assertThat(body.at("/contents/1/role").asString()).isEqualTo("model");
        assertThat(body.at("/contents/2/parts/0/text").asString()).isEqualTo("next");
        assertThat(body.at("/generationConfig/thinkingConfig/thinkingLevel").asString()).isEqualTo("low");
        assertThat(body.at("/generationConfig/maxOutputTokens").asInt()).isEqualTo(4096);
    }

    @Test
    void noRedirectsOrRetriesAndDefaultReasoningIsOmitted() throws Exception {
        status = 307;
        response = KEY;
        start("openai/gpt-5.4-mini", null);
        assertThat(next()).isEqualTo(Failure.PROVIDER_REJECTED);
        assertThat(calls.get()).isOne();
        assertThat(JSON.readTree(payload).has("reasoning")).isFalse();
    }

    @Test
    void cancelClosesTheUpstreamSocketAndNeverStartsAnotherGeneration() throws Exception {
        response = DELTA;
        hold = true;
        var cancel = start("openai/gpt-5.4-mini", null);
        assertThat(next()).isEqualTo(new Delta("hello"));
        cancel.cancel();
        cancel.cancel();
        assertThat(disconnected.await(5, TimeUnit.SECONDS)).isTrue();
        assertThat(calls.get()).isOne();
        assertThat(events).isEmpty();
    }

    @Test
    void cancellationBeforeHeadersInterruptsTheAttempt() throws Exception {
        var pending = mock(ProviderTransport.class);
        var started = new CountDownLatch(1);
        var stopped = new CountDownLatch(1);
        when(pending.send(any())).thenAnswer(invocation -> {
            started.countDown();
            try {
                Thread.sleep(5000);
                throw new IOException();
            } finally {
                stopped.countDown();
            }
        });
        provider = new RemoteChatProvider(pending);
        var handle = start("openai/gpt-5.4-mini", null);
        assertThat(started.await(2, TimeUnit.SECONDS)).isTrue();
        handle.cancel();
        assertThat(stopped.await(2, TimeUnit.SECONDS)).isTrue();
        assertThat(events).isEmpty();
        verify(pending).send(any());
    }

    @Test
    void oversizedOrBlockedResultsFailClosed() throws Exception {
        String oversized = DELTA.replace("hello", "x".repeat(65537));
        assertThat(new ProviderEvents("openai", KEY, events::add).read(bytes(oversized))).isEqualTo(Failure.STREAM_FAILED);
        String blocked = "data: {\"promptFeedback\":{\"blockReason\":\"SAFETY\"}}\n\n";
        assertThat(new ProviderEvents("google", KEY, events::add).read(bytes(blocked))).isEqualTo(Failure.PROVIDER_REJECTED);
        assertThat(events).isEmpty();
    }

    @Test
    void rejectsSplitKeyEchoesAndIncompleteRepliesWithoutSendingAnythingPrivate() throws Exception {
        response = """
                data: {"type":"response.output_text.delta","delta":"synthetic-lo"}

                data: {"type":"response.output_text.delta","delta":"cal-credential"}

                data: {"type":"response.completed"}

                """;
        start("openai/gpt-5.4-mini", null);
        assertThat(next()).isEqualTo(Failure.PROVIDER_REJECTED);
        assertThat(events).isEmpty();
        assertThat(new ProviderEvents("openai", KEY, events::add).read(bytes(DELTA))).isEqualTo(Failure.STREAM_FAILED);
        assertThat(events.remove()).isEqualTo(new Delta("hello"));
    }

    @Test
    void mapsOnlyKnownErrorFieldsAndNeverReturnsProviderMessages() throws IOException {
        String untrusted = "{\"error\":{\"message\":\"" + KEY + "\",\"details\":[{\"reason\":\"API_KEY_INVALID\"}]}}";
        assertThat(ProviderEvents.httpFailure(400, bytes(untrusted))).isEqualTo(Failure.INVALID_KEY);
        assertThat(ProviderEvents.httpFailure(403, bytes(""))).isEqualTo(Failure.INVALID_KEY);
        assertThat(ProviderEvents.httpFailure(404, bytes(""))).isEqualTo(Failure.MODEL_UNAVAILABLE);
        assertThat(ProviderEvents.httpFailure(429, bytes(""))).isEqualTo(Failure.PROVIDER_QUOTA);
        assertThat(ProviderEvents.httpFailure(503, bytes(""))).isEqualTo(Failure.PROVIDER_UNAVAILABLE);
        var reader = new ProviderEvents("anthropic", KEY, events::add);
        String data = "data: {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"" + KEY + "\"}}\n\n";
        assertThat(reader.read(bytes(data))).isEqualTo(Failure.PROVIDER_UNAVAILABLE);
        assertThat(events).isEmpty();
    }

    private static InputStream bytes(String value) {
        return new ByteArrayInputStream(value.getBytes(StandardCharsets.UTF_8));
    }
}
