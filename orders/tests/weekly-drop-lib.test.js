import { describe, it, expect } from 'vitest';
import {
  DEFAULT_PICKUP_SLOTS,
  DEFAULT_DELIVERY_ZONES,
  sanitizeFlavors,
  sanitizePacks,
  normalizeDropPayload,
  resolveDropTheme,
  computeDropAvailability,
  computeDropState,
  serializePublicDrop,
  serializeAdminDrop,
  selectPublicWeeklyDrops,
  findDeliveryZoneForZip,
  validateAndPriceWeeklyOrder,
  buildFacebookPostKit,
  isLikelyBotUserAgent,
  sanitizeWeeklyAnalyticsEvent,
  summarizeWeeklyDropAnalytics,
  createWeeklyDropPreviewToken,
  verifyWeeklyDropPreviewToken,
  checkDropVersionConflict,
} from '../workers/weekly-drop-lib.js';

const NOW = '2026-12-15T15:00:00.000Z';

function makeDrop(overrides = {}) {
  return {
    id: 'drop_dec14',
    title_en: 'Pan Dulce Week 1',
    title_es: 'Pan Dulce Semana 1',
    subtitle_en: 'Fresh Sunday batch',
    subtitle_es: 'Lote fresco del domingo',
    status: 'active',
    opens_at: '2026-12-14T13:00:00.000Z',
    closes_at: '2026-12-18T02:00:00.000Z',
    pickup_date: '2026-12-20',
    pickup_address_hint: 'Holland, MI (exact address emailed upon payment)',
    pickup_address_full: '144 Brynwood Ln, Holland, MI 49423',
    pickup_slots_json: JSON.stringify([
      { id: 'wave_1', label: '10:00 AM – 11:00 AM', max_orders: 2 },
      { id: 'wave_2', label: '11:00 AM – 12:00 PM', max_orders: 8 },
    ]),
    delivery_enabled: 1,
    delivery_window: '1:30 PM – 3:30 PM',
    delivery_max_orders: 2,
    delivery_zones_json: JSON.stringify(DEFAULT_DELIVERY_ZONES),
    meetup_enabled: 1,
    meetup_label: 'Grand Rapids Meetup Drop-Spot',
    meetup_location: 'Rivertown Crossings (Grandville)',
    meetup_window: '2:00 PM – 2:30 PM',
    meetup_fee_cents: 500,
    meetup_min_order_cents: 2000,
    meetup_max_orders: 2,
    ...overrides,
  };
}

const ITEMS = [
  {
    id: 'item_conchas',
    drop_id: 'drop_dec14',
    product_id: 'prod_conchas',
    name_en: 'Conchas (4-pack)',
    name_es: 'Conchas (paquete de 4)',
    price_cents: 1600,
    unit_label_en: '4-pack',
    unit_label_es: 'Paquete de 4',
    max_qty: 10,
    max_per_order: 4,
    sort_order: 0,
  },
  {
    id: 'item_bolillos',
    drop_id: 'drop_dec14',
    product_id: 'prod_bolillos',
    name_en: 'Bolillos (6-pack)',
    name_es: 'Bolillos (paquete de 6)',
    price_cents: 1000,
    unit_label_en: '6-pack',
    unit_label_es: 'Paquete de 6',
    max_qty: 8,
    max_per_order: 3,
    sort_order: 1,
  },
];

