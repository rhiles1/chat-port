package dev.modelport;

import java.io.IOException;
import java.util.HashSet;
import java.util.List;
import tools.jackson.databind.json.JsonMapper;

/** Only server-maintained model identifiers may reach a provider URL or request. */
record RemoteModel(String id, String provider, String name, List<String> reasoning) {
    private static final List<RemoteModel> CATALOG = load();

    RemoteModel {
        if (!List.of("openai", "anthropic", "google").contains(provider)
                || !id.startsWith(provider + "/") || !id.matches("[a-z]+/[a-z0-9][a-z0-9.-]{0,99}")
                || name.isBlank() || reasoning.stream().anyMatch(level -> !level.matches("[a-z]+"))) {
            throw new IllegalArgumentException("Invalid model catalog entry.");
        }
        reasoning = List.copyOf(reasoning);
    }

    String upstreamId() { return id.substring(provider.length() + 1); }

    static List<RemoteModel> catalog(ChatProvider active) {
        return "demo".equals(active.model()) ? CATALOG : List.of();
    }

    private static List<RemoteModel> load() {
        try (var source = RemoteModel.class.getResourceAsStream("/models.json")) {
            var models = List.of(new JsonMapper().readValue(source, RemoteModel[].class));
            var ids = new HashSet<String>();
            if (models.isEmpty() || models.stream().anyMatch(model -> !ids.add(model.id()))) {
                throw new IllegalArgumentException("Expected unique model identifiers.");
            }
            return models;
        } catch (IOException e) {
            throw new IllegalStateException("Model catalog unavailable.");
        }
    }
}
