package dev.modelport;

import java.util.List;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class DemoChatProviderTest {
    private final DemoChatProvider provider = new DemoChatProvider();
    private final LinkedBlockingQueue<ChatProvider.Event> events = new LinkedBlockingQueue<>();

    @AfterEach
    void cleanup() {
        provider.stop();
    }

    @Test
    void emitsThreeSpacedDeltasAndOneCompletion() throws InterruptedException {
        var timestamps = new LinkedBlockingQueue<Long>();
        long start = System.nanoTime();
        provider.stream(List.of(new ChatProvider.Turn("user", "Synthetic test")), event -> {
            timestamps.add(System.nanoTime());
            events.add(event);
        });
        for (String expected : List.of("Hello", ", ", "world!")) {
            assertThat(events.poll(3, TimeUnit.SECONDS)).isEqualTo(new ChatProvider.Delta(expected));
            long delivered = timestamps.remove();
            assertThat(delivered - start).isGreaterThan(TimeUnit.MILLISECONDS.toNanos(300));
            start = delivered;
        }
        assertThat(events.poll(1, TimeUnit.SECONDS)).isEqualTo(new ChatProvider.Complete(false));
        assertThat(events).isEmpty();
    }

    @Test
    void cancellationUnschedulesRemainingChunks() throws InterruptedException {
        var handle = provider.stream(List.of(), events::add);
        var first = events.poll(3, TimeUnit.SECONDS);
        handle.cancel();
        handle.cancel();
        assertThat(first).isEqualTo(new ChatProvider.Delta("Hello"));
        assertThat(events.poll(650, TimeUnit.MILLISECONDS)).isNull();
    }
}
