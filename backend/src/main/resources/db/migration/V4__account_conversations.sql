-- A browser can import the same local UUID into separate accounts.
-- Every key, including the child FK, is scoped to the authenticated owner.
CREATE TABLE conversations (
    user_id UUID NOT NULL REFERENCES app_users(id) ON DELETE CASCADE,
    id UUID NOT NULL,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    archived BOOLEAN NOT NULL DEFAULT false,
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    content_bytes INTEGER NOT NULL CHECK (content_bytes BETWEEN 1 AND 1048576),
    PRIMARY KEY (user_id, id)
);
CREATE INDEX conversations_by_recency ON conversations (user_id, updated_at DESC, id);

CREATE TABLE conversation_turns (
    user_id UUID NOT NULL,
    conversation_id UUID NOT NULL,
    ordinal SMALLINT NOT NULL CHECK (ordinal BETWEEN 0 AND 499),
    prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 4000),
    reply TEXT NOT NULL CHECK (length(reply) <= 65536),
    state TEXT NOT NULL CHECK (state IN ('complete','length','stopped','interrupted','failed')),
    PRIMARY KEY (user_id, conversation_id, ordinal),
    FOREIGN KEY (user_id, conversation_id) REFERENCES conversations(user_id, id) ON DELETE CASCADE
);
