package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;

@Component
final class ChatOrigin {
    private static final Pattern LOCAL = Pattern.compile("(localhost|127[.]0[.]0[.]1)(:[0-9]{1,5})?");
    private static final Pattern LABEL = Pattern.compile("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?");
    private final String publicHost;

    ChatOrigin(@Value("${modelport.public.host:}") String publicHost) {
        this.publicHost = publicHost;
        if (hosted()) {
            String[] labels = publicHost.split("[.]", -1);
            if (publicHost.length() > 253 || labels.length < 2) throw invalidHost();
            for (String label : labels) {
                if (!LABEL.matcher(label).matches()) throw invalidHost();
            }
        }
    }

    private static IllegalArgumentException invalidHost() {
        return new IllegalArgumentException("MODELPORT_PUBLIC_HOST requires a lowercase DNS hostname.");
    }

    boolean hosted() {
        return !publicHost.isEmpty();
    }

    String publicHost() {
        return publicHost;
    }

    void check(HttpServletRequest request, boolean mutation) {
        // TLS terminates at the edge. Never infer the public origin from forwarded headers.
        List<String> hosts = Collections.list(request.getHeaders(HttpHeaders.HOST));
        if (hosts.size() != 1 || !(hosted() ? publicHost.equals(hosts.getFirst())
                : LOCAL.matcher(hosts.getFirst()).matches())) {
            throw new ApiError(403, "forbidden", "Use the configured chat address.");
        }
        String expected = hosted() ? "https://" + publicHost : "http://" + hosts.getFirst();
        List<String> origins = Collections.list(request.getHeaders(HttpHeaders.ORIGIN));
        // Same-origin GETs usually omit Origin. Every mutation must supply it.
        if ((mutation || (hosted() && !origins.isEmpty())) && !origins.equals(List.of(expected))) {
            throw new ApiError(403, "forbidden", "Use the configured chat origin.");
        }
    }
}