describe('weekly-drop-lib', () => {
  it('counts paid + unexpired holds, ignores expired/cancelled, and counts multi-item orders once per slot', () => {
    const drop = makeDrop();
    const reservations = [
      // Paid multi-item order #1 in wave_1 -> should count as 1 slot for wave_1
      { order_id: 1, item_id: 'item_conchas', qty: 2, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_1', status: 'paid', expires_at: '2026-12-15T14:00:00.000Z' },
      { order_id: 1, item_id: 'item_bolillos', qty: 1, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_1', status: 'paid', expires_at: '2026-12-15T14:00:00.000Z' },
      // Active hold order #2 in wave_1
      { order_id: 2, item_id: 'item_conchas', qty: 1, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_1', status: 'held', expires_at: '2026-12-15T15:10:00.000Z' },
      // Expired hold order #3 in wave_1 -> ignored
      { order_id: 3, item_id: 'item_conchas', qty: 5, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_1', status: 'held', expires_at: '2026-12-15T14:59:00.000Z' },
      // Cancelled order #4 -> ignored
      { order_id: 4, item_id: 'item_bolillos', qty: 4, fulfillment_type: 'delivery', fulfillment_slot_id: 'holland', status: 'cancelled', expires_at: '2026-12-15T16:00:00.000Z' },
    ];

    const avail = computeDropAvailability(drop, ITEMS, reservations, NOW);
    const conchas = avail.items.find((i) => i.id === 'item_conchas');
    const bolillos = avail.items.find((i) => i.id === 'item_bolillos');
    expect(conchas.sold_qty).toBe(2);
    expect(conchas.held_qty).toBe(1);
    expect(conchas.remaining_qty).toBe(7);
    expect(bolillos.remaining_qty).toBe(7);

    const wave1 = avail.pickup_slots.find((s) => s.id === 'wave_1');
    expect(wave1.reserved_orders).toBe(2);
    expect(wave1.remaining_slots).toBe(0);
    expect(avail.delivery_remaining).toBe(2);
  });

  it('computes coming_soon, live, sold_out, and closed states and never leaks pickup_address_full in public serialization', () => {
    const drop = makeDrop();
    const avail = computeDropAvailability(drop, ITEMS, [], NOW);
    expect(computeDropState(drop, avail, '2026-12-14T12:59:00.000Z')).toBe('coming_soon');
    expect(computeDropState(drop, avail, NOW)).toBe('live');
    expect(computeDropState(drop, avail, '2026-12-18T02:00:00.000Z')).toBe('closed');

    const soldOutAvail = computeDropAvailability(
      drop,
      ITEMS,
      [
        { order_id: 10, item_id: 'item_conchas', qty: 10, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_2', status: 'paid', expires_at: NOW },
        { order_id: 11, item_id: 'item_bolillos', qty: 8, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_2', status: 'paid', expires_at: NOW },
      ],
      NOW
    );
    expect(computeDropState(drop, soldOutAvail, NOW)).toBe('sold_out');

    const pub = serializePublicDrop(drop, avail, NOW);
    expect(pub.pickup_address_full).toBeUndefined();
    expect(pub.pickup_address_hint).toContain('Holland');
  });

  it('matches ZIP zones accurately for Holland, Zeeland/Hudsonville/Jenison, and Grand Rapids', () => {
    expect(findDeliveryZoneForZip(DEFAULT_DELIVERY_ZONES, '49423-1234')?.id).toBe('holland');
    expect(findDeliveryZoneForZip(DEFAULT_DELIVERY_ZONES, '49464')?.id).toBe('zeeland_lakeshore');
    expect(findDeliveryZoneForZip(DEFAULT_DELIVERY_ZONES, '49503')?.id).toBe('grand_rapids');
    expect(findDeliveryZoneForZip(DEFAULT_DELIVERY_ZONES, '90210')).toBeNull();
  });

  it('validates and prices pickup, GR meetup, and ZIP-based delivery orders server-side', () => {
    const drop = makeDrop();
    const avail = computeDropAvailability(drop, ITEMS, [], NOW);

    // 1. Pickup wave valid order
    const pRes = validateAndPriceWeeklyOrder({
      customer_name: 'Ana Lopez',
      email: 'ana@example.com',
      phone: '616-555-0100',
      items: [{ item_id: 'item_conchas', qty: 2 }],
      fulfillment_type: 'pickup',
      fulfillment_slot_id: 'wave_1',
      payment_method: 'stripe',
      language: 'es',
    }, drop, ITEMS, avail, NOW);
    expect(pRes.ok).toBe(true);
    expect(pRes.order.subtotal_cents).toBe(3200);
    expect(pRes.order.delivery_fee_cents).toBe(0);
    expect(pRes.order.total_cents).toBe(3200);
    expect(pRes.order.fulfillment_label).toContain('10:00 AM');

    // 2. GR Meetup enforces $20 min and adds $5 fee
    const mTooLow = validateAndPriceWeeklyOrder({
      customer_name: 'Carlos',
      email: 'carlos@example.com',
      phone: '616-555-0101',
      items: [{ item_id: 'item_bolillos', qty: 1 }], // $10 < $20 min
      fulfillment_type: 'meetup',
      payment_method: 'paypal',
    }, drop, ITEMS, avail, NOW);
    expect(mTooLow.ok).toBe(false);
    expect(mTooLow.error).toContain('$20.00');

    const mOk = validateAndPriceWeeklyOrder({
      customer_name: 'Carlos',
      email: 'carlos@example.com',
      phone: '616-555-0101',
      items: [{ item_id: 'item_bolillos', qty: 2 }], // $20
      fulfillment_type: 'meetup',
      payment_method: 'paypal',
    }, drop, ITEMS, avail, NOW);
    expect(mOk.ok).toBe(true);
    expect(mOk.order.delivery_fee_cents).toBe(500);
    expect(mOk.order.total_cents).toBe(2500);

    // 3. GR Door-to-door delivery enforces $40 min and adds $15 fee
    const dTooLow = validateAndPriceWeeklyOrder({
      customer_name: 'Maria',
      email: 'maria@example.com',
      phone: '616-555-0102',
      items: [{ item_id: 'item_conchas', qty: 2 }], // $32 < $40 min
      fulfillment_type: 'delivery',
      delivery_zip: '49503',
      delivery_address: '100 Monroe Center St NW',
      payment_method: 'stripe',
    }, drop, ITEMS, avail, NOW);
    expect(dTooLow.ok).toBe(false);
    expect(dTooLow.error).toContain('$40.00');

    const dOk = validateAndPriceWeeklyOrder({
      customer_name: 'Maria',
      email: 'maria@example.com',
      phone: '616-555-0102',
      items: [{ item_id: 'item_conchas', qty: 3 }], // $48 >= $40 min
      fulfillment_type: 'delivery',
      delivery_zip: '49503',
      delivery_address: '100 Monroe Center St NW',
      payment_method: 'stripe',
    }, drop, ITEMS, avail, NOW);
    expect(dOk.ok).toBe(true);
    expect(dOk.order.delivery_zone_name).toContain('Grand Rapids');
    expect(dOk.order.delivery_fee_cents).toBe(1500);
    expect(dOk.order.total_cents).toBe(6300);

    // 4. Rejects out-of-zone ZIP and per-order limit exceeded
    const badZip = validateAndPriceWeeklyOrder({
      customer_name: 'Maria',
      email: 'maria@example.com',
      phone: '616-555-0102',
      items: [{ item_id: 'item_conchas', qty: 3 }],
      fulfillment_type: 'delivery',
      delivery_zip: '49001',
      delivery_address: '999 Out St',
    }, drop, ITEMS, avail, NOW);
    expect(badZip.ok).toBe(false);

    const overCap = validateAndPriceWeeklyOrder({
      customer_name: 'Maria',
      email: 'maria@example.com',
      phone: '616-555-0102',
      items: [{ item_id: 'item_conchas', qty: 5 }],
      fulfillment_type: 'pickup',
      fulfillment_slot_id: 'wave_1',
    }, drop, ITEMS, avail, NOW);
    expect(overCap.ok).toBe(false);
  });

  it('normalizes drop payloads and generates Facebook Business Suite post kit with blank lines preserved', () => {
    const norm = normalizeDropPayload({
      title_en: 'Test Drop',
      opens_at: '2026-12-14T13:00:00Z',
      closes_at: '2026-12-18T02:00:00Z',
      pickup_date: '2026-12-20',
      pickup_slots: DEFAULT_PICKUP_SLOTS,
      items: [{ name_en: 'Conchas', price_cents: 1600, max_qty: 20, max_per_order: 4 }],
    });
    expect(norm.ok).toBe(true);
    expect(norm.drop.pickup_slots).toHaveLength(3);
    expect(norm.items).toHaveLength(1);

    const kit = buildFacebookPostKit(norm.drop, norm.items, 'en');
    expect(kit.firstComment).toBe('https://muy-rico.com/weekly');
    expect(kit.postText).toContain('Test Drop is LIVE!');
    expect(kit.postText).toContain('\n\n• Conchas — $16.00');
  });

  it('sanitizes item costing fields, strips private costs from public serialization, and preserves them in admin serialization', () => {
    const norm = normalizeDropPayload({
      title_en: 'Costed Drop',
      opens_at: '2026-12-14T13:00:00Z',
      closes_at: '2026-12-18T02:00:00Z',
      pickup_date: '2026-12-20',
      items: [
        {
          id: 'it_1',
          name_en: 'Cookie Pie',
          price_cents: 2000,
          max_qty: 6,
          max_per_order: 2,
          material_cost_cents: 640.4,
          packaging_cost_cents: -50,
          label_cost_cents: 10,
          overhead_cost_cents: 25,
          labor_minutes: -4,
          batch_yield: 0,
        },
      ],
    });
    expect(norm.ok).toBe(true);
    expect(norm.items[0]).toMatchObject({
      material_cost_cents: 640,
      packaging_cost_cents: 0,
      label_cost_cents: 10,
      overhead_cost_cents: 25,
      labor_minutes: 0,
      batch_yield: 1,
    });

    const drop = makeDrop();
    const avail = computeDropAvailability(drop, norm.items, [], NOW);
    const pub = serializePublicDrop(drop, avail, NOW);
    expect(pub.items[0].material_cost_cents).toBeUndefined();
    expect(pub.items[0].packaging_cost_cents).toBeUndefined();
    expect(pub.items[0].label_cost_cents).toBeUndefined();
    expect(pub.items[0].overhead_cost_cents).toBeUndefined();
    expect(pub.items[0].labor_minutes).toBeUndefined();
    expect(pub.items[0].batch_yield).toBeUndefined();

    const admin = serializeAdminDrop(drop, avail, NOW);
    expect(admin.items[0]).toMatchObject({
      material_cost_cents: 640,
      packaging_cost_cents: 0,
      label_cost_cents: 10,
      overhead_cost_cents: 25,
      labor_minutes: 0,
      batch_yield: 1,
    });
  });

  it('filters bot UAs, sanitizes analytics events, and summarizes funnel/source/device metrics', () => {
    expect(isLikelyBotUserAgent('facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)')).toBe(true);
    expect(isLikelyBotUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBe(false);

    const botCheck = sanitizeWeeklyAnalyticsEvent(
      { drop_id: 'drop_xmas', visitor_id: 'v_123456', event_type: 'page_view' },
      'facebookexternalhit/1.1'
    );
    expect(botCheck).toEqual({ ok: false, bot: true });

    const valid = sanitizeWeeklyAnalyticsEvent(
      {
        drop_id: 'drop_xmas',
        visitor_id: 'v_abc12345',
        event_type: 'add_to_cart',
        source: 'Marketplace',
        device: 'desktop',
        language: 'es',
        item_id: 'item_chow',
      },
      'Mozilla/5.0'
    );
    expect(valid.ok).toBe(true);
    expect(valid.event).toMatchObject({
      drop_id: 'drop_xmas',
      visitor_id: 'v_abc12345',
      event_type: 'add_to_cart',
      source: 'marketplace',
      device: 'desktop',
      language: 'es',
      item_id: 'item_chow',
    });

    const summary = summarizeWeeklyDropAnalytics(
      [
        { visitor_id: 'v1', event_type: 'page_view', source: 'facebook', device: 'mobile', item_id: null, created_at: '2026-12-15 10:00:00' },
        { visitor_id: 'v1', event_type: 'page_view', source: 'facebook', device: 'mobile', item_id: null, created_at: '2026-12-15 11:00:00' },
        { visitor_id: 'v1', event_type: 'add_to_cart', source: 'facebook', device: 'mobile', item_id: 'item_chow', created_at: '2026-12-15 11:01:00' },
        { visitor_id: 'v1', event_type: 'start_checkout', source: 'facebook', device: 'mobile', item_id: null, created_at: '2026-12-15 11:02:00' },
        { visitor_id: 'v2', event_type: 'page_view', source: 'marketplace', device: 'desktop', item_id: null, created_at: '2026-12-13 10:00:00' },
        { visitor_id: 'v2', event_type: 'add_to_cart', source: 'marketplace', device: 'desktop', item_id: 'item_chow', created_at: '2026-12-13 10:01:00' },
      ],
      [
        { id: 1, notes: '[Source: facebook] ring bell', status: 'pending', payment_status: 'paid' },
        { id: 2, notes: '[Source: marketplace]', status: 'cancelled', payment_status: 'paid' },
      ],
      '2026-12-15T12:00:00.000Z'
    );

    expect(summary.total_views).toBe(3);
    expect(summary.unique_visitors).toBe(2);
    expect(summary.views_24h).toBe(2);
    expect(summary.visitors_24h).toBe(1);
    expect(summary.added_to_cart).toBe(2);
    expect(summary.started_checkout).toBe(1);
    expect(summary.paid_orders).toBe(1);
    expect(summary.conversion_pct).toBe(50);
    expect(summary.by_device).toEqual({ mobile: 1, desktop: 1 });
    expect(summary.top_cart_items).toEqual([{ item_id: 'item_chow', adds: 2 }]);
    expect(summary.by_source).toEqual([
      { source: 'facebook', views: 2, visitors: 1, added_to_cart: 1, paid_orders: 1 },
      { source: 'marketplace', views: 1, visitors: 1, added_to_cart: 1, paid_orders: 0 },
    ]);

    for (const src of ['group', 'personal', 'story', 'email', 'google', 'in_person']) {
      const check = sanitizeWeeklyAnalyticsEvent({
        drop_id: 'drop_1',
        visitor_id: `v_${src}_1234`,
        event_type: 'page_view',
        source: src,
        device: 'mobile',
        language: 'en',
      }, 'Mozilla/5.0');
      expect(check.ok).toBe(true);
      expect(check.event.source).toBe(src);
    }

    const channelSummary = summarizeWeeklyDropAnalytics(
      [
        { visitor_id: 'vg1', event_type: 'page_view', source: 'group', device: 'mobile', item_id: null, created_at: '2026-12-15 10:00:00' },
        { visitor_id: 'vp1', event_type: 'page_view', source: 'personal', device: 'mobile', item_id: null, created_at: '2026-12-15 10:05:00' },
        { visitor_id: 'vs1', event_type: 'page_view', source: 'story', device: 'mobile', item_id: null, created_at: '2026-12-15 10:10:00' },
      ],
      [
        { id: 10, notes: '[Source: group] front porch', status: 'pending', payment_status: 'paid' },
        { id: 11, notes: '[Source: personal]', status: 'pending', payment_status: 'paid' },
      ],
      '2026-12-15T12:00:00.000Z'
    );
    expect(channelSummary.by_source).toEqual([
      { source: 'group', views: 1, visitors: 1, added_to_cart: 0, paid_orders: 1 },
      { source: 'personal', views: 1, visitors: 1, added_to_cart: 0, paid_orders: 1 },
      { source: 'story', views: 1, visitors: 1, added_to_cart: 0, paid_orders: 0 },
    ]);
  });

  it('selects multiple live sales sorted by soonest pickup/closing and filters expired flash sales once weekly drop stays live', () => {
    const weekly = {
      id: 'drop_xmas',
      state: 'live',
      pickup_date: '2026-12-20',
      closes_at: '2026-12-18T02:00:00.000Z',
    };
    const flashLive = {
      id: 'flash_cupcakes',
      state: 'live',
      pickup_date: '2026-12-15',
      closes_at: '2026-12-15T23:00:00.000Z',
    };
    const flashExpired = {
      id: 'flash_expired',
      state: 'closed',
      pickup_date: '2026-12-15',
      closes_at: '2026-12-15T14:00:00.000Z',
    };

    // Two live drops -> flash sale first (soonest pickup_date), both listed in active_drops
    const bothLive = selectPublicWeeklyDrops([weekly, flashLive]);
    expect(bothLive.drop?.id).toBe('flash_cupcakes');
    expect(bothLive.active_drops.map((d) => d.id)).toEqual(['flash_cupcakes', 'drop_xmas']);

    // Direct ?drop= link selects the requested drop cleanly
    const directed = selectPublicWeeklyDrops([weekly, flashLive], weekly);
    expect(directed.drop?.id).toBe('drop_xmas');
    expect(directed.active_drops.map((d) => d.id)).toEqual(['flash_cupcakes', 'drop_xmas']);

    // Expired flash sale leaves active_drops when weekly is still live
    const expiredFiltered = selectPublicWeeklyDrops([weekly, flashExpired]);
    expect(expiredFiltered.drop?.id).toBe('drop_xmas');
    expect(expiredFiltered.active_drops.map((d) => d.id)).toEqual(['drop_xmas']);

    // Direct ?drop= for an expired flash sale still displays it while keeping weekly live in active_drops
    const expiredDirected = selectPublicWeeklyDrops([weekly, flashExpired], flashExpired);
    expect(expiredDirected.drop?.id).toBe('flash_expired');
    expect(expiredDirected.active_drops.map((d) => d.id)).toEqual(['drop_xmas']);

    // Fallback when no active drops exist
    const closedFallback = { id: 'drop_prev', state: 'closed', pickup_date: '2026-12-13' };
    const noneActive = selectPublicWeeklyDrops([], null, closedFallback);
    expect(noneActive.drop?.id).toBe('drop_prev');
    expect(noneActive.active_drops).toEqual([]);
  });

  it('validates and resolves per-drop seasonal themes (explicit and auto)', () => {
    expect(resolveDropTheme({ theme: 'christmas', pickup_date: '2026-07-04', title_en: 'Summer' })).toBe('christmas');
    expect(resolveDropTheme({ theme: 'new_year', pickup_date: '2026-12-20', title_en: 'Holiday' })).toBe('new_year');
    expect(resolveDropTheme({ theme: 'default', pickup_date: '2026-12-23', title_en: 'Christmas Drop' })).toBe('default');

    expect(resolveDropTheme({ theme: 'auto', title_en: 'Holiday Bake Drop', pickup_date: '2026-12-20' })).toBe('christmas');
    expect(resolveDropTheme({ theme: 'auto', title_en: 'Weekly Bake Drop', pickup_date: '2026-12-23' })).toBe('christmas');
    expect(resolveDropTheme({ theme: 'auto', title_en: "New Year's Celebration", pickup_date: '2026-12-31' })).toBe('new_year');
    expect(resolveDropTheme({ theme: 'auto', title_en: 'Weekly Bake Drop', pickup_date: '2027-01-03' })).toBe('new_year');
    expect(resolveDropTheme({ theme: 'auto', title_en: 'Pan Dulce Week', pickup_date: '2027-02-14' })).toBe('default');

    const okNorm = normalizeDropPayload({
      title_en: 'NYE Drop',
      opens_at: '2026-12-28T13:00:00.000Z',
      closes_at: '2026-12-30T02:00:00.000Z',
      pickup_date: '2026-12-31',
      theme: 'new_year',
    });
    expect(okNorm.ok).toBe(true);
    expect(okNorm.drop.theme).toBe('new_year');

    const badNorm = normalizeDropPayload({
      title_en: 'Bad Theme',
      opens_at: '2026-12-28T13:00:00.000Z',
      closes_at: '2026-12-30T02:00:00.000Z',
      pickup_date: '2026-12-31',
      theme: 'spooky',
    });
    expect(badNorm.ok).toBe(false);

    const drop = makeDrop({ theme: 'christmas', pickup_date: '2026-12-20' });
    const avail = computeDropAvailability(drop, [], [], NOW);
    const pub = serializePublicDrop(drop, avail, NOW);
    expect(pub.theme).toBe('christmas');
    expect(pub.resolved_theme).toBe('christmas');
  });
});

const COOKIE_BOX_FLAVORS = [
  { id: 's_mores', name_en: "S'mores", name_es: "S'mores", color: '#C98F5E', monogram: 'SM', cost_cents: 65 },
  { id: 'chocolate_chip', name_en: 'Chocolate Chip', name_es: 'Galleta de Chispas', color: '#B5793B', monogram: 'CC', cost_cents: 55 },
  { id: 'oreo_style', name_en: 'Oreo-style', name_es: 'Estilo Oreo', color: '#2B2B35', monogram: 'OR', cost_cents: 60 },
  { id: 'cookies_and_cream', name_en: 'Cookies and Cream', name_es: 'Galletas y Crema', color: '#D9CDB8', monogram: 'C&C', cost_cents: 60 },
  { id: 'death_by_chocolate', name_en: 'Death by Chocolate', name_es: 'Muerte de Chocolate', color: '#4A2C1A', monogram: 'DBC', cost_cents: 70 },
  { id: 'peanut_butter_cup', name_en: 'Peanut Butter Cup', name_es: 'Taza de Mantequilla de Maní', color: '#C88A2E', monogram: 'PBC', cost_cents: 75 },
];

const CINNAMON_PACKS = [
  { id: 'p4', label_en: 'Pack of 4', label_es: 'Paquete de 4', qty: 4, price_cents: 1600 },
  { id: 'p6', label_en: 'Pack of 6', label_es: 'Paquete de 6', qty: 6, price_cents: 2200 },
  { id: 'dozen', label_en: 'Dozen', label_es: 'Docena', qty: 12, price_cents: 4000 },
];

describe('cookie box item config & serialization', () => {
  it('passes through cookie_box item config and sanitizes flavors/packs', () => {
    const norm = normalizeDropPayload({
      title_en: 'Build Your Cookie Box',
      opens_at: '2026-12-21T13:00:00.000Z',
      closes_at: '2026-12-23T02:00:00.000Z',
      pickup_date: '2026-12-23',
      items: [
        {
          id: 'box_4',
          name_en: 'Cookie Set of 4',
          price_cents: 1600,
          item_type: 'cookie_box',
          box_size: 4,
          flavors: [{ id: 's_mores', name_en: "S'mores", name_es: "S'mores", color: '#C98F5E', monogram: 'SM', cost_cents: 65 }],
          max_qty: 24,
          max_per_order: 3,
        },
        {
          id: 'cinn',
          name_en: 'Cinnamon Rolls',
          name_es: 'Rollo de Canela',
          price_cents: 400,
          packs: CINNAMON_PACKS,
          max_qty: 24,
          max_per_order: 3,
        },
      ],
    });
    expect(norm.ok).toBe(true);
    expect(norm.items[0].item_type).toBe('cookie_box');
    expect(norm.items[0].box_size).toBe(4);
    expect(JSON.parse(norm.items[0].flavors_json)[0]).toMatchObject({
      id: 's_mores',
      name_en: "S'mores",
      color: '#C98F5E',
      monogram: 'SM',
      cost_cents: 65,
    });
    expect(norm.items[0].packs_json).toBeNull();
    expect(norm.items[1].item_type).toBe('standard');
    expect(norm.items[1].box_size).toBeNull();
    expect(JSON.parse(norm.items[1].packs_json)).toHaveLength(3);
  });

  it('defaults item_type to standard, drops invalid flavors, and enforces color/monogram/cap rules', () => {
    const manyFlavors = Array.from({ length: 15 }, (_, idx) => ({
      id: `f_${idx}`,
      name_en: `Flavor ${idx}`,
      color: idx === 0 ? 'not-hex' : '#12AB34',
      monogram: 'ABCDEF',
      cost_cents: -10,
    }));
    const cleaned = sanitizeFlavors([
      { id: '', name_en: 'Missing id' },
      { id: 'x', name_en: '' },
      null,
      'str',
      ...manyFlavors,
    ]);
    expect(cleaned).toHaveLength(12);
    expect(cleaned[0]).toMatchObject({
      id: 'f_0',
      name_es: 'Flavor 0',
      color: '',
      monogram: 'ABCD',
      image_url: null,
      cost_cents: 0,
    });
    expect(cleaned[1].color).toBe('#12AB34');
    expect(sanitizeFlavors('not-json')).toEqual([]);
  });

  it('sanitizes packs: requires label + positive qty/price and caps at 6', () => {
    const packs = sanitizePacks([
      { id: 'p4', label_en: 'Pack of 4', label_es: 'Paquete de 4', qty: 4, price_cents: 1600 },
      { id: 'x', label_en: 'Bad qty', qty: 0, price_cents: 500 },
      { id: 'y', label_en: 'Bad price', qty: 2, price_cents: -5 },
      { id: 'z', qty: 2, price_cents: 500 },
      ...Array.from({ length: 8 }, (_, i) => ({ id: `ok_${i}`, label_en: `Pack ${i}`, qty: i + 1, price_cents: 100 * (i + 1) })),
    ]);
    expect(packs).toHaveLength(6);
    expect(packs[0]).toEqual({ id: 'p4', label_en: 'Pack of 4', label_es: 'Paquete de 4', qty: 4, price_cents: 1600 });
  });

  it('public serialization exposes flavors/packs and strips per-flavor cost_cents while admin keeps raw costs', () => {
    const drop = makeDrop({ id: 'drop_box' });
    const boxItem = {
      id: 'b1',
      drop_id: 'drop_box',
      name_en: 'Cookie Set of 4',
      name_es: 'Set de 4 Galletas',
      item_type: 'cookie_box',
      box_size: 4,
      price_cents: 1600,
      max_qty: 24,
      max_per_order: 3,
      material_cost_cents: 300,
      flavors_json: JSON.stringify(COOKIE_BOX_FLAVORS),
      packs_json: null,
    };
    const packItem = {
      id: 'c1',
      drop_id: 'drop_box',
      name_en: 'Cinnamon Rolls',
      name_es: 'Rollo de Canela',
      item_type: 'standard',
      box_size: null,
      price_cents: 400,
      max_qty: 24,
      max_per_order: 3,
      flavors_json: null,
      packs_json: JSON.stringify(CINNAMON_PACKS),
    };
    const avail = computeDropAvailability(drop, [boxItem, packItem], [], NOW);
    const pub = serializePublicDrop(drop, avail, NOW);
    const serialized = JSON.stringify(pub);

    expect(pub.items[0].item_type).toBe('cookie_box');
    expect(pub.items[0].box_size).toBe(4);
    expect(pub.items[0].flavors).toHaveLength(6);
    expect(pub.items[0].flavors[0]).not.toHaveProperty('cost_cents');
    expect(pub.items[0].packs).toEqual([]);
    expect(pub.items[1].packs).toHaveLength(3);
    expect(serialized).not.toContain('cost_cents');
    expect(serialized).not.toContain('material_cost_cents');
    expect(serialized).not.toContain('flavors_json');
    expect(serialized).not.toContain('packs_json');

    const admin = serializeAdminDrop(drop, avail, NOW);
    expect(JSON.parse(admin.items[0].flavors_json)[0].cost_cents).toBe(65);
  });
});

describe('validateAndPriceWeeklyOrder — cookie boxes & packs', () => {
  const drop = makeDrop({ id: 'drop_box_test' });
  const box4 = {
    id: 'box_4',
    drop_id: 'drop_box_test',
    product_id: null,
    name_en: 'Cookie Set of 4',
    name_es: 'Set de 4 Galletas',
    item_type: 'cookie_box',
    box_size: 4,
    price_cents: 1600,
    max_qty: 24,
    max_per_order: 3,
    flavors_json: JSON.stringify(COOKIE_BOX_FLAVORS),
    packs_json: null,
  };
  const cinnamon = {
    id: 'cinn',
    drop_id: 'drop_box_test',
    product_id: 'prod_mrwvp8n0',
    name_en: 'Cinnamon Rolls',
    name_es: 'Rollo de Canela',
    item_type: 'standard',
    box_size: null,
    price_cents: 400,
    max_qty: 24,
    max_per_order: 3,
    flavors_json: null,
    packs_json: JSON.stringify(CINNAMON_PACKS),
  };
  const baseBody = {
    customer_name: 'Ana Lopez',
    email: 'ana@example.com',
    phone: '616-555-0100',
    fulfillment_type: 'pickup',
    fulfillment_slot_id: 'wave_1',
    payment_method: 'stripe',
  };

  it('prices two independent boxes with different mixes as two qty-1 lines with EN+ES flavor names', () => {
    const avail = computeDropAvailability(drop, [box4, cinnamon], [], NOW);
    const res = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [
        { item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 2 }, { flavor_id: 'chocolate_chip', qty: 2 }] },
        { item_id: 'box_4', flavors: [{ flavor_id: 'peanut_butter_cup', qty: 4 }] },
      ],
    }, drop, [box4, cinnamon], avail, NOW);
    expect(res.ok).toBe(true);
    expect(res.order.subtotal_cents).toBe(3200);
    expect(res.order.items).toHaveLength(2);
    expect(res.order.items[0].qty).toBe(1);
    expect(res.order.items[0].price).toBe(16);
    expect(res.order.items[0].flavors).toEqual([
      { flavor_id: 's_mores', name_en: "S'mores", name_es: "S'mores", qty: 2 },
      { flavor_id: 'chocolate_chip', name_en: 'Chocolate Chip', name_es: 'Galleta de Chispas', qty: 2 },
    ]);
    expect(res.order.items[1].qty).toBe(1);
    expect(res.reservations).toEqual([{ item_id: 'box_4', qty: 1 }, { item_id: 'box_4', qty: 1 }]);
  });

  it('keeps two boxes with IDENTICAL flavor mixes as two separate qty-1 lines', () => {
    const avail = computeDropAvailability(drop, [box4], [], NOW);
    const res = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [
        { item_id: 'box_4', flavors: [{ flavor_id: 'chocolate_chip', qty: 4 }] },
        { item_id: 'box_4', flavors: [{ flavor_id: 'chocolate_chip', qty: 4 }] },
      ],
    }, drop, [box4], avail, NOW);
    expect(res.ok).toBe(true);
    expect(res.order.items).toHaveLength(2);
    expect(res.order.items[0].qty).toBe(1);
    expect(res.order.items[1].qty).toBe(1);
    expect(res.order.subtotal_cents).toBe(3200);
  });

  it('rejects wrong flavor sum, unknown flavor_id, qty > 1, and fractional/zero flavor qty', () => {
    const avail = computeDropAvailability(drop, [box4], [], NOW);
    const badSum = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 3 }] }],
    }, drop, [box4], avail, NOW);
    expect(badSum).toEqual({ ok: false, status: 400, error: 'Each cookie box must contain exactly 4 cookies' });

    const unknownFlavor = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'box_4', flavors: [{ flavor_id: 'matcha', qty: 4 }] }],
    }, drop, [box4], avail, NOW);
    expect(unknownFlavor).toEqual({ ok: false, status: 400, error: 'Unknown flavor for Cookie Set of 4: matcha' });

    const badQty = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'box_4', qty: 2, flavors: [{ flavor_id: 's_mores', qty: 4 }] }],
    }, drop, [box4], avail, NOW);
    expect(badQty).toEqual({ ok: false, status: 400, error: 'Order each cookie box separately — one box per line' });

    const fractional = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 1.5 }, { flavor_id: 'oreo_style', qty: 2.5 }] }],
    }, drop, [box4], avail, NOW);
    expect(fractional).toEqual({ ok: false, status: 400, error: 'Each cookie box must contain exactly 4 cookies' });

    const zeroFlavor = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 0 }, { flavor_id: 'oreo_style', qty: 4 }] }],
    }, drop, [box4], avail, NOW);
    expect(zeroFlavor).toEqual({ ok: false, status: 400, error: 'Each cookie box must contain exactly 4 cookies' });
  });

  it('enforces max_per_order and remaining_qty across multiple box entries', () => {
    const avail = computeDropAvailability(drop, [box4], [], NOW);
    const overOrder = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: Array.from({ length: 4 }, () => ({ item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 4 }] })),
    }, drop, [box4], avail, NOW);
    expect(overOrder).toEqual({ ok: false, status: 400, error: 'Limit 3 per order for Cookie Set of 4' });

    const tightAvail = computeDropAvailability(
      drop,
      [box4],
      [{ order_id: 99, item_id: 'box_4', qty: 23, fulfillment_type: 'pickup', fulfillment_slot_id: 'wave_2', status: 'paid', expires_at: NOW }],
      NOW
    );
    const overRemaining = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [
        { item_id: 'box_4', flavors: [{ flavor_id: 's_mores', qty: 4 }] },
        { item_id: 'box_4', flavors: [{ flavor_id: 'oreo_style', qty: 4 }] },
      ],
    }, drop, [box4], tightAvail, NOW);
    expect(overRemaining).toEqual({ ok: false, status: 409, error: 'Only 1 left of Cookie Set of 4' });
  });

  it('prices pack lines from server config, flattens EN/ES names, enforces cumulative cap, and rejects bad pack_id', () => {
    const avail = computeDropAvailability(drop, [cinnamon], [], NOW);
    const okPack = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'cinn', pack_id: 'p6', qty: 2, price: 0.01 }],
    }, drop, [cinnamon], avail, NOW);
    expect(okPack.ok).toBe(true);
    expect(okPack.order.subtotal_cents).toBe(4400);
    expect(okPack.order.items[0]).toMatchObject({
      name: 'Cinnamon Rolls (Pack of 6)',
      name_en: 'Cinnamon Rolls (Pack of 6)',
      name_es: 'Rollo de Canela (Paquete de 6)',
      qty: 2,
      price: 22,
    });

    const overPackCap = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [
        { item_id: 'cinn', pack_id: 'p4', qty: 2 },
        { item_id: 'cinn', pack_id: 'dozen', qty: 2 },
      ],
    }, drop, [cinnamon], avail, NOW);
    expect(overPackCap).toEqual({ ok: false, status: 400, error: 'Limit 3 per order for Cinnamon Rolls' });

    const missingPack = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'cinn', qty: 1 }],
    }, drop, [cinnamon], avail, NOW);
    expect(missingPack).toEqual({ ok: false, status: 400, error: 'Choose a pack for Cinnamon Rolls' });

    const unknownPack = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [{ item_id: 'cinn', pack_id: 'p99', qty: 1 }],
    }, drop, [cinnamon], avail, NOW);
    expect(unknownPack).toEqual({ ok: false, status: 400, error: 'Unknown pack for Cinnamon Rolls: p99' });
  });

  it('still merges duplicate standard item_ids (regression)', () => {
    const avail = computeDropAvailability(drop, ITEMS, [], NOW);
    const res = validateAndPriceWeeklyOrder({
      ...baseBody,
      items: [
        { item_id: 'item_conchas', qty: 1 },
        { item_id: 'item_conchas', qty: 2 },
      ],
    }, drop, ITEMS, avail, NOW);
    expect(res.ok).toBe(true);
    expect(res.order.items).toHaveLength(1);
    expect(res.order.items[0].qty).toBe(3);
    expect(res.order.subtotal_cents).toBe(4800);
  });
});

