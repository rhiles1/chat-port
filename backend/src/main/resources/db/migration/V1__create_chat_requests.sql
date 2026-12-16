CREATE TABLE chat_requests (
    request_id UUID PRIMARY KEY,
    session_ref UUID NOT NULL,
    provider TEXT NOT NULL CHECK (provider = 'demo'),
    state TEXT NOT NULL DEFAULT 'active'
        CHECK (state IN ('active', 'completed', 'failed', 'canceled', 'stale')),
    started_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    finished_at TIMESTAMPTZ,
    CHECK ((state = 'active') = (finished_at IS NULL))
);

CREATE INDEX active_request_age ON chat_requests (started_at) WHERE state = 'active';
