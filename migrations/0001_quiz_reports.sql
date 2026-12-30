CREATE TABLE quiz_reports (
    id TEXT PRIMARY KEY,
    file TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    closed_at INTEGER,
    closed_by TEXT
);

CREATE INDEX quiz_reports_open_created ON quiz_reports (created_at DESC, id DESC) WHERE closed_at IS NULL;
