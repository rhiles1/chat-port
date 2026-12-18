package dev.modelport;

import jakarta.annotation.PreDestroy;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

final class DemoChatProvider implements ChatProvider {
    private static final List<List<String>> SENTENCES = List.of(
            List.of(" Ut enim ad minim veniam,", " quis nostrud exercitation ullamco laboris."),
            List.of(" Duis aute irure dolor in reprehenderit", " in voluptate velit esse cillum dolore."),
            List.of(" Sed ut perspiciatis unde omnis", " iste natus error sit voluptatem."),
            List.of(" Integer posuere erat a ante", " venenatis dapibus posuere velit aliquet."),
            List.of(" Aenean eu leo quam.", " Pellentesque ornare sem lacinia quam."),
            List.of(" Maecenas faucibus mollis interdum,", " vitae suscipit tellus mauris a diam."),
            List.of(" Curabitur blandit tempus porttitor.", " Nulla vitae elit libero, a pharetra augue."),
            List.of(" Donec id elit non mi porta", " gravida at eget metus."),
            List.of(" Etiam porta sem malesuada magna", " mollis euismod et ultrices posuere."));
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
        // No turn text is retained.
        var playback = new Playback(receiver);
        playback.start();
        return playback;
    }

    private final class Playback implements Runnable, Cancellation {
        private final Consumer<Event> receiver;
        private final List<String> chunks = new ArrayList<>(List.of(
                "Lorem", " ipsum dolor sit amet,", " consectetur adipiscing elit,", " sed do eiusmod tempor."));
        private int index;
        private java.util.concurrent.ScheduledFuture<?> next;
        private boolean canceled;

        Playback(Consumer<Event> receiver) {
            this.receiver = receiver;
            var order = new ArrayList<>(SENTENCES);
            Collections.shuffle(order);
            order.subList(0, 5).forEach(chunks::addAll);
        }

        synchronized void start() {
            if (!canceled) {
                next = clock.schedule(this, index == 0 ? 250 : 130, TimeUnit.MILLISECONDS);
            }
        }

        @Override
        public void run() {
            try {
                receiver.accept(new Delta(chunks.get(index++)));
                if (index == chunks.size()) {
                    receiver.accept(new Complete(false));
                } else {
                    start();
                }
            } catch (RuntimeException ex) {
                receiver.accept(Failure.STREAM_FAILED);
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
