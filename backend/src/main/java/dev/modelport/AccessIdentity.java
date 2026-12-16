package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import java.time.Duration;
import java.time.Instant;
import java.util.Collections;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.security.oauth2.jose.jws.SignatureAlgorithm;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestTemplate;

@Component
final class AccessIdentity {
    private final JwtDecoder decoder;
    private final String audience;
    private final LoginDelivery delivery;

    @Autowired
    AccessIdentity(ChatOrigin origin, LoginDelivery delivery,
                   @Value("${modelport.access.issuer:}") String issuer,
                   @Value("${modelport.access.audience:}") String audience) {
        this(origin.hosted() ? decoder(issuer, audience) : null, audience, delivery);
    }

    AccessIdentity(JwtDecoder decoder, String audience, LoginDelivery delivery) {
        this.decoder = decoder;
        this.audience = audience;
        this.delivery = delivery;
    }

    private static JwtDecoder decoder(String issuer, String audience) {
        if (issuer.isBlank() && audience.isBlank()) return null;
        if (!issuer.matches("https://[a-z0-9-]{1,63}[.]cloudflareaccess[.]com") || audience.isBlank()) {
            throw new IllegalArgumentException("Check the Access team issuer and application audience.");
        }
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(2));
        factory.setReadTimeout(Duration.ofSeconds(3));
        var decoder = NimbusJwtDecoder.withJwkSetUri(issuer + "/cdn-cgi/access/certs")
                .jwsAlgorithm(SignatureAlgorithm.RS256).restOperations(new RestTemplate(factory)).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer(issuer));
        return decoder;
    }

    String email(HttpServletRequest request) {
        if (decoder == null) return null;
        var tokens = Collections.list(request.getHeaders("Cf-Access-Jwt-Assertion"));
        if (tokens.size() != 1 || tokens.getFirst().isBlank() || tokens.getFirst().length() > 8192) return null;
        try {
            var jwt = decoder.decode(tokens.getFirst());
            if (jwt.getExpiresAt() == null || !jwt.getExpiresAt().isAfter(Instant.now())
                    || !jwt.getAudience().contains(audience)
                    || !(jwt.getClaims().get("email") instanceof String asserted)) return null;
            String email = LoginCodes.normalize(asserted);
            return delivery.allowed(email) ? email : null;
        } catch (RuntimeException rejected) {
            // Never trust identity headers or fall back to unsigned claims.
            return null;
        }
    }
}
