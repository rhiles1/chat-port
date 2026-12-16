package dev.modelport;

import java.util.UUID;
import org.springframework.security.core.context.SecurityContextHolder;

record AccountIdentity(UUID id, String email, String displayName, String theme) {
    static AccountIdentity current() {
        var authentication = SecurityContextHolder.getContext().getAuthentication();
        return authentication != null && authentication.isAuthenticated()
                && authentication.getPrincipal() instanceof AccountIdentity account ? account : null;
    }

    static UUID currentId() {
        var account = current();
        return account == null ? null : account.id();
    }

    static UUID requireId() {
        var id = currentId();
        if (id == null) throw signInRequired();
        return id;
    }

    static ApiError signInRequired() {
        return new ApiError(401, "sign_in_required", "Sign in again to continue.");
    }

    @Override
    public String toString() {
        return "[account]";
    }
}
