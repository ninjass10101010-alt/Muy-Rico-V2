// Pure helpers for Weekly Sale & Rotating Drop storefront, availability, pricing, and Facebook kit.

export const ALLOWED_STOREFRONT_MODES = ['weekly_only', 'both', 'full_menu'];
export const ALLOWED_DROP_STATUSES = ['draft', 'active', 'closed', 'archived'];
export const ALLOWED_DROP_THEMES = ['auto', 'default', 'christmas', 'new_year'];
export const ALLOWED_PREVIEW_STATES = ['live', 'coming_soon', 'closed'];
export const ALLOWED_FULFILLMENT_TYPES = ['pickup', 'meetup', 'delivery'];

function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(str) {
  const padded = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function constantTimeEqualBytes(a, b) {
  if (!(a instanceof Uint8Array) || !(b instanceof Uint8Array) || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

export async function createWeeklyDropPreviewToken(
  dropId,
  secret,
  nowMs = Date.now(),
  ttlMs = 24 * 60 * 60 * 1000
) {
  const cleanId = String(dropId || '').trim();
  const cleanSecret = String(secret || '').trim();
  if (!cleanId || !cleanSecret) {
    throw new Error('Missing dropId or preview signing secret');
  }
  const expMs = nowMs + Math.max(60_000, ttlMs);
  const payloadBytes = new TextEncoder().encode(JSON.stringify({ d: cleanId, exp: expMs }));
  const payloadB64 = bytesToBase64Url(payloadBytes);
  const key = await importHmacKey(cleanSecret);
  const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64));
  const sigB64 = bytesToBase64Url(new Uint8Array(sigBuf));
  return {
    token: `${payloadB64}.${sigB64}`,
    expires_at: new Date(expMs).toISOString(),
  };
}

export async function verifyWeeklyDropPreviewToken(
  token,
  expectedDropId,
  secret,
  nowMs = Date.now()
) {
  try {
    const raw = String(token || '').trim();
    const cleanExpected = String(expectedDropId || '').trim();
    const cleanSecret = String(secret || '').trim();
    if (!raw || !cleanExpected || !cleanSecret) return false;
    const parts = raw.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sigB64] = parts;
    if (!payloadB64 || !sigB64) return false;

    const key = await importHmacKey(cleanSecret);
    const expectedSig = new Uint8Array(
      await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payloadB64))
    );
    const providedSig = base64UrlToBytes(sigB64);
    if (!constantTimeEqualBytes(expectedSig, providedSig)) return false;

    const payload = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadB64)));
    if (!payload || payload.d !== cleanExpected) return false;
    const expMs = Number(payload.exp);
    if (!Number.isFinite(expMs) || expMs <= nowMs) return false;
    return true;
  } catch {
    return false;
  }
}

export function checkDropVersionConflict(existingUpdatedAt, expectedUpdatedAt) {
  if (expectedUpdatedAt === undefined || expectedUpdatedAt === null || expectedUpdatedAt === '') {
    return { conflict: false };
  }
  const expected = String(expectedUpdatedAt).trim();
  const actual = String(existingUpdatedAt || '').trim();
  if (!expected || expected === actual) {
    return { conflict: false };
  }
  return {
    conflict: true,
    server_updated_at: actual,
  };
}

export function resolveDropTheme(drop) {
  if (!drop) return 'default';
  const explicit = String(drop.theme || 'auto').trim().toLowerCase();
  if (explicit === 'default' || explicit === 'christmas' || explicit === 'new_year') {
    return explicit;
  }
  const titles = `${drop.title_en || ''} ${drop.title_es || ''}`;
  if (/new\s*year|año\s*nuevo|ano\s*nuevo|\bnye\b|\b2027\b/i.test(titles)) {
    return 'new_year';
  }
  if (/christmas|holiday|navideñ|navidad/i.test(titles)) {
    return 'christmas';
  }
  const pm = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(drop.pickup_date || '').trim());
  if (pm) {
    const mm = Number(pm[1]);
    const dd = Number(pm[2]);
    if ((mm === 12 && dd >= 28) || (mm === 1 && dd <= 7)) return 'new_year';
    if (mm === 12 && dd >= 10 && dd <= 27) return 'christmas';
  }
  return 'default';
}

export const DEFAULT_PICKUP_SLOTS = [
  { id: 'wave_1', label: '10:00 AM – 11:00 AM', max_orders: 8 },
  { id: 'wave_2', label: '11:00 AM – 12:00 PM', max_orders: 8 },
  { id: 'wave_3', label: '12:00 PM – 1:00 PM', max_orders: 8 },
];

export const DEFAULT_DELIVERY_ZONES = [
  {
    id: 'holland',
    name: 'Holland',
    zips: ['49423', '49424'],
    fee_cents: 500,
    min_order_cents: 1500,
  },
  {
    id: 'zeeland_lakeshore',
    name: 'Zeeland / Hudsonville / Jenison',
    zips: ['49464', '49426', '49428'],
    fee_cents: 800,
    min_order_cents: 2500,
  },
  {
    id: 'grand_rapids',
    name: 'Grand Rapids / Grandville / Wyoming',
    zips: [
      '49418',
      '49503', '49504', '49505', '49506', '49507', '49508', '49509',
      '49512', '49519', '49525', '49544', '49546', '49548',
    ],
    fee_cents: 1500,
    min_order_cents: 4000,
  },
];

export const DEFAULT_MEETUP_CONFIG = {
  meetup_enabled: true,
  meetup_label: 'Grand Rapids Meetup Drop-Spot',
  meetup_location: 'Rivertown Crossings (Grandville) — exact spot sent Sunday morning',
  meetup_window: '2:00 PM – 2:30 PM',
  meetup_fee_cents: 500,
  meetup_min_order_cents: 2000,
  meetup_max_orders: 12,
};

export function normalizeZip(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 5) return '';
  return digits.slice(0, 5);
}

export function parseJsonArray(raw, fallback = []) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'string') return fallback;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

export function findDeliveryZoneForZip(zones, rawZip) {
  const zip = normalizeZip(rawZip);
  if (!zip) return null;
  const list = Array.isArray(zones) ? zones : [];
  for (const z of list) {
    const zips = Array.isArray(z?.zips) ? z.zips.map(normalizeZip).filter(Boolean) : [];
    if (zips.includes(zip)) return z;
  }
  return null;
}

function toIsoUtc(raw, fieldName) {
  const s = String(raw ?? '').trim();
  if (!s) throw new Error(`Missing required field: ${fieldName}`);
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`Invalid date/time for ${fieldName}`);
  return d.toISOString();
}

