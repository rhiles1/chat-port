package dev.modelport;

import jakarta.servlet.http.HttpServletResponse;
import java.util.Map;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.servlet.resource.NoResourceFoundException;

final class ApiError extends RuntimeException {
    final int status;
    final String code;

    ApiError(int status, String code, String detail) {
        super(detail);
        this.status = status;
        this.code = code;
    }

    static ApiError invalid(String detail) {
        return new ApiError(400, "invalid_request", detail);
    }

    static ApiError notFound() {
        return new ApiError(404, "not_found", "No matching request was found.");
    }

    static ApiError unavailable() {
        return new ApiError(503, "unavailable", "Chat is temporarily unavailable.");
    }
}

@RestControllerAdvice
class ProblemHandler {
    @ExceptionHandler(Exception.class)
    ResponseEntity<?> problem(Exception ex, HttpServletResponse response) {
        // A disconnected SSE client cannot receive a second JSON response.
        if (response.isCommitted()) return null;
        // Never put exception text, headers or rejected JSON into responses or logs.
        ApiError error = switch (ex) {
            case ApiError known -> known;
            case HttpMediaTypeNotSupportedException unsupported ->
                    new ApiError(415, "unsupported_media_type", "Use application/json.");
            case NoResourceFoundException missing -> ApiError.notFound();
            default -> ApiError.unavailable();
        };
        return ResponseEntity.status(error.status).contentType(MediaType.APPLICATION_PROBLEM_JSON)
                .body(Map.of("status", error.status, "code", error.code, "detail", error.getMessage()));
    }
}
