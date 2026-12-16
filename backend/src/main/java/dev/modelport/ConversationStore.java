package dev.modelport;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

@Repository
class ConversationStore {
    record Turn(String user, String reply, String state) {}
    record Chat(UUID id, String title, long updated, boolean archived, long version, List<Turn> turns) {}

    private final JdbcTemplate db;

    ConversationStore(JdbcTemplate db) { this.db = db; }

    // One query gives a consistent snapshot of titles, versions and turns during concurrent saves.
    List<Chat> list(UUID user) {
        return db.query("""
                SELECT c.id, c.title, c.updated_at, c.archived, c.version, t.prompt, t.reply, t.state
                FROM conversations c JOIN conversation_turns t
                ON t.user_id = c.user_id AND t.conversation_id = c.id
                WHERE c.user_id = ?
                ORDER BY c.updated_at DESC, c.id, t.ordinal
                """, (ResultSetExtractor<List<Chat>>) rows -> {
            var chats = new ArrayList<Chat>();
            while (rows.next()) {
                var id = rows.getObject(1, UUID.class);
                if (chats.isEmpty() || !chats.getLast().id().equals(id)) {
                    chats.add(new Chat(id, rows.getString(2), rows.getTimestamp(3).getTime(),
                            rows.getBoolean(4), rows.getLong(5), new ArrayList<>()));
                }
                chats.getLast().turns().add(new Turn(rows.getString(6), rows.getString(7), rows.getString(8)));
            }
            return chats;
        }, user);
    }

    // Bound the single-response library, and serialize only the short writes for this user.
    // No database transaction spans a chat stream.
    @Transactional
    public Chat save(UUID user, Chat chat, int bytes) {
        lockOwner(user);
        int changed;
        if (chat.version() == 0) {
            changed = db.update("""
                    INSERT INTO conversations (user_id,id,title,archived,content_bytes)
                    VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING
                    """, user, chat.id(), chat.title(), chat.archived(), bytes);
        } else {
            changed = db.update("""
                    UPDATE conversations SET title=?, archived=?, content_bytes=?, updated_at=clock_timestamp(),
                        version=version+1 WHERE user_id=? AND id=? AND version=?
                    """, chat.title(), chat.archived(), bytes, user, chat.id(), chat.version());
        }
        if (changed != 1) throw conflict();
        boolean overLimit = Boolean.TRUE.equals(db.queryForObject("""
                SELECT count(*) > 500 OR SUM(content_bytes) > 8388608 FROM conversations WHERE user_id=?
                """, Boolean.class, user));
        if (overLimit) throw new ApiError(413, "library_full", "Export and delete older chats to free up space.");
        db.update("DELETE FROM conversation_turns WHERE user_id=? AND conversation_id=?", user, chat.id());
        var args = new ArrayList<Object[]>(chat.turns().size());
        for (var turn : chat.turns()) {
            args.add(new Object[]{user, chat.id(), args.size(), turn.user(), turn.reply(), turn.state()});
        }
        db.batchUpdate("""
                INSERT INTO conversation_turns (user_id, conversation_id, ordinal, prompt, reply, state)
                VALUES (?,?,?,?,?,?)
                """, args);
        return db.queryForObject("SELECT updated_at, version FROM conversations WHERE user_id=? AND id=?",
                (rs, n) -> new Chat(chat.id(), chat.title(), rs.getTimestamp(1).getTime(), chat.archived(),
                        rs.getLong(2), chat.turns()), user, chat.id());
    }

    @Transactional
    public void delete(UUID user, UUID id, long version) {
        lockOwner(user);
        if (db.update("DELETE FROM conversations WHERE user_id=? AND id=? AND version=?", user, id, version) != 1)
            throw conflict();
    }

    @Transactional
    public void clear(UUID user) {
        lockOwner(user);
        db.update("DELETE FROM conversations WHERE user_id=?", user);
    }

    private void lockOwner(UUID user) {
        db.queryForObject("SELECT id FROM app_users WHERE id=? FOR UPDATE", UUID.class, user);
    }

    private static ApiError conflict() {
        return new ApiError(409, "version_conflict", "This chat changed on another device. Refresh before saving.");
    }
}
