package dev.modelport;

import java.util.List;
import java.util.function.Consumer;

interface ChatProvider {
    record Turn(String role, String content) {
        @Override public String toString() { return "[chat turn]"; }
    }
    record Limits(int maxMessages, int maxMessageChars, int maxContextChars,
                  int contextTokens, int maxOutputTokens, int maxInputBytes) {}

    sealed interface Event permits Delta, Complete, Failure {}
    record Delta(String text) implements Event {
        @Override public String toString() { return "[chat text]"; }
    }
    record Complete(boolean truncated) implements Event {}
    enum Failure implements Event {
        STREAM_FAILED("The reply was interrupted."),
        INVALID_KEY("The provider rejected the API key."),
        PROVIDER_QUOTA("The provider's rate or usage limit was reached."),
        PROVIDER_UNAVAILABLE("The provider is temporarily unavailable."),
        MODEL_UNAVAILABLE("The selected model is unavailable for this key."),
        PROVIDER_REJECTED("The provider declined the request.");

        final String detail;
        Failure(String detail) { this.detail = detail; }
        String code() { return name().toLowerCase(java.util.Locale.ROOT); }
    }

    interface Cancellation {
        void cancel();
    }

    String model();
    Limits limits();
    int capacity();
    boolean available();
    Cancellation stream(List<Turn> turns, Consumer<Event> receiver);
}
