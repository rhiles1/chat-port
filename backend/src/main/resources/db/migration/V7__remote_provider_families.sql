-- Request metadata records only the server-selected provider family for BYOK.
ALTER TABLE chat_requests DROP CONSTRAINT chat_requests_provider_check;
ALTER TABLE chat_requests ADD CONSTRAINT chat_requests_provider_check
    CHECK (provider IN ('demo', 'gemma3:12b', 'openai', 'anthropic', 'google'));
