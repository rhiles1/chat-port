package dev.modelport;

import java.util.List;
import java.util.function.Consumer;

interface ChatProvider {
    record Turn(String role, String content) {}

    sealed interface Event permits Delta, Complete, Failure {}
    record Delta(String text) implements Event {}
    record Complete() implements Event {}
    record Failure() implements Event {}

    interface Cancellation {
        void cancel();
    }

    Cancellation stream(List<Turn> turns, Consumer<Event> receiver);
}