describe('weekly drop hero_image_url', () => {
  const heroBaseBody = {
    title_en: 'Hero Week',
    status: 'active',
    opens_at: '2026-12-21T13:00:00.000Z',
    closes_at: '2026-12-23T02:00:00.000Z',
    pickup_date: '2026-12-23',
  };

  it('normalizes hero_image_url: trims, nulls empty, preserves existing when omitted', () => {
    const a = normalizeDropPayload({ ...heroBaseBody, hero_image_url: '  https://pub-x.r2.dev/products/a.jpg  ' }, null);
    expect(a.ok).toBe(true);
    expect(a.drop.hero_image_url).toBe('https://pub-x.r2.dev/products/a.jpg');

    const b = normalizeDropPayload({ ...heroBaseBody, hero_image_url: '   ' }, null);
    expect(b.ok).toBe(true);
    expect(b.drop.hero_image_url).toBeNull();

    const existing = { id: 'drop_x', hero_image_url: 'https://pub-x.r2.dev/products/keep.jpg' };
    const c = normalizeDropPayload({ ...heroBaseBody }, existing);
    expect(c.ok).toBe(true);
    expect(c.drop.hero_image_url).toBe('https://pub-x.r2.dev/products/keep.jpg');
  });

  it('rejects non-URL hero_image_url schemes', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'ftp://x/y.jpg']) {
      const res = normalizeDropPayload({ ...heroBaseBody, hero_image_url: bad }, null);
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/hero_image_url/);
    }
  });

  it('accepts root-relative upload paths', () => {
    const res = normalizeDropPayload({ ...heroBaseBody, hero_image_url: '/api/uploads/products/a.jpg' }, null);
    expect(res.ok).toBe(true);
    expect(res.drop.hero_image_url).toBe('/api/uploads/products/a.jpg');
  });

  it('public serialization exposes hero_image_url (null when unset)', () => {
    const drop = makeDrop({ hero_image_url: 'https://pub-x.r2.dev/products/a.jpg' });
    const pub = serializePublicDrop(drop, computeDropAvailability(drop, ITEMS, [], NOW), NOW);
    expect(pub.hero_image_url).toBe('https://pub-x.r2.dev/products/a.jpg');

    const plain = makeDrop();
    const pubNull = serializePublicDrop(plain, computeDropAvailability(plain, ITEMS, [], NOW), NOW);
    expect(pubNull.hero_image_url).toBeNull();
  });
});

