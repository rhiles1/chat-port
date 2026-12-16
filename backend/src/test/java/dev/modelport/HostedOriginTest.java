package dev.modelport;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class HostedOriginTest {
    private static final String HOST = "chat.example.test";
    private static final String ORIGIN = "https://" + HOST;
    private final ChatOrigin hosted = new ChatOrigin(HOST);

    @Test
    void refusesNonDemoProvidersAndAmbiguousHostConfiguration() {
        assertThatThrownBy(() -> new ModelPort().chatProvider("gemma3:12b", hosted))
                .isInstanceOf(IllegalArgumentException.class);
        for (String invalid : List.of(ORIGIN, HOST + ":443", "*.example.test", " ", "a..test", HOST + "/")) {
            assertThatThrownBy(() -> new ChatOrigin(invalid)).isInstanceOf(IllegalArgumentException.class);
        }
    }

    @Test
    void hostedRequestsRequireExactHostAndMutationsRequireExactHttpsOrigin() {
        hosted.check(request(HOST, null), false);
        hosted.check(request(HOST, ORIGIN), true);
        rejected(request("localhost:8080", ORIGIN), false);
        rejected(request(HOST + ".other.test", ORIGIN), true);
        rejected(request(HOST, "https://other.test"), false);
        rejected(request(HOST, null), true);
        rejected(request(HOST, "http://" + HOST), true);
        rejected(request(HOST, ORIGIN + ":443"), true);
        var duplicate = request(HOST, ORIGIN);
        duplicate.addHeader("Origin", "http://localhost");
        rejected(duplicate, true);
    }

    private MockHttpServletRequest request(String host, String origin) {
        var request = new MockHttpServletRequest();
        request.addHeader("Host", host);
        request.addHeader("X-Forwarded-Host", HOST);
        request.addHeader("X-Forwarded-Proto", "https");
        if (origin != null) request.addHeader("Origin", origin);
        return request;
    }

    private void rejected(MockHttpServletRequest request, boolean mutation) {
        assertThatThrownBy(() -> hosted.check(request, mutation))
                .isInstanceOfSatisfying(ApiError.class, error -> assertThat(error.status).isEqualTo(403));
    }
}