function sanitizeSlots(rawSlots) {
  const arr = parseJsonArray(rawSlots, DEFAULT_PICKUP_SLOTS);
  const out = [];
  arr.forEach((s, idx) => {
    if (!s || typeof s !== 'object') return;
    const label = String(s.label || '').trim();
    if (!label) return;
    const id = String(s.id || `wave_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '') || `wave_${idx + 1}`;
    const maxOrders = Math.max(1, Math.min(200, Math.round(Number(s.max_orders) || 8)));
    out.push({ id, label, max_orders: maxOrders });
  });
  return out.length ? out : DEFAULT_PICKUP_SLOTS.map((s) => ({ ...s }));
}

function sanitizeZones(rawZones) {
  const arr = parseJsonArray(rawZones, DEFAULT_DELIVERY_ZONES);
  const out = [];
  arr.forEach((z, idx) => {
    if (!z || typeof z !== 'object') return;
    const name = String(z.name || '').trim();
    const rawZips = Array.isArray(z.zips)
      ? z.zips
      : String(z.zips || '').split(/[\s,;]+/);
    const zips = Array.from(new Set(rawZips.map(normalizeZip).filter(Boolean)));
    if (!name || !zips.length) return;
    const id = String(z.id || `zone_${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '') || `zone_${idx + 1}`;
    const feeCents = Math.max(0, Math.round(Number(z.fee_cents) || 0));
    const minOrderCents = Math.max(0, Math.round(Number(z.min_order_cents) || 0));
    out.push({ id, name, zips, fee_cents: feeCents, min_order_cents: minOrderCents });
  });
  return out;
}

export function sanitizeFlavors(raw) {
  const arr = parseJsonArray(raw, []);
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const entry of arr) {
    if (out.length >= 12) break;
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.id || '').trim();
    const nameEn = String(entry.name_en || '').trim();
    if (!id || !nameEn) continue;
    const nameEs = entry.name_es ? String(entry.name_es).trim() : nameEn;
    const rawColor = String(entry.color || '').trim();
    const color = /^#[0-9a-fA-F]{6}$/.test(rawColor) ? rawColor : '';
    const monogram = String(entry.monogram || '').trim().slice(0, 4);
    const imageUrl = entry.image_url ? String(entry.image_url).trim() : null;
    const descriptionEn = entry.description_en ? String(entry.description_en).trim() : '';
    const descriptionEs = entry.description_es ? String(entry.description_es).trim() : descriptionEn;
    const costCents = Math.max(0, Math.round(Number(entry.cost_cents) || 0));
    out.push({
      id,
      name_en: nameEn,
      name_es: nameEs || nameEn,
      color,
      monogram,
      image_url: imageUrl || null,
      ...(descriptionEn ? { description_en: descriptionEn } : {}),
      ...(descriptionEs ? { description_es: descriptionEs } : {}),
      cost_cents: costCents,
    });
  }
  return out;
}

export function sanitizePacks(raw) {
  const arr = parseJsonArray(raw, []);
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const entry of arr) {
    if (out.length >= 6) break;
    if (!entry || typeof entry !== 'object') continue;
    const id = String(entry.id || '').trim();
    const labelEn = String(entry.label_en || '').trim();
    if (!id || !labelEn) continue;
    const labelEs = entry.label_es ? String(entry.label_es).trim() : labelEn;
    const rawQty = Number(entry.qty);
    const rawPrice = Number(entry.price_cents);
    if (!Number.isFinite(rawQty) || Math.round(rawQty) < 1) continue;
    if (!Number.isFinite(rawPrice) || Math.round(rawPrice) <= 0) continue;
    out.push({
      id,
      label_en: labelEn,
      label_es: labelEs || labelEn,
      qty: Math.round(rawQty),
      price_cents: Math.round(rawPrice),
    });
  }
  return out;
}

function sanitizeItems(rawItems, dropId) {
  if (!Array.isArray(rawItems)) return [];
  const out = [];
  rawItems.forEach((it, idx) => {
    if (!it || typeof it !== 'object') return;
    const nameEn = String(it.name_en || it.name || '').trim();
    if (!nameEn) return;
    const id = String(it.id || `${dropId}_item_${idx + 1}_${Math.random().toString(36).slice(2, 6)}`).trim();
    const priceCents = Math.max(0, Math.round(Number(it.price_cents) || 0));
    if (priceCents <= 0) return;
    const maxQty = Math.max(1, Math.min(1000, Math.round(Number(it.max_qty) || 24)));
    const maxPerOrder = Math.max(1, Math.min(maxQty, Math.round(Number(it.max_per_order) || 4)));
    const itemType = it.item_type === 'cookie_box' ? 'cookie_box' : 'standard';
    const rawBoxSize = Math.round(Number(it.box_size) || 0);
    const boxSize = itemType === 'cookie_box'
      ? (rawBoxSize >= 1 ? Math.min(100, rawBoxSize) : null)
      : null;
    const flavors = sanitizeFlavors(it.flavors ?? it.flavors_json);
    const packs = sanitizePacks(it.packs ?? it.packs_json);
    out.push({
      id,
      drop_id: dropId,
      product_id: it.product_id ? String(it.product_id).trim() : null,
      name_en: nameEn,
      name_es: it.name_es ? String(it.name_es).trim() : nameEn,
      description_en: it.description_en ? String(it.description_en).trim() : '',
      description_es: it.description_es ? String(it.description_es).trim() : '',
      price_cents: priceCents,
      unit_label_en: it.unit_label_en ? String(it.unit_label_en).trim() : '',
      unit_label_es: it.unit_label_es ? String(it.unit_label_es).trim() : '',
      image_url: it.image_url ? String(it.image_url).trim() : null,
      max_qty: maxQty,
      max_per_order: maxPerOrder,
      sort_order: Number.isFinite(Number(it.sort_order)) ? Number(it.sort_order) : idx,
      material_cost_cents: Math.max(0, Math.round(Number(it.material_cost_cents) || 0)),
      packaging_cost_cents: Math.max(0, Math.round(Number(it.packaging_cost_cents) || 0)),
      label_cost_cents: Math.max(0, Math.round(Number(it.label_cost_cents) || 0)),
      overhead_cost_cents: Math.max(0, Math.round(Number(it.overhead_cost_cents) || 0)),
      labor_minutes: Math.max(0, Number(it.labor_minutes) || 0),
      batch_yield: Math.max(1, Math.round(Number(it.batch_yield) || 1)),
      item_type: itemType,
      box_size: boxSize,
      flavors_json: JSON.stringify(flavors),
      packs_json: packs.length ? JSON.stringify(packs) : null,
    });
  });
  return out;
}