describe('draft preview tokens and optimistic concurrency conflict checks', () => {
  const SECRET = 'unit-test-preview-signing-secret-123';

  it('signs and verifies a scoped preview token for the matching dropId', async () => {
    const nowMs = Date.parse('2026-12-21T15:00:00.000Z');
    const { token, expires_at } = await createWeeklyDropPreviewToken('drop_nye_2027', SECRET, nowMs, 60 * 60 * 1000);
    expect(expires_at).toBe('2026-12-21T16:00:00.000Z');
    expect(await verifyWeeklyDropPreviewToken(token, 'drop_nye_2027', SECRET, nowMs + 1000)).toBe(true);
    // Rejects wrong drop, wrong secret, tampered token, expired token
    expect(await verifyWeeklyDropPreviewToken(token, 'drop_xmas_week2_2026', SECRET, nowMs + 1000)).toBe(false);
    expect(await verifyWeeklyDropPreviewToken(token, 'drop_nye_2027', 'other-secret', nowMs + 1000)).toBe(false);
    expect(await verifyWeeklyDropPreviewToken(token + 'x', 'drop_nye_2027', SECRET, nowMs + 1000)).toBe(false);
    expect(await verifyWeeklyDropPreviewToken(token, 'drop_nye_2027', SECRET, nowMs + 60 * 60 * 1000 + 1)).toBe(false);
  });

  it('serializes draft preview drops with requested previewState and still strips private costs', () => {
    const draftDrop = makeDrop({ status: 'draft', id: 'drop_draft_1' });
    const itemsWithCosts = [{
      ...ITEMS[0],
      material_cost_cents: 250,
      packaging_cost_cents: 50,
      flavors_json: JSON.stringify([{ id: 'cc', name_en: 'Chip', cost_cents: 80 }]),
    }];
    const avail = computeDropAvailability(draftDrop, itemsWithCosts, [], NOW);
    const prevLive = serializePublicDrop(draftDrop, avail, NOW, { preview: true, previewState: 'live' });
    expect(prevLive.is_preview).toBe(true);
    expect(prevLive.state).toBe('live');
    expect(prevLive.items[0].material_cost_cents).toBeUndefined();
    expect(prevLive.items[0].flavors[0].cost_cents).toBeUndefined();

    const prevSoon = serializePublicDrop(draftDrop, avail, NOW, { preview: true, previewState: 'coming_soon' });
    expect(prevSoon.state).toBe('coming_soon');
  });

  it('detects updated_at version conflicts accurately', () => {
    expect(checkDropVersionConflict('2026-12-21 14:00:00', undefined)).toEqual({ conflict: false });
    expect(checkDropVersionConflict('2026-12-21 14:00:00', '')).toEqual({ conflict: false });
    expect(checkDropVersionConflict('2026-12-21 14:00:00', '2026-12-21 14:00:00')).toEqual({ conflict: false });
    expect(checkDropVersionConflict('2026-12-21 14:05:00', '2026-12-21 14:00:00')).toEqual({
      conflict: true,
      server_updated_at: '2026-12-21 14:05:00',
    });
  });

  it('keeps items null on status-only PATCH payloads so existing items are never wiped', () => {
    const existing = makeDrop({ status: 'draft', updated_at: '2026-12-21 14:00:00' });
    const norm = normalizeDropPayload({ status: 'active' }, existing);
    expect(norm.ok).toBe(true);
    expect(norm.drop.status).toBe('active');
    expect(norm.items).toBeNull();
  });

  it('preserves per-flavor EN/ES descriptions in sanitizeFlavors and public serialization', () => {
    const flavors = sanitizeFlavors([{
      id: 'chocolate_chip',
      name_en: 'Chocolate Chip Coqui',
      name_es: 'Chocolate Chip Coquí',
      description_en: 'The OG of cookies. Chocolate chip comfort with a touch of sea salt.',
      description_es: 'La OG de las galletas. Consuelo de chispas de chocolate con un toque de sal marina.',
      color: '#B5793B',
      monogram: 'CC',
      cost_cents: 65,
    }]);
    expect(flavors[0].description_en).toBe('The OG of cookies. Chocolate chip comfort with a touch of sea salt.');
    expect(flavors[0].description_es).toBe('La OG de las galletas. Consuelo de chispas de chocolate con un toque de sal marina.');

    const drop = makeDrop();
    const item = { ...ITEMS[0], item_type: 'cookie_box', box_size: 4, flavors_json: JSON.stringify(flavors) };
    const pub = serializePublicDrop(drop, computeDropAvailability(drop, [item], [], NOW), NOW);
    expect(pub.items[0].flavors[0].description_en).toBe('The OG of cookies. Chocolate chip comfort with a touch of sea salt.');
    expect(pub.items[0].flavors[0].cost_cents).toBeUndefined();
  });
});
