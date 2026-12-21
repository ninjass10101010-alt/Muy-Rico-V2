import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from '../workers/api.js';
import {
  resolvePaymentAlertEmails,
  buildPaymentAlertMessages,
  normalizeAlertCode,
} from '../workers/payment-alerts-lib.js';

function makeMockDb({
  order = null,
  quote = null,
  invoice = null,
  stuckOrders = [],
  payments = [],
} = {}) {
  const alertLogs = [];
  const events = [];
  const updates = [];
  let nextLogId = 1;

  const db = {
    alertLogs,
    events,
    updates,
    prepare(sql) {
      const stmt = {
        _sql: sql,
        _binds: [],
        bind(...args) {
          stmt._binds = args;
          return stmt;
        },
        async first() {
          if (/FROM payment_alert_log WHERE dedupe_key = \? AND alerted = 1/i.test(sql)) {
            const key = stmt._binds[0];
            return alertLogs.find((r) => r.dedupe_key === key && r.alerted === 1) || null;
          }
          if (/SELECT COUNT\(\*\) AS count FROM orders WHERE status = 'awaiting_payment'/i.test(sql)) {
            return { count: stuckOrders.length };
          }
          if (/SELECT id FROM payments WHERE ref = \?/i.test(sql)) {
            return null;
          }
          if (/SELECT total_cents FROM orders/i.test(sql)) {
            return order ? { total_cents: order.total_cents } : null;
          }
          if (/FROM orders\b/i.test(sql)) {
            return order;
          }
          if (/FROM quotes\b/i.test(sql)) {
            return quote;
          }
          if (/FROM invoices\b/i.test(sql)) {
            return invoice;
          }
          return null;
        },
        async run() {
          updates.push({ sql, binds: stmt._binds });
          if (/INSERT INTO payment_alert_log/i.test(sql)) {
            alertLogs.push({
              id: nextLogId++,
              dedupe_key: stmt._binds[0],
              kind: stmt._binds[1],
              entity_type: stmt._binds[2],
              entity_id: stmt._binds[3],
              provider: stmt._binds[4],
              stage: stmt._binds[5],
              error_code: stmt._binds[6],
              error_message: stmt._binds[7],
              customer_name: stmt._binds[8],
              alerted: stmt._binds[14],
              created_at: new Date().toISOString(),
            });
          } else if (/INSERT INTO order_events/i.test(sql)) {
            events.push({ order_id: stmt._binds[0], actor: stmt._binds[1], event: stmt._binds[2] });
          } else if (/UPDATE orders SET pay_token = \?/i.test(sql) && order) {
            order.pay_token = stmt._binds[0];
          } else if (/UPDATE orders SET status = 'pending'/i.test(sql) && order) {
            order.status = 'pending';
          } else if (/INSERT INTO payments/i.test(sql)) {
            payments.push({ amount: stmt._binds[4] });
          }
          return { meta: { changes: 1 } };
        },
        async all() {
          if (/WHERE o\.status = 'awaiting_payment'/i.test(sql)) {
            return { results: stuckOrders };
          }
          if (/FROM payment_alert_log WHERE created_at/i.test(sql)) {
            return { results: alertLogs.slice().reverse() };
          }
          if (/FROM payments WHERE order_id = \? AND active = 1/i.test(sql)) {
            return { results: payments };
          }
          return { results: [] };
        },
      };
      return stmt;
    },
  };
  return db;
}

function makeEnv(db, overrides = {}) {
  return {
    DB: db,
    PAYMENT_WEBHOOK_SECRET: 'hook_secret',
    TELEGRAM_BOT_TOKEN: 'tg_token',
    TELEGRAM_CHAT_ID: '111,222',
    RESEND_API_KEY: 're_test',
    EMAIL_FROM: 'orders@muy-rico.com',
    EMAIL_RECIPIENT: 'bexgarcia0208@gmail.com',
    PAYMENT_ALERT_EMAILS: 'ninjass10101010@gmail.com,Bexgarcia0208@gmail.com',
    ...overrides,
  };
}