export function normalizeDropPayload(body = {}, existing = null) {
  const id = existing?.id || String(body.id || `drop_${Date.now().toString(36)}`).trim();
  const titleEn = String(body.title_en ?? existing?.title_en ?? '').trim();
  if (!titleEn) return { ok: false, error: 'Missing required field: title_en' };

  const status = String(body.status ?? existing?.status ?? 'draft').trim();
  if (!ALLOWED_DROP_STATUSES.includes(status)) {
    return { ok: false, error: `Invalid status. Must be one of: ${ALLOWED_DROP_STATUSES.join(', ')}` };
  }

  const theme = String(body.theme ?? existing?.theme ?? 'auto').trim().toLowerCase() || 'auto';
  if (!ALLOWED_DROP_THEMES.includes(theme)) {
    return { ok: false, error: `Invalid theme. Must be one of: ${ALLOWED_DROP_THEMES.join(', ')}` };
  }

  let opensAt, closesAt;
  try {
    opensAt = toIsoUtc(body.opens_at ?? existing?.opens_at, 'opens_at');
    closesAt = toIsoUtc(body.closes_at ?? existing?.closes_at, 'closes_at');
  } catch (err) {
    return { ok: false, error: err.message };
  }
  if (closesAt <= opensAt) {
    return { ok: false, error: 'closes_at must be after opens_at' };
  }

  const pickupDate = String(body.pickup_date ?? existing?.pickup_date ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate)) {
    return { ok: false, error: 'pickup_date must be YYYY-MM-DD' };
  }

  const pickupSlots = sanitizeSlots(
    body.pickup_slots !== undefined
      ? body.pickup_slots
      : (body.pickup_slots_json !== undefined ? body.pickup_slots_json : existing?.pickup_slots_json)
  );

  const deliveryZones = sanitizeZones(
    body.delivery_zones !== undefined
      ? body.delivery_zones
      : (body.delivery_zones_json !== undefined ? body.delivery_zones_json : existing?.delivery_zones_json)
  );

  const rawItems = body.items !== undefined ? body.items : null;
  const items = rawItems !== null ? sanitizeItems(rawItems, id) : null;

  let heroImageUrl = null;
  {
    const raw = body.hero_image_url !== undefined ? body.hero_image_url : existing?.hero_image_url;
    const val = raw == null ? '' : String(raw).trim();
    if (val) {
      if (!/^(https?:\/\/|\/)/i.test(val)) {
        return { ok: false, error: 'hero_image_url must be a URL' };
      }
      heroImageUrl = val;
    }
  }

  const drop = {
    id,
    title_en: titleEn,
    title_es: String(body.title_es ?? existing?.title_es ?? titleEn).trim(),
    subtitle_en: String(body.subtitle_en ?? existing?.subtitle_en ?? '').trim(),
    subtitle_es: String(body.subtitle_es ?? existing?.subtitle_es ?? '').trim(),
    status,
    theme,
    opens_at: opensAt,
    closes_at: closesAt,
    pickup_date: pickupDate,
    pickup_address_hint: String(
      body.pickup_address_hint ?? existing?.pickup_address_hint ?? 'Holland, MI (exact address emailed upon payment)'
    ).trim(),
    pickup_address_full: body.pickup_address_full !== undefined
      ? (body.pickup_address_full ? String(body.pickup_address_full).trim() : null)
      : (existing?.pickup_address_full ?? null),
    hero_image_url: heroImageUrl,
    pickup_slots: pickupSlots,
    pickup_slots_json: JSON.stringify(pickupSlots),
    delivery_enabled: body.delivery_enabled !== undefined ? Boolean(body.delivery_enabled) : Boolean(existing?.delivery_enabled ?? 1),
    delivery_window: String(body.delivery_window ?? existing?.delivery_window ?? '1:30 PM – 3:30 PM').trim(),
    delivery_max_orders: Math.max(1, Math.min(100, Math.round(Number(body.delivery_max_orders ?? existing?.delivery_max_orders ?? 8)))),
    delivery_zones: deliveryZones,
    delivery_zones_json: JSON.stringify(deliveryZones),
    meetup_enabled: body.meetup_enabled !== undefined ? Boolean(body.meetup_enabled) : Boolean(existing?.meetup_enabled ?? 1),
    meetup_label: String(body.meetup_label ?? existing?.meetup_label ?? DEFAULT_MEETUP_CONFIG.meetup_label).trim(),
    meetup_location: String(body.meetup_location ?? existing?.meetup_location ?? DEFAULT_MEETUP_CONFIG.meetup_location).trim(),
    meetup_window: String(body.meetup_window ?? existing?.meetup_window ?? DEFAULT_MEETUP_CONFIG.meetup_window).trim(),
    meetup_fee_cents: Math.max(0, Math.round(Number(body.meetup_fee_cents ?? existing?.meetup_fee_cents ?? DEFAULT_MEETUP_CONFIG.meetup_fee_cents))),
    meetup_min_order_cents: Math.max(0, Math.round(Number(body.meetup_min_order_cents ?? existing?.meetup_min_order_cents ?? DEFAULT_MEETUP_CONFIG.meetup_min_order_cents))),
    meetup_max_orders: Math.max(1, Math.min(100, Math.round(Number(body.meetup_max_orders ?? existing?.meetup_max_orders ?? DEFAULT_MEETUP_CONFIG.meetup_max_orders)))),
  };

  return { ok: true, drop, items };
}

