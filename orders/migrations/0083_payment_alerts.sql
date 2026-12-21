-- Payment failure, abandoned checkout, and health-check alert log + cross-isolate de-duplication
CREATE TABLE IF NOT EXISTS payment_alert_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedupe_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  provider TEXT,
  stage TEXT,
  error_code TEXT,
  error_message TEXT,
  customer_name TEXT,
  customer_email TEXT,
  customer_phone TEXT,
  amount_cents INTEGER,
  page TEXT,
  user_agent TEXT,
  alerted INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_payment_alert_log_dedupe ON payment_alert_log(dedupe_key, created_at);
CREATE INDEX IF NOT EXISTS idx_payment_alert_log_entity ON payment_alert_log(entity_type, entity_id, created_at);
