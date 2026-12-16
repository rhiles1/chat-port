package dev.modelport;

import jakarta.annotation.PostConstruct;
import java.util.UUID;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@DependsOnDatabaseInitialization
final class RequestStore {
    private final JdbcClient db;

    RequestStore(JdbcClient db) {
        this.db = db;
    }

    @PostConstruct
    void recover() {
        // One API instance owns this local database. An earlier process cannot resume.
        db.sql("""
                UPDATE chat_requests SET state = 'stale', finished_at = clock_timestamp()
                WHERE state = 'active'
                """).update();
    }

    @Scheduled(fixedDelay = 60000, initialDelay = 60000)
    void reconcile() {
        // Recover terminal writes missed during a database outage.
        db.sql("""
                UPDATE chat_requests SET state = 'stale', finished_at = clock_timestamp()
                WHERE state = 'active' AND started_at < now() - interval '3 minutes'
                """).update();
    }

    void begin(UUID id, UUID owner, String model) {
        int inserted = db.sql("""
                INSERT INTO chat_requests (request_id, session_ref, provider)
                VALUES (?, ?, ?) ON CONFLICT (request_id) DO NOTHING
                """).params(id, owner, model).update();
        if (inserted == 0) {
            throw new ApiError(409, "duplicate_request", "This request ID has already been used.");
        }
    }

    boolean ownedBy(UUID id, UUID owner) {
        return db.sql("SELECT EXISTS (SELECT 1 FROM chat_requests WHERE request_id = ? AND session_ref = ?)")
                .params(id, owner).query(Boolean.class).single();
    }

    void finish(UUID id, String state) {
        db.sql("""
                UPDATE chat_requests SET state = ?, finished_at = clock_timestamp()
                WHERE request_id = ? AND state = 'active'
                """).params(state, id).update();
    }
}