export function computeDropAvailability(drop, items = [], reservations = [], nowIso = new Date().toISOString()) {
  const itemCounts = new Map();
  const slotOrders = new Map();
  const meetupOrders = new Set();
  const deliveryOrders = new Set();
  const paidOrders = new Set();

  for (const res of reservations || []) {
    if (!res) continue;
    const isPaid = res.status === 'paid';
    const isActiveHold = res.status === 'held' && String(res.expires_at || '') > nowIso;
    if (!isPaid && !isActiveHold) continue;

    const itemId = String(res.item_id || '');
    const qty = Math.max(0, Number(res.qty) || 0);
    const prev = itemCounts.get(itemId) || { paid: 0, held: 0 };
    if (isPaid) {
      prev.paid += qty;
      paidOrders.add(res.order_id);
    } else {
      prev.held += qty;
    }
    itemCounts.set(itemId, prev);

    if (res.fulfillment_type === 'pickup' && res.fulfillment_slot_id) {
      const sid = String(res.fulfillment_slot_id);
      if (!slotOrders.has(sid)) slotOrders.set(sid, new Set());
      slotOrders.get(sid).add(res.order_id);
    } else if (res.fulfillment_type === 'meetup') {
      meetupOrders.add(res.order_id);
    } else if (res.fulfillment_type === 'delivery') {
      deliveryOrders.add(res.order_id);
    }
  }

  const itemAvailability = (items || []).map((it) => {
    const counts = itemCounts.get(it.id) || { paid: 0, held: 0 };
    const maxQty = Math.max(0, Number(it.max_qty) || 0);
    const reserved = counts.paid + counts.held;
    const remainingQty = Math.max(0, maxQty - reserved);
    return {
      ...it,
      price_cents: Number(it.price_cents) || 0,
      max_qty: maxQty,
      max_per_order: Math.max(1, Number(it.max_per_order) || 1),
      sold_qty: counts.paid,
      held_qty: counts.held,
      remaining_qty: remainingQty,
      material_cost_cents: Math.max(0, Math.round(Number(it.material_cost_cents) || 0)),
      packaging_cost_cents: Math.max(0, Math.round(Number(it.packaging_cost_cents) || 0)),
      label_cost_cents: Math.max(0, Math.round(Number(it.label_cost_cents) || 0)),
      overhead_cost_cents: Math.max(0, Math.round(Number(it.overhead_cost_cents) || 0)),
      labor_minutes: Math.max(0, Number(it.labor_minutes) || 0),
      batch_yield: Math.max(1, Math.round(Number(it.batch_yield) || 1)),
    };
  });

  const rawSlots = parseJsonArray(drop?.pickup_slots || drop?.pickup_slots_json, DEFAULT_PICKUP_SLOTS);
  const pickupSlots = rawSlots.map((slot) => {
    const maxOrders = Math.max(1, Number(slot.max_orders) || 1);
    const reservedOrders = slotOrders.get(slot.id)?.size || 0;
    return {
      id: slot.id,
      label: slot.label,
      max_orders: maxOrders,
      reserved_orders: reservedOrders,
      remaining_slots: Math.max(0, maxOrders - reservedOrders),
    };
  });

  const deliveryMax = Math.max(1, Number(drop?.delivery_max_orders) || 1);
  const deliveryReserved = deliveryOrders.size;
  const meetupMax = Math.max(1, Number(drop?.meetup_max_orders) || 1);
  const meetupReserved = meetupOrders.size;

  return {
    items: itemAvailability,
    pickup_slots: pickupSlots,
    delivery_reserved: deliveryReserved,
    delivery_remaining: Math.max(0, deliveryMax - deliveryReserved),
    meetup_reserved: meetupReserved,
    meetup_remaining: Math.max(0, meetupMax - meetupReserved),
    paid_order_count: paidOrders.size,
  };
}

export function computeDropState(drop, availability, nowIso = new Date().toISOString()) {
  if (!drop || drop.status === 'closed' || drop.status === 'archived') return 'closed';
  if (drop.status === 'draft') return 'coming_soon';
  if (drop.opens_at && nowIso < String(drop.opens_at)) return 'coming_soon';
  if (drop.closes_at && nowIso >= String(drop.closes_at)) return 'closed';

  const items = availability?.items || [];
  if (items.length > 0 && items.every((i) => i.remaining_qty <= 0)) {
    return 'sold_out';
  }
  return 'live';
}

export function serializePublicDrop(drop, availability, nowIso = new Date().toISOString(), options = {}) {
  if (!drop) return null;
  const zones = parseJsonArray(drop.delivery_zones || drop.delivery_zones_json, DEFAULT_DELIVERY_ZONES);
  const isPreview = Boolean(options?.preview);
  const requestedPreviewState = String(options?.previewState || '').trim().toLowerCase();
  const state = isPreview
    ? (ALLOWED_PREVIEW_STATES.includes(requestedPreviewState) ? requestedPreviewState : 'live')
    : computeDropState(drop, availability, nowIso);
  return {
    id: drop.id,
    title_en: drop.title_en,
    title_es: drop.title_es || drop.title_en,
    subtitle_en: drop.subtitle_en || '',
    subtitle_es: drop.subtitle_es || drop.subtitle_en || '',
    status: drop.status,
    theme: ALLOWED_DROP_THEMES.includes(String(drop.theme || '').toLowerCase())
      ? String(drop.theme).toLowerCase()
      : 'auto',
    resolved_theme: resolveDropTheme(drop),
    state,
    ...(isPreview ? { is_preview: true } : {}),
    hero_image_url: drop.hero_image_url || null,
    opens_at: drop.opens_at,
    closes_at: drop.closes_at,
    pickup_date: drop.pickup_date,
    pickup_address_hint: drop.pickup_address_hint,
    pickup_slots: availability.pickup_slots,
    delivery_enabled: Boolean(drop.delivery_enabled),
    delivery_window: drop.delivery_window,
    delivery_max_orders: Number(drop.delivery_max_orders) || 8,
    delivery_remaining: availability.delivery_remaining,
    delivery_zones: zones,
    meetup_enabled: Boolean(drop.meetup_enabled),
    meetup_label: drop.meetup_label,
    meetup_location: drop.meetup_location,
    meetup_window: drop.meetup_window,
    meetup_fee_cents: Number(drop.meetup_fee_cents) || 0,
    meetup_min_order_cents: Number(drop.meetup_min_order_cents) || 0,
    meetup_max_orders: Number(drop.meetup_max_orders) || 12,
    meetup_remaining: availability.meetup_remaining,
    items: (availability.items || []).map((it) => {
      const {
        material_cost_cents: _mat,
        packaging_cost_cents: _pkg,
        label_cost_cents: _lbl,
        overhead_cost_cents: _ovh,
        labor_minutes: _lab,
        batch_yield: _by,
        flavors_json: _fj,
        packs_json: _pj,
        ...publicItem
      } = it;
      const flavors = parseJsonArray(it.flavors_json ?? it.flavors, []).map((f) => {
        if (!f || typeof f !== 'object') return f;
        const { cost_cents: _fc, ...pubFlavor } = f;
        return pubFlavor;
      });
      const packs = parseJsonArray(it.packs_json ?? it.packs, []);
      return {
        ...publicItem,
        item_type: it.item_type === 'cookie_box' ? 'cookie_box' : 'standard',
        box_size: it.box_size ?? null,
        flavors,
        packs,
      };
    }),
  };
}

