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
    void emitsSpacedLatinTextAndOneCompletion() throws InterruptedException {
        var timestamps = new LinkedBlockingQueue<Long>();
        long start = System.nanoTime();
        provider.stream(List.of(new ChatProvider.Turn("user", "Synthetic test")), event -> {
            timestamps.add(System.nanoTime());
            events.add(event);
        });
        var text = new StringBuilder();
        for (int i = 0; i < 14; i++) {
            var event = events.poll(3, TimeUnit.SECONDS);
            assertThat(event).isInstanceOf(ChatProvider.Delta.class);
            if (i == 0) assertThat(event).isEqualTo(new ChatProvider.Delta("Lorem"));
            text.append(((ChatProvider.Delta) event).text());
            long delivered = timestamps.remove();
            assertThat(delivered - start).isGreaterThan(TimeUnit.MILLISECONDS.toNanos(i == 0 ? 200 : 100));
            start = delivered;
        }
        assertThat(text.toString()).startsWith("Lorem ipsum ").endsWith(".").doesNotContain("Synthetic test");
        assertThat(text.toString().split("[.]")).hasSizeGreaterThan(5);
        assertThat(events.poll(1, TimeUnit.SECONDS)).isEqualTo(new ChatProvider.Complete(false));
        assertThat(events).isEmpty();
    }

    @Test
    void cancellationUnschedulesRemainingChunks() throws InterruptedException {
        var handle = provider.stream(List.of(), events::add);
        var first = events.poll(3, TimeUnit.SECONDS);
        handle.cancel();
        handle.cancel();
        assertThat(first).isEqualTo(new ChatProvider.Delta("Lorem"));
        assertThat(events.poll(650, TimeUnit.MILLISECONDS)).isNull();
    }
}
