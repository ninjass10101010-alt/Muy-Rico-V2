import { describe, it, expect, vi, afterEach } from 'vitest';
import worker from '../workers/api.js';

function makeEnv({ order, payments = [], existingRefunds = [], checkoutResp = null } = {}) {
  const queries = [];
  const refunds = [...existingRefunds];
  const paymentRows = [...payments];

  const db = {
    queries,
    refunds,
    paymentRows,
    prepare(sql) {
      const stmt = {
        _sql: sql,
        _binds: [],
        bind(...args) { stmt._binds = args; return stmt; },
        async first() {
          queries.push({ sql, binds: stmt._binds, op: 'first' });
          if (/FROM orders\b/i.test(sql)) return order;
          return null;
        },
        async all() {
          queries.push({ sql, binds: stmt._binds, op: 'all' });
          if (/FROM payments WHERE order_id = \? AND active = 1/i.test(sql)) return { results: paymentRows };
          if (/FROM order_refunds WHERE order_id = \?/i.test(sql)) return { results: refunds };
          return { results: [] };
        },
        async run() {
          queries.push({ sql, binds: stmt._binds, op: 'run' });
          if (/INSERT INTO order_refunds/i.test(sql)) {
            refunds.push({
              id: stmt._binds[0],
              order_id: stmt._binds[1],
              provider: stmt._binds[2],
              provider_refund_id: stmt._binds[3],
              amount_cents: stmt._binds[5],
            });
          } else if (/INSERT INTO payments/i.test(sql)) {
            paymentRows.push({
              id: stmt._binds[0],
              amount: stmt._binds[4],
              method: stmt._binds[5],
              ref: stmt._binds[7],
            });
          } else if (/UPDATE orders SET payment_status = 'unpaid'/i.test(sql) && order) {
            order.payment_status = 'unpaid';
          } else if (/UPDATE orders SET status = 'cancelled'/i.test(sql) && order) {
            order.status = 'cancelled';
          }
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
  };

  const checkoutFetch = vi.fn(async () =>
    checkoutResp || new Response(JSON.stringify({
      ok: true,
      provider: 'stripe',
      refundId: 're_test_1',
      chargeRef: 'pi_test_1',
      amountCents: 1600,
      status: 'succeeded',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  );

  return {
    env: {
      DB: db,
      CHECKOUT_API: { fetch: checkoutFetch },
      PAYMENT_WEBHOOK_SECRET: 'secret',
      TELEGRAM_BOT_TOKEN: 'tg_tok',
      TELEGRAM_CHAT_ID: '123',
      RESEND_API_KEY: 're_key',
    },
    db,
    checkoutFetch,
  };
}

const makeOrder = (over = {}) => ({
  id: 102,
  customer_name: 'Jeffery Garcia',
  email: 'jgarcia@example.com',
  language: 'en',
  total_cents: 1600,
  status: 'pending',
  payment_status: 'paid',
  payment_method: 'stripe',
  weekly_drop_id: 'drop_xmas_week2_2026',
  ...over,
});

const postRefund = (id, body) =>
  new Request(`https://x/api/orders/${id}/refund`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'cf-access-authenticated-user-email': 'jeff@muy-rico.com',
    },
    body: JSON.stringify(body),
  });

afterEach(() => vi.unstubAllGlobals());

describe('POST /api/orders/:id/refund', () => {
  it('issues a full Stripe refund, records audit + negative payment, cancels order, releases hold, and notifies', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal('fetch', fetchMock);
    const ord = makeOrder();
    const { env, db, checkoutFetch } = makeEnv({
      order: ord,
      payments: [{ id: 'pay_102', amount: 16, method: 'stripe', ref: 'pi_102' }],
    });

    const res = await worker.fetch(postRefund(102, { reason: 'requested_by_customer' }), env, {});
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({
      ok: true,
      remaining_refundable_cents: 0,
      refund: {
        provider: 'stripe',
        provider_refund_id: 're_test_1',
        amount_cents: 1600,
        is_full_refund: true,
        cancelled_order: true,
      },
    });
    expect(checkoutFetch).toHaveBeenCalledTimes(1);
    expect(ord.payment_status).toBe('unpaid');
    expect(ord.status).toBe('cancelled');
    expect(db.refunds).toHaveLength(1);
    expect(db.paymentRows.some((p) => p.amount === -16)).toBe(true);
    expect(db.queries.some((q) => /UPDATE weekly_drop_reservations SET status = 'expired'/i.test(q.sql))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('api.telegram.org'))).toBe(true);
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('api.resend.com'))).toBe(true);
  });

  it('issues a partial refund without cancelling or marking unpaid, and blocks over-refunding', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true })));
    const ord = makeOrder({ total_cents: 3200 });
    const { env } = makeEnv({
      order: ord,
      payments: [{ id: 'pay_1', amount: 32, method: 'stripe', ref: 'pi_32' }],
      checkoutResp: new Response(JSON.stringify({
        ok: true, provider: 'stripe', refundId: 're_part', chargeRef: 'pi_32', amountCents: 1000, status: 'succeeded',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });

    const r1 = await worker.fetch(postRefund(102, { amount_cents: 1000, cancel_order: false, send_email: false }), env, {});
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({
      ok: true,
      remaining_refundable_cents: 2200,
      refund: { is_full_refund: false, cancelled_order: false, amount_cents: 1000 },
    });
    expect(ord.payment_status).toBe('paid');
    expect(ord.status).toBe('pending');

    // Trying to refund $25 when only $22 remains must return 400
    const r2 = await worker.fetch(postRefund(102, { amount_cents: 2500 }), env, {});
    expect(r2.status).toBe(400);
  });

  it('rejects non-online methods and propagates provider failure without mutating D1', async () => {
    const { env: cashEnv } = makeEnv({
      order: makeOrder({ payment_method: 'cash' }),
      payments: [{ id: 'pay_c', amount: 16, method: 'cash', ref: null }],
    });
    expect((await worker.fetch(postRefund(102, {}), cashEnv, {})).status).toBe(400);

    const ord = makeOrder();
    const { env: failEnv, db } = makeEnv({
      order: ord,
      payments: [{ id: 'pay_s', amount: 16, method: 'stripe', ref: 'pi_fail' }],
      checkoutResp: new Response(JSON.stringify({ error: 'Charge already refunded' }), {
        status: 400, headers: { 'Content-Type': 'application/json' },
      }),
    });
    const rFail = await worker.fetch(postRefund(102, {}), failEnv, {});
    expect(rFail.status).toBe(400);
    expect(db.refunds).toHaveLength(0);
    expect(ord.payment_status).toBe('paid');
    expect(ord.status).toBe('pending');
  });

  it('returns refunds array on GET /api/orders/:id', async () => {
    const { env } = makeEnv({
      order: makeOrder(),
      existingRefunds: [{ id: 'ref_1', amount_cents: 500, provider: 'stripe', provider_refund_id: 're_1' }],
    });
    const res = await worker.fetch(
      new Request('https://x/api/orders/102', {
        headers: { 'cf-access-authenticated-user-email': 'jeff@muy-rico.com' },
      }),
      env,
      {}
    );
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.refunds).toHaveLength(1);
    expect(data.refunds[0].provider_refund_id).toBe('re_1');
  });
});