export function serializeAdminDrop(drop, availability, nowIso = new Date().toISOString()) {
  const pub = serializePublicDrop(drop, availability, nowIso);
  if (!pub) return null;
  return {
    ...pub,
    items: availability.items,
    pickup_address_full: drop.pickup_address_full || '',
    paid_order_count: availability.paid_order_count,
    created_at: drop.created_at,
    updated_at: drop.updated_at,
  };
}

const PUBLIC_DROP_STATE_PRIORITY = {
  live: 0,
  coming_soon: 1,
  sold_out: 2,
  closed: 3,
};

/**
 * Selects which active/requested/fallback drops to expose on /api/weekly-drops/current.
 * Drops whose closing time has passed automatically leave `active_drops` whenever at
 * least one non-closed drop remains active, so expired flash sales don't linger beside
 * a still-open weekly sale.
 */
export function selectPublicWeeklyDrops(
  activePublicDrops = [],
  requestedPublicDrop = null,
  fallbackClosedDrop = null
) {
  const sorted = [...(activePublicDrops || [])]
    .filter(Boolean)
    .sort((a, b) => {
      const pa = PUBLIC_DROP_STATE_PRIORITY[a.state] ?? 9;
      const pb = PUBLIC_DROP_STATE_PRIORITY[b.state] ?? 9;
      if (pa !== pb) return pa - pb;
      const da = String(a.pickup_date || '9999-12-31');
      const db = String(b.pickup_date || '9999-12-31');
      if (da !== db) return da.localeCompare(db);
      return String(a.closes_at || '').localeCompare(String(b.closes_at || ''));
    });

  const nonClosed = sorted.filter((d) => d.state !== 'closed');
  const visibleActive = nonClosed.length > 0 ? nonClosed : (sorted.length > 0 ? [sorted[0]] : []);
  const drop = requestedPublicDrop || visibleActive[0] || fallbackClosedDrop || null;
  return { drop, active_drops: visibleActive };
}

