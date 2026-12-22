-- Refund audit trail for full and partial Stripe/PayPal order refunds
CREATE TABLE IF NOT EXISTS order_refunds (
  id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL,
  provider TEXT NOT NULL,
  provider_refund_id TEXT NOT NULL,
  provider_charge_ref TEXT,
  amount_cents INTEGER NOT NULL,
  reason TEXT,
  note TEXT,
  cancelled_order INTEGER NOT NULL DEFAULT 0,
  actor TEXT,
  status TEXT NOT NULL DEFAULT 'succeeded',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  FOREIGN KEY (order_id) REFERENCES orders(id)
);

CREATE INDEX IF NOT EXISTS idx_order_refunds_order ON order_refunds(order_id, created_at);
