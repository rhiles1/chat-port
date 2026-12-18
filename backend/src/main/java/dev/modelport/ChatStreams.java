package dev.modelport;

import java.io.IOException;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import org.springframework.stereotype.Service;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@Service
final class ChatStreams {
    private final ChatProvider provider;
    private final RemoteChatProvider remote;
    private final RequestStore store;
    private final Semaphore capacity;
    private final Semaphore remoteCapacity = new Semaphore(8);
    private final Map<UUID, Reply> active = new ConcurrentHashMap<>();

    ChatStreams(ChatProvider provider, RemoteChatProvider remote, RequestStore store) {
        this.provider = provider;
        this.remote = remote;
        this.store = store;
        capacity = new Semaphore(provider.capacity());
    }

    SseEmitter open(UUID id, UUID owner, ChatInput input, String key) {
        var model = input.remote();
        var slots = model == null ? capacity : remoteCapacity;
        if ((model == null && !provider.available()) || !slots.tryAcquire()) throw ApiError.unavailable();
        var reply = new Reply(id, owner, slots);
        synchronized (reply) {
            try {
                if (active.putIfAbsent(id, reply) != null) {
                    throw new ApiError(409, "duplicate_request", "This request ID has already been used.");
                }
                store.begin(id, owner, model == null ? provider.model() : model.provider());
            } catch (RuntimeException ex) {
                reply.ended = true; // a concurrent cancel may already be waiting on this reply
                reply.release();
                throw ex;
            }
            return reply.start(input, key);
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
        private final Semaphore slots;
        private final SseEmitter output = new SseEmitter(120_000L);
        private ChatProvider.Cancellation work;
        private boolean ended;

        Reply(UUID id, UUID owner, Semaphore slots) {
            this.id = id;
            this.owner = owner;
            this.slots = slots;
        }

        SseEmitter start(ChatInput input, String key) {
            output.onTimeout(() -> finish("failed", true));
            output.onError(error -> finish("canceled", false));
            output.onCompletion(() -> finish("canceled", false));
            try {
                String model = input.remote() == null ? provider.model() : input.remote().id();
                output.send(SseEmitter.event().name("start").data(Map.of("requestId", id, "model", model)));
                work = input.remote() == null ? provider.stream(input.turns(), this::receive)
                        : remote.stream(input, key, this::receive);
            } catch (IOException | RuntimeException ex) {
                finish("failed", true);
            }
            return output;
        }

        synchronized void receive(ChatProvider.Event event) {
            if (ended) return;
            switch (event) {
                case ChatProvider.Delta delta -> send("delta", delta);
                case ChatProvider.Complete done -> finish("completed", true, done.truncated() ? "length" : "stop", null);
                case ChatProvider.Failure failure -> finish("failed", true, null, failure);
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
            finish(state, notifyClient, "canceled", ChatProvider.Failure.STREAM_FAILED);
        }

        synchronized void finish(String state, boolean notifyClient, String reason, ChatProvider.Failure failure) {
            if (ended) return;
            ended = true;
            if (work != null) work.cancel();
            try {
                try {
                    store.finish(id, state);
                } catch (RuntimeException unavailable) {
                    state = "failed"; // periodic reconciliation will mark the abandoned row stale
                    failure = ChatProvider.Failure.STREAM_FAILED;
                }
                if (notifyClient) {
                    if (state.equals("failed")) {
                        send("error", Map.of("code", failure.code(), "detail", failure.detail));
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
            slots.release();
        }
    }
}