export function validateAndPriceWeeklyOrder(body = {}, drop, items = [], availability, nowIso = new Date().toISOString()) {
  if (!drop) return { ok: false, status: 404, error: 'No active weekly drop found' };
  const state = computeDropState(drop, availability, nowIso);
  if (state === 'coming_soon') return { ok: false, status: 409, error: 'This weekly drop has not opened yet' };
  if (state === 'sold_out') return { ok: false, status: 409, error: 'This week is sold out' };
  if (state !== 'live') return { ok: false, status: 409, error: 'This weekly drop is closed' };

  const customerName = String(body.customer_name || '').trim();
  const email = String(body.email || '').trim();
  const phone = String(body.phone || '').trim();
  if (!customerName) return { ok: false, status: 400, error: 'Missing required field: customer_name' };
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return { ok: false, status: 400, error: 'Valid email is required for weekly order confirmation' };
  }
  if (!phone) return { ok: false, status: 400, error: 'Phone number is required' };

  const paymentMethod = String(body.payment_method || 'stripe').trim();
  if (!['stripe', 'paypal'].includes(paymentMethod)) {
    return { ok: false, status: 400, error: 'Weekly drop orders require Stripe or PayPal/Venmo payment in full' };
  }

  const rawSelections = Array.isArray(body.items) ? body.items : [];
  if (!rawSelections.length) {
    return { ok: false, status: 400, error: 'Select at least one item to order' };
  }

  const availById = new Map((availability?.items || []).map((it) => [it.id, it]));
  const itemDefById = new Map((items || []).map((it) => [it.id, it]));

  const requestedQtyById = new Map();
  const boxEntries = [];
  const packQtyByKey = new Map();
  const packItemTotals = new Map();
  const boxItemCounts = new Map();

  for (const sel of rawSelections) {
    const itemId = String(sel?.item_id || '').trim();
    if (!itemId) continue;
    const item = availById.get(itemId) || itemDefById.get(itemId);
    if (!item) {
      return { ok: false, status: 400, error: `Unknown weekly drop item: ${itemId}` };
    }
    if (item.item_type === 'cookie_box') {
      boxEntries.push({ item, sel });
      continue;
    }
    const itemPacks = parseJsonArray(item.packs_json ?? item.packs, []);
    if (itemPacks.length > 0) {
      const packId = String(sel?.pack_id || '').trim();
      if (!packId) {
        return { ok: false, status: 400, error: `Choose a pack for ${item.name_en}` };
      }
      const pack = itemPacks.find((p) => p && String(p.id) === packId);
      if (!pack) {
        return { ok: false, status: 400, error: `Unknown pack for ${item.name_en}: ${packId}` };
      }
      const qty = Math.round(Number(sel?.qty) || 0);
      if (qty <= 0) continue;
      const key = `${item.id}::${pack.id}`;
      const existing = packQtyByKey.get(key) || { item, pack, qty: 0 };
      existing.qty += qty;
      packQtyByKey.set(key, existing);
      packItemTotals.set(item.id, (packItemTotals.get(item.id) || 0) + qty);
      continue;
    }
    const qty = Math.round(Number(sel?.qty) || 0);
    if (qty <= 0) continue;
    requestedQtyById.set(itemId, (requestedQtyById.get(itemId) || 0) + qty);
  }

  if (requestedQtyById.size === 0 && boxEntries.length === 0 && packQtyByKey.size === 0) {
    return { ok: false, status: 400, error: 'Select at least one item with quantity >= 1' };
  }

  const lineItems = [];
  const reservations = [];
  let subtotalCents = 0;

  for (const [itemId, qty] of requestedQtyById.entries()) {
    const item = availById.get(itemId) || itemDefById.get(itemId);
    if (!item) {
      return { ok: false, status: 400, error: `Unknown weekly drop item: ${itemId}` };
    }
    const maxPerOrder = Math.max(1, Number(item.max_per_order) || 1);
    const remaining = Number.isFinite(item.remaining_qty) ? item.remaining_qty : Number(item.max_qty) || 0;
    if (qty > maxPerOrder) {
      return { ok: false, status: 400, error: `Limit ${maxPerOrder} per order for ${item.name_en}` };
    }
    if (qty > remaining) {
      return {
        ok: false,
        status: 409,
        error: remaining <= 0
          ? `${item.name_en} is sold out`
          : `Only ${remaining} left of ${item.name_en}`,
      };
    }
    const priceCents = Number(item.price_cents) || 0;
    subtotalCents += priceCents * qty;
    lineItems.push({
      productId: item.product_id || item.id,
      weeklyItemId: item.id,
      name: item.name_en,
      name_en: item.name_en,
      name_es: item.name_es || item.name_en,
      qty,
      price: +(priceCents / 100).toFixed(2),
    });
    reservations.push({ item_id: item.id, qty });
  }

  // Pack-variant items: check cumulative caps per item_id across all selected packs
  const packCapsChecked = new Set();
  for (const { item, pack, qty } of packQtyByKey.values()) {
    if (!packCapsChecked.has(item.id)) {
      packCapsChecked.add(item.id);
      const totalQty = packItemTotals.get(item.id) || 0;
      const maxPerOrder = Math.max(1, Number(item.max_per_order) || 1);
      const remaining = Number.isFinite(item.remaining_qty) ? item.remaining_qty : Number(item.max_qty) || 0;
      if (totalQty > maxPerOrder) {
        return { ok: false, status: 400, error: `Limit ${maxPerOrder} per order for ${item.name_en}` };
      }
      if (totalQty > remaining) {
        return {
          ok: false,
          status: 409,
          error: remaining <= 0
            ? `${item.name_en} is sold out`
            : `Only ${remaining} left of ${item.name_en}`,
        };
      }
    }
    const packPriceCents = Number(pack.price_cents) || 0;
    subtotalCents += packPriceCents * qty;
    const nameEn = `${item.name_en} (${pack.label_en})`;
    const nameEs = `${item.name_es || item.name_en} (${pack.label_es || pack.label_en})`;
    lineItems.push({
      productId: item.product_id || item.id,
      weeklyItemId: item.id,
      name: nameEn,
      name_en: nameEn,
      name_es: nameEs,
      qty,
      price: +(packPriceCents / 100).toFixed(2),
    });
    reservations.push({ item_id: item.id, qty });
  }

  // Cookie box items: each entry is one independent qty-1 box (never merged across boxes)
  for (const { item, sel } of boxEntries) {
    if (sel?.qty !== undefined && sel?.qty !== null && Number(sel.qty) !== 1) {
      return { ok: false, status: 400, error: 'Order each cookie box separately — one box per line' };
    }
    const boxSize = Math.round(Number(item.box_size) || 0);
    if (boxSize < 1) {
      return { ok: false, status: 400, error: `Invalid box configuration for ${item.name_en}` };
    }
    const allowedFlavors = parseJsonArray(item.flavors_json ?? item.flavors, []);
    const flavorById = new Map(
      allowedFlavors.filter((f) => f && f.id).map((f) => [String(f.id), f])
    );
    const rawFlavors = Array.isArray(sel?.flavors) ? sel.flavors : [];
    if (!rawFlavors.length) {
      return { ok: false, status: 400, error: `Each cookie box must contain exactly ${boxSize} cookies` };
    }
    const mergedPickQty = new Map();
    let totalPicked = 0;
    for (const pick of rawFlavors) {
      const flavorId = String(pick?.flavor_id || '').trim();
      if (!flavorId || !flavorById.has(flavorId)) {
        return { ok: false, status: 400, error: `Unknown flavor for ${item.name_en}: ${flavorId}` };
      }
      const q = Number(pick?.qty);
      if (!Number.isInteger(q) || q < 1) {
        return { ok: false, status: 400, error: `Each cookie box must contain exactly ${boxSize} cookies` };
      }
      mergedPickQty.set(flavorId, (mergedPickQty.get(flavorId) || 0) + q);
      totalPicked += q;
    }
    if (totalPicked !== boxSize) {
      return { ok: false, status: 400, error: `Each cookie box must contain exactly ${boxSize} cookies` };
    }

    const nextCount = (boxItemCounts.get(item.id) || 0) + 1;
    boxItemCounts.set(item.id, nextCount);
    const maxPerOrder = Math.max(1, Number(item.max_per_order) || 1);
    const remaining = Number.isFinite(item.remaining_qty) ? item.remaining_qty : Number(item.max_qty) || 0;
    if (nextCount > maxPerOrder) {
      return { ok: false, status: 400, error: `Limit ${maxPerOrder} per order for ${item.name_en}` };
    }
    if (nextCount > remaining) {
      return {
        ok: false,
        status: 409,
        error: remaining <= 0
          ? `${item.name_en} is sold out`
          : `Only ${remaining} left of ${item.name_en}`,
      };
    }

    const resolvedFlavors = Array.from(mergedPickQty.entries()).map(([flavor_id, qty]) => {
      const def = flavorById.get(flavor_id);
      return {
        flavor_id,
        name_en: def.name_en,
        name_es: def.name_es || def.name_en,
        qty,
      };
    });
    const priceCents = Number(item.price_cents) || 0;
    subtotalCents += priceCents;
    lineItems.push({
      productId: item.product_id || item.id,
      weeklyItemId: item.id,
      name: item.name_en,
      name_en: item.name_en,
      name_es: item.name_es || item.name_en,
      qty: 1,
      price: +(priceCents / 100).toFixed(2),
      flavors: resolvedFlavors,
    });
    reservations.push({ item_id: item.id, qty: 1 });
  }

  const fulfillmentType = String(body.fulfillment_type || '').trim();
  if (!ALLOWED_FULFILLMENT_TYPES.includes(fulfillmentType)) {
    return { ok: false, status: 400, error: 'Please select Pickup, GR Meetup, or Delivery' };
  }

  let fulfillmentSlotId = null;
  let fulfillmentLabel = '';
  let pickupTime = '';
  let deliveryAddress = null;
  let deliveryZip = null;
  let deliveryZoneName = null;
  let deliveryFeeCents = 0;

  if (fulfillmentType === 'pickup') {
    const slotId = String(body.fulfillment_slot_id || '').trim();
    const slot = (availability?.pickup_slots || []).find((s) => s.id === slotId);
    if (!slot) {
      return { ok: false, status: 400, error: 'Please choose a valid pickup time wave' };
    }
    if (slot.remaining_slots <= 0) {
      return { ok: false, status: 409, error: `Pickup wave "${slot.label}" is full — please choose another wave` };
    }
    fulfillmentSlotId = slot.id;
    fulfillmentLabel = `Pickup Wave · ${slot.label}`;
    pickupTime = slot.label;
  } else if (fulfillmentType === 'meetup') {
    if (!drop.meetup_enabled) {
      return { ok: false, status: 400, error: 'Grand Rapids meetup spot is not enabled for this drop' };
    }
    if (availability.meetup_remaining <= 0) {
      return { ok: false, status: 409, error: 'Grand Rapids meetup spot is full for this drop' };
    }
    const minCents = Number(drop.meetup_min_order_cents) || 0;
    if (subtotalCents < minCents) {
      return {
        ok: false,
        status: 400,
        error: `Minimum order for ${drop.meetup_label} is $${(minCents / 100).toFixed(2)}`,
      };
    }
    fulfillmentSlotId = 'meetup';
    fulfillmentLabel = `${drop.meetup_label || 'GR Meetup'} · ${drop.meetup_window}`;
    pickupTime = drop.meetup_window;
    deliveryFeeCents = Math.max(0, Number(drop.meetup_fee_cents) || 0);
    deliveryZoneName = drop.meetup_label || 'GR Meetup Drop-Spot';
    deliveryAddress = drop.meetup_location || null;
  } else if (fulfillmentType === 'delivery') {
    if (!drop.delivery_enabled) {
      return { ok: false, status: 400, error: 'Door-to-door delivery is not enabled for this drop' };
    }
    if (availability.delivery_remaining <= 0) {
      return { ok: false, status: 409, error: 'Delivery capacity is full for this drop — please choose Pickup or GR Meetup' };
    }
    const zip = normalizeZip(body.delivery_zip);
    if (!zip) {
      return { ok: false, status: 400, error: 'Please enter a valid 5-digit delivery ZIP code' };
    }
    const zones = parseJsonArray(drop.delivery_zones || drop.delivery_zones_json, DEFAULT_DELIVERY_ZONES);
    const zone = findDeliveryZoneForZip(zones, zip);
    if (!zone) {
      return {
        ok: false,
        status: 400,
        error: `ZIP ${zip} is outside our delivery zones — please choose Pickup${drop.meetup_enabled ? ' or GR Meetup' : ''}`,
      };
    }
    const minCents = Number(zone.min_order_cents) || 0;
    if (subtotalCents < minCents) {
      return {
        ok: false,
        status: 400,
        error: `Minimum order for ${zone.name} delivery is $${(minCents / 100).toFixed(2)}`,
      };
    }
    const street = String(body.delivery_address || '').trim();
    if (street.length < 5) {
      return { ok: false, status: 400, error: 'Please enter your street address for delivery' };
    }
    fulfillmentSlotId = zone.id;
    deliveryZip = zip;
    deliveryZoneName = zone.name;
    deliveryAddress = street;
    deliveryFeeCents = Math.max(0, Number(zone.fee_cents) || 0);
    fulfillmentLabel = `Delivery (${zone.name}) · ${drop.delivery_window}`;
    pickupTime = drop.delivery_window;
  }

  const totalCents = subtotalCents + deliveryFeeCents;
  const language = ['en', 'es'].includes(String(body.language)) ? String(body.language) : 'en';

  return {
    ok: true,
    order: {
      customer_name: customerName,
      email,
      phone,
      pickup_date: drop.pickup_date,
      pickup_time: pickupTime,
      items: lineItems,
      items_json: JSON.stringify(lineItems),
      subtotal_cents: subtotalCents,
      delivery_fee_cents: deliveryFeeCents,
      total_cents: totalCents,
      payment_method: paymentMethod,
      notes: body.notes ? String(body.notes).trim() : null,
      language,
      weekly_drop_id: drop.id,
      fulfillment_type: fulfillmentType,
      fulfillment_slot_id: fulfillmentSlotId,
      fulfillment_label: fulfillmentLabel,
      delivery_address: deliveryAddress,
      delivery_zip: deliveryZip,
      delivery_zone_name: deliveryZoneName,
    },
    reservations,
  };
}

