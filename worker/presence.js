const ACTIVE_MS = 90_000;
const browserId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export async function countLearners(db, id) {
  const now = Date.now();
  const cutoff = now - ACTIVE_MS;
  if (id !== undefined) {
    if (typeof id !== "string" || !browserId.test(id)) return null;
    await db.batch([
      db.prepare("DELETE FROM quiz_presence WHERE seen_at <= ?").bind(cutoff),
      db.prepare(`INSERT INTO quiz_presence (browser_id, seen_at) VALUES (?, ?)
        ON CONFLICT(browser_id) DO UPDATE SET seen_at = excluded.seen_at
        WHERE quiz_presence.seen_at < excluded.seen_at - 15000`).bind(id, now)
    ]);
  }
  return db.prepare("SELECT COUNT(*) AS count FROM quiz_presence WHERE seen_at > ?").bind(cutoff).first("count");
}
