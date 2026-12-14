-- Run history, stream events and results. LangGraph's own checkpoint tables are created by
-- AsyncPostgresSaver.setup(); these sit next to them. Safe to run on every startup.

CREATE TABLE IF NOT EXISTS runs (
    run_id          TEXT PRIMARY KEY,                 -- also the LangGraph thread_id
    request_text    TEXT NOT NULL,
    country         TEXT,
    currency        TEXT,
    status          TEXT NOT NULL,                    -- pending | running | awaiting_input | completed | failed
    questions       JSONB NOT NULL DEFAULT '[]',      -- open clarifying questions
    pending_answers JSONB,                            -- answers waiting to be fed to the graph
    error           TEXT,
    client_key      TEXT,                             -- sha256 of the client IP (rate limit), never the IP
    summary         JSONB,                            -- run summary at completion
    brief_json      JSONB,                            -- brief.json: {brief, stats}
    brief_md        TEXT,                             -- brief.md
    created_at      TIMESTAMPTZ NOT NULL,
    updated_at      TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_created_at_idx ON runs (created_at DESC);
CREATE INDEX IF NOT EXISTS runs_client_key_idx ON runs (client_key, created_at);

CREATE TABLE IF NOT EXISTS run_events (
    run_id   TEXT NOT NULL REFERENCES runs (run_id) ON DELETE CASCADE,
    seq      INTEGER NOT NULL,                        -- the SSE event id, 1, 2, 3 ... per run
    segment  INTEGER NOT NULL,                        -- 1 = until the first pause, 2 = after the first resume ...
    type     TEXT NOT NULL,
    data     JSONB NOT NULL,
    ts       TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (run_id, seq)
);
