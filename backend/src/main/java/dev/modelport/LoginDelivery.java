package dev.modelport;

import java.io.IOException;
import java.net.StandardProtocolFamily;
import java.net.URI;
import java.net.UnixDomainSocketAddress;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.nio.channels.SocketChannel;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/** The hosted API never gets IAM credentials. A local socket accepts one fixed mail template. */
@Component
final class LoginDelivery {
    private static final JsonMapper JSON = new JsonMapper();
    private final String recipient;
    private final boolean localMail;

    LoginDelivery(ChatOrigin origin, @Value("${modelport.mail.recipient:}") String recipient,
                  @Value("${modelport.mailpit.url:}") String mailpit) {
        if (!mailpit.isEmpty() && (origin.hosted() || !"http://mailpit:8025".equals(mailpit))) {
            throw new IllegalArgumentException("Mailpit is restricted to the local development overlay.");
        }
        this.localMail = !mailpit.isEmpty();
        this.recipient = origin.hosted() ? recipient.trim() : "";
    }

    boolean localMail() { return localMail; }
    boolean enabled() { return localMail || !recipient.isEmpty(); }
    boolean allowed(String email) { return localMail || (!recipient.isEmpty() && recipient.equals(email)); }

    void send(String email, String code) {
        if (!allowed(email) || !code.matches("[0-9]{6}")) throw ApiError.unavailable();
        try {
            if (localMail) sendLocal(email, code);
            else sendHosted(email, code);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw ApiError.unavailable();
        } catch (IOException | RuntimeException failed) {
            throw ApiError.unavailable();
        }
    }

    private static void sendHosted(String email, String code) throws IOException {
        try (var socket = SocketChannel.open(StandardProtocolFamily.UNIX)) {
            CompletableFuture.delayedExecutor(18, TimeUnit.SECONDS).execute(() -> {
                try { socket.close(); } catch (IOException ignored) { }
            });
            socket.connect(UnixDomainSocketAddress.of("/run/modelport-mail/otp"));
            var body = ByteBuffer.wrap(JSON.writeValueAsBytes(Map.of("email", email, "code", code)));
            while (body.hasRemaining()) socket.write(body);
            socket.shutdownOutput();
            var result = ByteBuffer.allocate(1);
            if (socket.read(result) != 1 || result.get(0) != '1') throw new IOException();
        }
    }

    private static void sendLocal(String email, String code) throws IOException, InterruptedException {
        var body = Map.of("From", Map.of("Name", "ModelPort", "Email", "demo@modelport.test"),
                "To", List.of(Map.of("Email", email)), "Subject", "Your ModelPort sign-in code",
                "Text", "Your ModelPort code is " + code + ". It expires in 10 minutes.");
        var request = HttpRequest.newBuilder(URI.create("http://mailpit:8025/api/v1/send"))
                .header("Content-Type", "application/json").timeout(Duration.ofSeconds(5))
                .POST(HttpRequest.BodyPublishers.ofByteArray(JSON.writeValueAsBytes(body))).build();
        try (var client = HttpClient.newBuilder().proxy(HttpClient.Builder.NO_PROXY)
                .connectTimeout(Duration.ofSeconds(2)).build()) {
            if (client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode() != 200) {
                throw new IOException();
            }
        }
    }
}
