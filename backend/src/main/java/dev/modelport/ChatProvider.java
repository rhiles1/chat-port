package dev.modelport;

import java.util.List;
import java.util.function.Consumer;

interface ChatProvider {
    record Turn(String role, String content) {}
    record Limits(int maxMessages, int maxMessageChars, int maxContextChars,
                  int contextTokens, int maxOutputTokens, int maxInputBytes) {}

    sealed interface Event permits Delta, Complete, Failure {}
    record Delta(String text) implements Event {}
    record Complete(boolean truncated) implements Event {}
    record Failure() implements Event {}

    interface Cancellation {
        void cancel();
    }

    String model();
    Limits limits();
    int capacity();
    boolean available();
    Cancellation stream(List<Turn> turns, Consumer<Event> receiver);
}
