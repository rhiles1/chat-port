package dev.modelport;

import jakarta.annotation.PreDestroy;
import java.util.List;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

final class DemoChatProvider implements ChatProvider {
    private static final List<String> CHUNKS = List.of("Hello", ", ", "world!");
    private final ScheduledThreadPoolExecutor clock = new ScheduledThreadPoolExecutor(4);

    DemoChatProvider() {
        clock.setRemoveOnCancelPolicy(true);
        clock.setExecuteExistingDelayedTasksAfterShutdownPolicy(false);
    }

    @Override public String model() { return "demo"; }
    @Override public Limits limits() { return new Limits(31, 4000, 16000, 0, 0, 65536); }
    @Override public int capacity() { return 64; }
    @Override public boolean available() { return true; }

    @Override
    public Cancellation stream(List<Turn> turns, Consumer<Event> receiver) {
        // Keep only a cursor and receiver during playback. No turn text is retained.
        var playback = new Playback(receiver);
        playback.start();
        return playback;
    }

    private final class Playback implements Runnable, Cancellation {
        private final Consumer<Event> receiver;
        private int index;
        private java.util.concurrent.ScheduledFuture<?> next;
        private boolean canceled;

        Playback(Consumer<Event> receiver) {
            this.receiver = receiver;
        }

        synchronized void start() {
            if (!canceled) {
                next = clock.schedule(this, 400, TimeUnit.MILLISECONDS);
            }
        }

        @Override
        public void run() {
            try {
                receiver.accept(new Delta(CHUNKS.get(index++)));
                if (index == CHUNKS.size()) {
                    receiver.accept(new Complete(false));
                } else {
                    start();
                }
            } catch (RuntimeException ex) {
                receiver.accept(new Failure());
            }
        }

        @Override
        public synchronized void cancel() {
            canceled = true;
            next.cancel(false);
        }
    }

    @PreDestroy
    void stop() {
        clock.shutdownNow();
    }
}
