package dev.modelport;

import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPublicKey;
import java.time.Instant;
import java.util.Date;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.security.oauth2.jwt.JwtValidators;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class AccessIdentityTest {
    private static final String ISSUER = "https://team.cloudflareaccess.com";
    private static final String EXPECTED = "approved@example.test";

    @Test
    void onlySignedUnexpiredClaimsForThisApplicationAndRecipientAreAccepted() throws Exception {
        var keys = KeyPairGenerator.getInstance("RSA");
        keys.initialize(2048);
        var trusted = keys.generateKeyPair();
        var decoder = NimbusJwtDecoder.withPublicKey((RSAPublicKey) trusted.getPublic()).build();
        decoder.setJwtValidator(JwtValidators.createDefaultWithIssuer(ISSUER));
        var delivery = mock(LoginDelivery.class);
        when(delivery.allowed(EXPECTED)).thenReturn(true);
        var access = new AccessIdentity(decoder, "application", delivery);
        var expires = Instant.now().plusSeconds(600);
        var valid = sign(trusted, ISSUER, "application", EXPECTED, expires);
        assertThat(access.email(request(valid))).isEqualTo(EXPECTED);
        assertThat(access.email(request(null))).isNull();
        assertThat(access.email(request("invalid"))).isNull();
        assertThat(access.email(request(sign(keys.generateKeyPair(), ISSUER, "application", EXPECTED, expires)))).isNull();
        assertThat(access.email(request(sign(trusted, ISSUER, "other", EXPECTED, expires)))).isNull();
        assertThat(access.email(request(sign(trusted, "https://other.test", "application", EXPECTED, expires)))).isNull();
        assertThat(access.email(request(sign(trusted, ISSUER, "application", EXPECTED, Instant.now().minusSeconds(1))))).isNull();
        assertThat(access.email(request(sign(trusted, ISSUER, "application", "other@example.test", expires)))).isNull();
        var local = new AccessIdentity(new ChatOrigin(""), delivery, ISSUER, "application");
        assertThat(local.email(request(valid))).isNull();
    }

    private MockHttpServletRequest request(String token) {
        var request = new MockHttpServletRequest();
        request.addHeader("Cf-Access-Authenticated-User-Email", EXPECTED);
        if (token != null) request.addHeader("Cf-Access-Jwt-Assertion", token);
        return request;
    }

    private String sign(KeyPair keys, String issuer, String audience, String email, Instant expires) throws Exception {
        var claims = new JWTClaimsSet.Builder().issuer(issuer).audience(audience)
                .issueTime(Date.from(Instant.now().minusSeconds(60)))
                .expirationTime(Date.from(expires)).claim("email", email).build();
        var jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.RS256), claims);
        jwt.sign(new RSASSASigner(keys.getPrivate()));
        return jwt.serialize();
    }
}
