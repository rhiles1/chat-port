package dev.modelport;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ModelAttribute;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

@RestController
@RequestMapping("/api")
final class ChatController {
    private final GuestSessions sessions;
    private final ChatStreams streams;
    private final ChatProvider provider;

    ChatController(GuestSessions sessions, ChatStreams streams, ChatProvider provider) {
        this.sessions = sessions;
        this.streams = streams;
        this.provider = provider;
    }

    @ModelAttribute
    void noCache(HttpServletResponse response) {
        response.setHeader(HttpHeaders.CACHE_CONTROL, "no-store");
    }

    @GetMapping("/bootstrap")
    GuestSessions.Bootstrap bootstrap(HttpServletRequest request, HttpServletResponse response) {
        return sessions.bootstrap(request, response);
    }

    @PostMapping("/sessions/guest")
    GuestSessions.Bootstrap guest(HttpServletRequest request, HttpServletResponse response) {
        return sessions.guest(request, response);
    }

    @PostMapping(path = "/chat/stream", consumes = MediaType.APPLICATION_JSON_VALUE)
    SseEmitter stream(HttpServletRequest request) {
        var owner = sessions.requireGuest(request);
        var id = ChatInput.requestId(request.getHeader("Idempotency-Key"));
        var input = ChatInput.parse(request, provider);
        return streams.open(id, owner, input, input.key(request));
    }

    @PostMapping("/chat/{requestId}/cancel")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void cancel(@PathVariable String requestId, HttpServletRequest request) {
        streams.cancel(ChatInput.requestId(requestId), sessions.requireGuest(request));
    }
}
