package dev.modelport;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
final class ChatStreams {
    private final ChatProvider provider;
    private final RequestStore store;
    private final Semaphore capacity;
    private final Map<UUID, Reply> active = new ConcurrentHashMap<>();

    ChatStreams(ChatProvider provider, RequestStore store) {
        this.provider = provider;
        this.store = store;
        capacity = new Semaphore(provider.capacity());
    }

    SseEmitter open(UUID id, UUID owner, List<ChatProvider.Turn> turns) {
        if (!provider.available() || !capacity.tryAcquire()) throw ApiError.unavailable();
        var reply = new Reply(id, owner);
        synchronized (reply) {
            try {
                if (active.putIfAbsent(id, reply) != null) {
                    throw new ApiError(409, "duplicate_request", "This request ID has already been used.");
                }
                store.begin(id, owner, provider.model());
            } catch (RuntimeException ex) {
                reply.ended = true; // a concurrent cancel may already be waiting on this reply
                reply.release();
                throw ex;
            }
            return reply.start(turns);
        }
    }

    void cancel(UUID id, UUID owner) {
        Reply reply = active.get(id);
        if (reply != null && reply.owner.equals(owner)) {
            reply.finish("canceled", true);
        } else if (!store.ownedBy(id, owner)) {
            throw ApiError.notFound();
        }
    }

    // Each reply serializes its own writes, cancellation and terminal callbacks.
    private final class Reply {
        private final UUID id;
        private final UUID owner;
        private final SseEmitter output = new SseEmitter(120_000L);
        private ChatProvider.Cancellation work;
        private boolean ended;

        Reply(UUID id, UUID owner) {
            this.id = id;
            this.owner = owner;
        }

        SseEmitter start(List<ChatProvider.Turn> turns) {
            output.onTimeout(() -> finish("failed", true));
            output.onError(error -> finish("canceled", false));
            output.onCompletion(() -> finish("canceled", false));
            try {
                output.send(SseEmitter.event().name("start").data(Map.of("requestId", id, "model", provider.model())));
                work = provider.stream(turns, this::receive);
            } catch (IOException | RuntimeException ex) {
                finish("failed", true);
            }
            return output;
        }

        synchronized void receive(ChatProvider.Event event) {
            if (ended) return;
            switch (event) {
                case ChatProvider.Delta delta -> send("delta", delta);
                case ChatProvider.Complete done -> finish("completed", true, done.truncated() ? "length" : "stop");
                case ChatProvider.Failure ignored -> finish("failed", true);
            }
        }

        private void send(String type, Object data) {
            try {
                output.send(SseEmitter.event().name(type).data(data));
            } catch (IOException | IllegalStateException disconnected) {
                finish("canceled", false);
            }
        }

        void finish(String state, boolean notifyClient) {
            finish(state, notifyClient, "canceled");
        }

        synchronized void finish(String state, boolean notifyClient, String reason) {
            if (ended) return;
            ended = true;
            if (work != null) work.cancel();
            try {
                try {
                    store.finish(id, state);
                } catch (RuntimeException unavailable) {
                    state = "failed"; // periodic reconciliation will mark the abandoned row stale
                }
                if (notifyClient) {
                    if (state.equals("failed")) {
                        send("error", Map.of("code", "stream_failed", "detail", "The reply was interrupted."));
                    } else {
                        send("done", Map.of("reason", reason));
                    }
                    output.complete();
                }
            } finally {
                release();
            }
        }

        void release() {
            active.remove(id, this);
            capacity.release();
        }
    }
}
