package dev.modelport;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Collections;
import java.util.List;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.AnonymousAuthenticationFilter;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.json.JsonMapper;

@Configuration(proxyBeanMethods = false)
class AccountSecurity {
    private static final JsonMapper JSON = new JsonMapper();

    @Bean
    SecurityFilterChain apiSecurity(HttpSecurity http, AccountSessions accounts, GuestSessions guests,
                                    ChatOrigin origin) throws Exception {
        // One guard handles all mutations, including passwordless sign-in and anonymous guest creation.
        return http.sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .csrf(csrf -> csrf.disable())
                .logout(logout -> logout.disable())
                .requestCache(cache -> cache.disable())
                .addFilterBefore(new SessionFilter(accounts, guests, origin), AnonymousAuthenticationFilter.class)
                .authorizeHttpRequests(access -> access
                        .dispatcherTypeMatchers(DispatcherType.ASYNC, DispatcherType.ERROR).permitAll()
                        .requestMatchers("/api/account", "/api/conversations", "/api/conversations/**").authenticated()
                        .anyRequest().permitAll())
                .exceptionHandling(errors -> errors.authenticationEntryPoint((req, res, ex) ->
                        problem(res, AccountIdentity.signInRequired())))
                .build();
    }

    private static void problem(HttpServletResponse response, ApiError error) throws IOException {
        response.setStatus(error.status);
        response.setContentType("application/problem+json");
        response.setHeader("Cache-Control", "no-store");
        var body = java.util.Map.of("status", error.status, "code", error.code, "detail", error.getMessage());
        response.getOutputStream().write(JSON.writeValueAsBytes(body));
    }

    private static final class SessionFilter extends OncePerRequestFilter {
        private final AccountSessions accounts;
        private final GuestSessions guests;
        private final ChatOrigin origin;

        SessionFilter(AccountSessions accounts, GuestSessions guests, ChatOrigin origin) {
            this.accounts = accounts;
            this.guests = guests;
            this.origin = origin;
        }

        @Override
        protected boolean shouldNotFilter(HttpServletRequest request) {
            return request.getRequestURI().equals("/actuator/health");
        }

        @Override
        protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
                throws IOException, ServletException {
            try {
                if (request.getHeader(ChatInput.KEY_HEADER) != null
                        && !("POST".equals(request.getMethod()) && "/api/chat/stream".equals(request.getServletPath()))) {
                    throw ApiError.invalid("Only remote chat requests accept an API key.");
                }
                if (List.of("GET", "HEAD", "OPTIONS").contains(request.getMethod())) origin.check(request, false);
                else guests.requireMutation(request);
                response.setHeader("Cache-Control", "no-store");
                String token = GuestSessions.cookie(request, AccountSessions.COOKIE);
                if (token != null) {
                    try {
                        var auth = accounts.authenticate(
                                UsernamePasswordAuthenticationToken.unauthenticated("session", token));
                        SecurityContextHolder.getContext().setAuthentication(auth);
                    } catch (BadCredentialsException expired) {
                        // A revoked or expired cookie leaves the caller anonymous.
                    }
                }
                String path = request.getServletPath();
                if (path.startsWith("/api/chat/") || path.equals("/api/auth/logout")) {
                    var expected = Collections.list(request.getHeaders("X-ModelPort-Account"));
                    if (!expected.isEmpty() && !expected.equals(List.of(AccountIdentity.requireId().toString()))) {
                        throw AccountIdentity.signInRequired();
                    }
                }
            } catch (ApiError error) {
                problem(response, error);
                return;
            } catch (RuntimeException unavailable) {
                problem(response, ApiError.unavailable());
                return;
            }
            chain.doFilter(request, response);
        }
    }
}