function makeOrder(overrides = {}) {
  return {
    id: 95,
    customer_name: 'Samantha Wieringa',
    phone: '616-555-0199',
    email: 'sam@example.com',
    language: 'en',
    items_json: JSON.stringify([{ qty: 1, name: 'Cookie Box (6)' }]),
    total_cents: 1600,
    subtotal_cents: 1600,
    discount_cents: 0,
    status: 'awaiting_payment',
    payment_status: 'unpaid',
    payment_method: 'paypal',
    pickup_date: '2026-12-24',
    pickup_time: '1:00 PM - 2:00 PM',
    weekly_drop_id: 'drop_xmas_week2_2026',
    pay_token: null,
    created_at: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
    ...overrides,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('payment-alerts-lib', () => {
  it('always merges and case-insensitively dedupes both alert emails', () => {
    const out = resolvePaymentAlertEmails({
      PAYMENT_ALERT_EMAILS: 'ninjass10101010@gmail.com,Bexgarcia0208@gmail.com',
      EMAIL_RECIPIENT: 'bexgarcia0208@gmail.com, extra@example.com',
    });
    expect(out).toEqual([
      'ninjass10101010@gmail.com',
      'Bexgarcia0208@gmail.com',
      'extra@example.com',
    ]);
  });

  it('defaults to both Jeff and Bex emails when env vars are missing', () => {
    expect(resolvePaymentAlertEmails({})).toEqual([
      'ninjass10101010@gmail.com',
      'Bexgarcia0208@gmail.com',
    ]);
  });

  it('escapes Markdown/HTML safely in failure alert messages', () => {
    const built = buildPaymentAlertMessages({
      kind: 'payment_failed',
      entityType: 'order',
      entityId: 95,
      customerName: 'Sam <script>',
      errorCode: 'card_declined_test',
      errorMessage: 'Card *declined* [bad]',
      amountCents: 1600,
      payUrl: 'https://muy-rico.com/pay-order.html?o=95&t=abc',
    });
    expect(built.subject).toContain('Order #95');
    expect(built.htmlBody).toContain('&lt;script&gt;');
    expect(built.htmlBody).not.toContain('<script>');
    expect(built.telegramText).toContain('card\\_declined\\_test');
    expect(normalizeAlertCode('  PayPal Restricted!!  ')).toBe('paypal_restricted');
  });
});

describe('POST /api/public/payment-failed', () => {
  it('validates order, logs event, generates pay link, alerts Telegram + both emails, and dedupes retries', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ ok: true }) }));
    vi.stubGlobal('fetch', fetchMock);
    const db = makeMockDb({ order: makeOrder() });
    const env = makeEnv(db);

    const makeReq = () =>
      new Request('https://muy-rico-orders-api.example/api/public/payment-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': 'iPhone Safari' },
        body: JSON.stringify({
          entity_type: 'order',
          entity_id: 95,
          provider: 'paypal',
          stage: 'button_error',
          error_code: 'PAYEE_ACCOUNT_RESTRICTED',
          error_message: 'The merchant account is restricted.',
          page: '/weekly',
        }),
      });

    const res1 = await worker.fetch(makeReq(), env, {});
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1).toMatchObject({ ok: true, alerted: true, deduplicated: false });
    expect(db.events.some((e) => e.event.includes('payment:failed:paypal:payee_account_restricted'))).toBe(true);

    // 2 Telegram chat IDs + 1 Resend email call
    const tgCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('api.telegram.org'));
    const resendCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes('api.resend.com'));
    expect(tgCalls).toHaveLength(2);
    expect(resendCalls).toHaveLength(1);
    const resendPayload = JSON.parse(resendCalls[0][1].body);
    expect(resendPayload.to).toEqual(['ninjass10101010@gmail.com', 'Bexgarcia0208@gmail.com']);
    expect(resendPayload.html).toContain('pay-order.html?o=95&amp;t=');

    // Duplicate retry within 10 min is logged (alerted=0) and NOT re-dispatched
    const res2 = await worker.fetch(makeReq(), env, {});
    const body2 = await res2.json();
    expect(body2).toMatchObject({ ok: true, alerted: false, deduplicated: true });
    expect(db.alertLogs).toHaveLength(2);
    expect(db.alertLogs[1].alerted).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('ignores non-existent, already-paid, and >48h old orders without sending alerts', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);

    // Not found
    const r1 = await worker.fetch(
      new Request('https://x/api/public/payment-failed', {
        method: 'POST',
        body: JSON.stringify({ entity_type: 'order', entity_id: 999999 }),
      }),
      makeEnv(makeMockDb({ order: null })),
      {}
    );
    expect(await r1.json()).toMatchObject({ ok: true, ignored: 'not_found' });

    // Already paid
    const r2 = await worker.fetch(
      new Request('https://x/api/public/payment-failed', {
        method: 'POST',
        body: JSON.stringify({ entity_type: 'order', entity_id: 95 }),
      }),
      makeEnv(makeMockDb({ order: makeOrder({ payment_status: 'paid' }) })),
      {}
    );
    expect(await r2.json()).toMatchObject({ ok: true, ignored: 'already_paid' });

    // Older than 48h
    const r3 = await worker.fetch(
      new Request('https://x/api/public/payment-failed', {
        method: 'POST',
        body: JSON.stringify({ entity_type: 'order', entity_id: 95 }),
      }),
      makeEnv(makeMockDb({ order: makeOrder({ created_at: new Date(Date.now() - 60 * 3600 * 1000).toISOString() }) })),
      {}
    );
    expect(await r3.json()).toMatchObject({ ok: true, ignored: 'expired' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/internal/payment-failed', () => {
  it('requires X-Webhook-Secret and dispatches alerts for Stripe webhook failures', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const env = makeEnv(makeMockDb({ order: makeOrder() }));

    const unauth = await worker.fetch(
      new Request('https://x/api/internal/payment-failed', {
        method: 'POST',
        body: JSON.stringify({ entity_type: 'order', entity_id: 95, provider: 'stripe', error_code: 'card_declined' }),
      }),
      env,
      {}
    );
    expect(unauth.status).toBe(401);

    const okRes = await worker.fetch(
      new Request('https://x/api/internal/payment-failed', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook_secret' },
        body: JSON.stringify({
          entity_type: 'order',
          entity_id: 95,
          provider: 'stripe',
          stage: 'webhook',
          error_code: 'insufficient_funds',
          error_message: 'Your card has insufficient funds.',
        }),
      }),
      env,
      {}
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toMatchObject({ ok: true, alerted: true });
  });
});