export function buildFacebookPostKit(drop, items = [], lang = 'en') {
  const isEs = lang === 'es';
  const title = isEs ? (drop?.title_es || drop?.title_en || 'Menú Semanal') : (drop?.title_en || 'Weekly Bake Drop');
  const lines = (items || []).map((it) => {
    const name = isEs ? (it.name_es || it.name_en) : it.name_en;
    const price = `$${((Number(it.price_cents) || 0) / 100).toFixed(2)}`;
    const unit = isEs ? (it.unit_label_es || it.unit_label_en) : it.unit_label_en;
    const cap = it.max_qty ? (isEs ? ` (${it.max_qty} disponibles)` : ` (${it.max_qty} available)`) : '';
    return `• ${name}${unit ? ` (${unit})` : ''} — ${price}${cap}`;
  });

  const deliveryParts = [];
  if (drop?.pickup_slots?.length || drop?.pickup_slots_json) {
    deliveryParts.push(isEs ? 'Recogida en Holland (por horarios)' : 'Holland Pickup Waves (free)');
  }
  if (drop?.meetup_enabled) {
    const fee = `$${((Number(drop.meetup_fee_cents) || 0) / 100).toFixed(2)}`;
    deliveryParts.push(
      isEs
        ? `Punto de entrega en Grand Rapids (${drop.meetup_window}, ${fee})`
        : `GR Meetup Drop-Spot (${drop.meetup_window}, ${fee})`
    );
  }
  if (drop?.delivery_enabled) {
    deliveryParts.push(isEs ? 'Entrega a domicilio (Holland, Zeeland y GR)' : 'Local Delivery (Holland, Zeeland & GR)');
  }

  const postText = isEs
    ? [
        `🥖 ¡${title} ya está listo!`,
        ``,
        ...lines,
        ``,
        `📅 Horarios de recogida / entrega: Domingo ${drop?.pickup_date || ''}`,
        deliveryParts.length ? `🚗 Opciones: ${deliveryParts.join(' · ')}` : null,
        `⏰ Pedidos cierran el jueves — cupo limitado por lote.`,
        `👇 ¡Enlace para ordenar en el primer comentario!`,
      ].filter((line) => line !== null).join('\n')
    : [
        `🥖 ${title} is LIVE!`,
        ``,
        ...lines,
        ``,
        `📅 Sunday Pickup / Delivery: ${drop?.pickup_date || ''}`,
        deliveryParts.length ? `🚗 Options: ${deliveryParts.join(' · ')}` : null,
        `⏰ Pre-orders close Thursday — limited batches, once a batch sells out it's gone!`,
        `👇 Order link in the first comment!`,
      ].filter((line) => line !== null).join('\n');

  return {
    postText,
    firstComment: 'https://muy-rico.com/weekly',
  };
}

export const ALLOWED_ANALYTICS_EVENTS = ['page_view', 'add_to_cart', 'start_checkout'];
export const ALLOWED_TRAFFIC_SOURCES = [
  'facebook',
  'marketplace',
  'group',
  'personal',
  'story',
  'instagram',
  'email',
  'google',
  'in_person',
  'direct',
  'other',
];

