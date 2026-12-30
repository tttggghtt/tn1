CREATE TABLE quiz_presence (
    browser_id TEXT PRIMARY KEY,
    seen_at INTEGER NOT NULL
);

CREATE INDEX quiz_presence_seen_at ON quiz_presence (seen_at);