describe('balance-paid recovery of awaiting_payment weekly drop orders', () => {
  it('activates the order and marks weekly_drop_reservations paid', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ id: 'em' }) }));
    vi.stubGlobal('fetch', fetchMock);
    const ord = makeOrder({ total_cents: 1600, status: 'awaiting_payment', payment_status: 'unpaid' });
    const db = makeMockDb({ order: ord, payments: [] });
    const env = makeEnv(db);

    const res = await worker.fetch(
      new Request('https://x/api/orders/95/balance-paid', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Webhook-Secret': 'hook_secret' },
        body: JSON.stringify({ amount_cents: 1600, method: 'stripe', ref: 'cs_live_recover_95' }),
      }),
      env,
      { waitUntil: (p) => { if (p && p.catch) p.catch(() => {}); } }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, paymentStatus: 'paid', balanceCents: 0 });
    expect(ord.status).toBe('pending');
    expect(db.updates.some((u) => /UPDATE weekly_drop_reservations SET status = 'paid'/i.test(u.sql))).toBe(true);
    expect(db.updates.some((u) => /INSERT INTO order_events.*'order:status_changed'/is.test(u.sql))).toBe(true);
  });
});

describe('scheduled() stuck-in-checkout and 6h health check alerts', () => {
  it('alerts once per stuck order and triggers health_check alert when unhealthy', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const stuck = makeOrder({ id: 96, customer_name: 'Sam Second' });
    const db = makeMockDb({ order: stuck, stuckOrders: [stuck] });
    const env = makeEnv(db, {
      CHECKOUT_API: {
        fetch: vi.fn(async () =>
          new Response(JSON.stringify({ ok: false, issues: ['muy-rico.com apple_pay status: inactive'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        ),
      },
    });

    const sixHourUtc = Date.UTC(2026, 11, 21, 18, 0, 0);
    await worker.scheduled({ scheduledTime: sixHourUtc }, env, {});
    expect(db.alertLogs.filter((a) => a.kind === 'abandoned_checkout' && a.alerted === 1)).toHaveLength(1);
    expect(db.alertLogs.filter((a) => a.kind === 'health_check' && a.alerted === 1)).toHaveLength(1);

    // Running again 15 minutes later must NOT re-alert on the same stuck order
    await worker.scheduled({ scheduledTime: sixHourUtc + 15 * 60 * 1000 }, env, {});
    expect(db.alertLogs.filter((a) => a.kind === 'abandoned_checkout' && a.alerted === 1)).toHaveLength(1);
    // And should NOT run the 2-hour weekly_drop delete query anymore
    expect(db.updates.some((u) => /'-2 hours'/i.test(u.sql))).toBe(false);
  });
});

describe('GET /api/payments/health', () => {
  it('returns checkout health, stuck orders count, and recent alerts', async () => {
    const db = makeMockDb({ stuckOrders: [makeOrder()] });
    const env = makeEnv(db, {
      CHECKOUT_API: {
        fetch: vi.fn(async () =>
          new Response(JSON.stringify({
            ok: true,
            checked_at: '2026-12-21T22:55:00Z',
            issues: [],
            stripe: { configured: true, api_ok: true, domains: [{ domain_name: 'muy-rico.com', enabled: true, apple_pay: 'active', google_pay: 'active', link: 'active' }] },
            paypal: { enabled: false, status: 'paused', auth_ok: null },
          }), { status: 200, headers: { 'Content-Type': 'application/json' } })
        ),
      },
    });

    const res = await worker.fetch(
      new Request('https://x/api/payments/health', {
        headers: { 'cf-access-authenticated-user-email': 'jeff@muy-rico.com' },
      }),
      env,
      {}
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({
      ok: true,
      stuck_orders_count: 1,
      checkout: { ok: true, paypal: { status: 'paused' } },
    });
  });
});