const BOT_UA_REGEX =
  /(facebookexternalhit|facebot|bot|crawler|spider|slurp|bingpreview|duckduckbot|yandex|baiduspider|semrush|ahrefs|mj12bot|petalbot|lighthouse|pingdom|uptime|whatsapp|telegrambot|slackbot|discordbot|twitterbot)/i;

export function isLikelyBotUserAgent(ua = '') {
  return BOT_UA_REGEX.test(String(ua || ''));
}

export function sanitizeWeeklyAnalyticsEvent(body = {}, userAgent = '') {
  if (isLikelyBotUserAgent(userAgent)) {
    return { ok: false, bot: true };
  }
  const dropId = String(body.drop_id || '').trim().slice(0, 80);
  if (!dropId || !/^[A-Za-z0-9_-]{3,80}$/.test(dropId)) {
    return { ok: false, error: 'Invalid or missing drop_id' };
  }
  const visitorId = String(body.visitor_id || '').trim();
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(visitorId)) {
    return { ok: false, error: 'Invalid or missing visitor_id' };
  }
  const eventType = String(body.event_type || '').trim();
  if (!ALLOWED_ANALYTICS_EVENTS.includes(eventType)) {
    return { ok: false, error: 'Invalid event_type' };
  }
  const rawSource = String(body.source || '').trim().toLowerCase();
  const source = ALLOWED_TRAFFIC_SOURCES.includes(rawSource) ? rawSource : 'direct';
  const device = String(body.device || '').trim().toLowerCase() === 'desktop' ? 'desktop' : 'mobile';
  const language = String(body.language || '').trim().toLowerCase() === 'es' ? 'es' : 'en';
  const rawItemId = body.item_id ? String(body.item_id).trim().slice(0, 80) : null;
  const itemId = rawItemId && /^[A-Za-z0-9_-]{1,80}$/.test(rawItemId) ? rawItemId : null;

  return {
    ok: true,
    event: {
      drop_id: dropId,
      visitor_id: visitorId,
      event_type: eventType,
      source,
      device,
      language,
      item_id: itemId,
    },
  };
}

function parseUtcTimestampMs(raw) {
  if (!raw) return NaN;
  const s = String(raw).trim();
  const iso = s.includes('T') ? s : `${s.replace(' ', 'T')}Z`;
  return Date.parse(iso);
}

function extractOrderSource(notes) {
  const m = /\[Source:\s*(facebook|marketplace|group|personal|story|instagram|email|google|in_person|direct|other)\]/i.exec(String(notes || ''));
  return m ? m[1].toLowerCase() : 'direct';
}

export function summarizeWeeklyDropAnalytics(events = [], paidOrders = [], nowIso = new Date().toISOString()) {
  const nowMs = Date.parse(nowIso);
  const cutoff24hMs = (Number.isFinite(nowMs) ? nowMs : Date.now()) - 24 * 60 * 60 * 1000;

  let totalViews = 0;
  let views24h = 0;
  const allVisitors = new Set();
  const visitors24h = new Set();
  const cartVisitors = new Set();
  const checkoutVisitors = new Set();
  const mobileVisitors = new Set();
  const desktopVisitors = new Set();
  const itemAddCounts = new Map();

  const sourceBuckets = new Map();
  const ensureSource = (src) => {
    const key = ALLOWED_TRAFFIC_SOURCES.includes(src) ? src : 'direct';
    if (!sourceBuckets.has(key)) {
      sourceBuckets.set(key, {
        source: key,
        views: 0,
        visitors: new Set(),
        cartVisitors: new Set(),
        paid_orders: 0,
      });
    }
    return sourceBuckets.get(key);
  };

  for (const ev of events || []) {
    if (!ev || !ev.visitor_id) continue;
    const vid = String(ev.visitor_id);
    const src = String(ev.source || 'direct').toLowerCase();
    const bucket = ensureSource(src);
    const tsMs = parseUtcTimestampMs(ev.created_at);
    const is24h = Number.isFinite(tsMs) && tsMs >= cutoff24hMs;

    allVisitors.add(vid);
    bucket.visitors.add(vid);
    if (is24h) visitors24h.add(vid);

    if (String(ev.device || '').toLowerCase() === 'desktop') {
      desktopVisitors.add(vid);
    } else {
      mobileVisitors.add(vid);
    }

    if (ev.event_type === 'page_view') {
      totalViews += 1;
      bucket.views += 1;
      if (is24h) views24h += 1;
    } else if (ev.event_type === 'add_to_cart') {
      cartVisitors.add(vid);
      bucket.cartVisitors.add(vid);
      if (ev.item_id) {
        const iid = String(ev.item_id);
        itemAddCounts.set(iid, (itemAddCounts.get(iid) || 0) + 1);
      }
    } else if (ev.event_type === 'start_checkout') {
      checkoutVisitors.add(vid);
    }
  }

  let validPaidOrders = 0;
  for (const ord of paidOrders || []) {
    if (!ord) continue;
    if (ord.status === 'cancelled') continue;
    if (ord.payment_status && ord.payment_status !== 'paid') continue;
    validPaidOrders += 1;
    const ordSource = extractOrderSource(ord.notes);
    ensureSource(ordSource).paid_orders += 1;
  }

  const uniqueVisitors = allVisitors.size;
  const conversionPct = uniqueVisitors > 0 ? Math.round((validPaidOrders / uniqueVisitors) * 1000) / 10 : 0;

  const bySource = Array.from(sourceBuckets.values())
    .map((b) => ({
      source: b.source,
      views: b.views,
      visitors: b.visitors.size,
      added_to_cart: b.cartVisitors.size,
      paid_orders: b.paid_orders,
    }))
    .filter((b) => b.views > 0 || b.visitors > 0 || b.paid_orders > 0)
    .sort((a, b) => (b.visitors - a.visitors) || (b.paid_orders - a.paid_orders));

  const topCartItems = Array.from(itemAddCounts.entries())
    .map(([item_id, adds]) => ({ item_id, adds }))
    .sort((a, b) => b.adds - a.adds)
    .slice(0, 6);

  return {
    total_views: totalViews,
    unique_visitors: uniqueVisitors,
    views_24h: views24h,
    visitors_24h: visitors24h.size,
    added_to_cart: cartVisitors.size,
    started_checkout: checkoutVisitors.size,
    paid_orders: validPaidOrders,
    conversion_pct: conversionPct,
    by_source: bySource,
    by_device: {
      mobile: mobileVisitors.size,
      desktop: desktopVisitors.size,
    },
    top_cart_items: topCartItems,
  };
}
