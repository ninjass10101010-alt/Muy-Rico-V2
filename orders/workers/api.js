// Muy Rico Order Tracker — Cloudflare Worker
// Internal tool: Jeff & Rebecca only (Cloudflare Access protected)
//
// Routes:
//   POST   /api/orders        — create order
//   GET    /api/orders        — list orders (filters: status, payment, from, to, search)
//   GET    /api/orders/:id    — order detail + event log
//   PATCH  /api/orders/:id    — update status / payment / notes
//   DELETE /api/orders/:id    — soft cancel
//   GET    /api/stats         — counts for dashboard chips
//
//   GET    /api/products      — list active products (public)
//   GET    /api/products/:id  — single product (public)
//   POST   /api/products      — create product (admin)
//   PATCH  /api/products/:id  — update product (admin)
//   DELETE /api/products/:id  — soft delete (admin)
//
//   GET    /api/inventory        — list inventory (admin only)
//   GET    /api/inventory/lookup-ingredient — USDA FoodData Central search (admin)
//   GET    /api/inventory/enrich           — Open Food Facts product lookup (admin)
//   GET    /api/inventory/:id    — single item (admin)
//   POST   /api/inventory        — create (admin)
//   PATCH  /api/inventory/:id    — update (admin)
//   DELETE /api/inventory/:id    — soft delete (admin)
//
// Access: all routes require a Cloudflare Access session.
// Cloudflare injects the authenticated user email as cf-access-authenticated-user-email.
// We trust that header (Access blocks unauthenticated requests at the edge).
// EXCEPTIONS (public, no Access required):
//   POST /api/orders            — order submissions from order.html
//   GET  /api/products + /:id    — public read for order.html menu rendering
//   INVENTORY: never public — leaks cost/supplier data, admin-only

function snakeToCamelObject(obj) {
  if (!obj) return obj;
  const newObj = { ...obj };
  for (const key of Object.keys(obj)) {
    if (key.includes('_')) {
      const camelKey = key.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
      newObj[camelKey] = obj[key];
    }
  }
  // Acronym columns: the generic rule yields netWeightUs, but clients read
  // and write netWeightUS.
  if (obj.net_weight_us !== undefined) newObj.netWeightUS = obj.net_weight_us;
  return newObj;
}

function getBodyField(body, snakeKey) {
  if (body[snakeKey] !== undefined) return body[snakeKey];
  // Acronym alias: clients send netWeightUS (the generic camelization would
  // look for netWeightUs and silently drop the field).
  if (snakeKey === 'net_weight_us') {
    if (body.netWeightUS !== undefined) return body.netWeightUS;
    if (body.netWeightUs !== undefined) return body.netWeightUs;
  }
  const camelKey = snakeKey.replace(/_([a-z])/g, (g) => g[1].toUpperCase());
  return body[camelKey];
}

const ALLOWED_PAYMENT = ['venmo', 'cashapp', 'applepay', 'cash', 'stripe', 'paypal'];
const ALLOWED_STATUS  = ['pending', 'in-progress', 'ready', 'completed', 'done', 'cancelled', 'awaiting_payment'];
const ALLOWED_PAYSTAT = ['unpaid', 'paid', 'partial'];
const ALLOWED_SOURCE  = ['website', 'in-person'];
const ALLOWED_QUOTE_STATUS = ['new', 'replied', 'converted', 'archived'];

// CORS headers.
//
// `Access-Control-Allow-Origin: *` is deliberate and safe here: this API
// authenticates with an explicit Authorization/X-Webhook-Secret header or a
// device bearer token, never an ambient cookie, and we deliberately do NOT send
// `Access-Control-Allow-Credentials`. Without that header a browser refuses to
// attach cookies to a wildcard cross-origin request, so a hostile page cannot
// ride an authenticated session.
//
// ALLOWED_ORIGIN in wrangler.toml is documentation of the deploy's real origins
// (used by the Access application), not a runtime gate. Tightening the wildcard
// requires per-deploy origin knowledge and would break the site if it drifts.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Webhook-Secret',
  'Access-Control-Max-Age': '86400',
};

// Constant-time string compare for shared secrets (avoids early-exit timing leaks).
function timingSafeEqualStr(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const len = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function hasValidWebhookSecret(request, env) {
  const provided = request.headers.get('X-Webhook-Secret') || '';
  return Boolean(env.PAYMENT_WEBHOOK_SECRET) && timingSafeEqualStr(provided, env.PAYMENT_WEBHOOK_SECRET);
}

import { normalizeEmail, normalizePhone, matchCustomer, findDuplicates } from './customer-match.js';
import { createLruCache, usdaCandidatesFromResponse, mapOffProduct, sanitizeBarcode, barcodeLookupVariants } from './enrich-lib.js';
import { validatePickupDate, pickupChangeEvent } from './order-date.js';
import { validateOrderItems, computeOrderTotals } from './order-edit-lib.js';
import { rewriteRecipeForGroup } from './groups-lib.js';
import { buildMethodLabel, buildReceiptHtml, emailMeta, formatItemBreakdown, formatStatusLabel, statementSubject } from './receipt-html.js';
import {
  depositCentsFor, isDepositSufficient, buildPayUrl, generateQuoteToken,
  parseDepositPercent, quoteDepositPercent, DEFAULT_QUOTE_DEPOSIT_PERCENT,
} from './quote-deposit-lib.js';
import {
  derivePaymentStatus, deriveConversionStatus, activePaymentsCents, balanceCentsCents,
} from './payment-ledger-lib.js';
import {
  depositCentsFor as invoiceDepositCentsFor,
  invoiceNumberFor, computeTotalCents, generateInvoiceToken, classifyInvoicePayment,
} from './invoice-lib.js';
import { buildInvoiceDocumentHtml, invoiceEmailMeta } from './invoice-html.js';
import {
  TOKEN_TTL_DAYS,
  mintDeviceToken, resolveDeviceToken, listDevices, revokeDevice, renameDevice, revokeAllDevices,
} from './device-token-lib.js';
import { verifyAccessJwt } from './access-jwt-lib.js';
import {
  quoteItemDisplayName, quoteItemQty, quoteItemDetailsSummary,
  buildSubItems, expandOrderLineItems,
} from './label-gen-lib.js';
import { buildQuoteDocumentHtml, computeQuoteBreakdown } from './quote-doc-lib.js';
import { orderBalanceCents, isStatementEligible, selectStatementRecipients } from './order-statements-lib.js';
import {
  CHAT_MODEL,
  ALLOWED_SUPPORT_STATUSES,
  resolveSenderIdentity,
  sanitizeChatTurn,
  detectSensitiveOrHandoffIntent,
  buildBakerySystemPrompt,
  buildFallbackChatReply,
  sanitizeSupportMessageInput,
  buildSupportReplyEmail,
  guardChatReplyHallucination,
  buildSupportOwnerEmail,
} from './chat-lib.js';
import {
  ALLOWED_MARKET_DEPARTMENTS,
  ALLOWED_MARKET_METHODS,
  computeMarketTotals,
  summarizeMarketDay,
  buildMarketReceiptHtml,
  buildMarketReceiptText,
  normalizeBundleItems,
  expandMarketStockDeductions,
  normalizeTipConfig,
  computeLabelPrintStockUpdate,
} from './market-pos-lib.js';
import {
  ALLOWED_PRINT_REQUEST_STATUSES,
  normalizePublicPrintItem,
  validatePrintRequestPayload,
  normalizePrintRequestRow,
} from './print-store-lib.js';
import PostalMime from 'postal-mime';
import {
  ALLOWED_STOREFRONT_MODES,
  normalizeDropPayload,
  computeDropAvailability,
  serializePublicDrop,
  serializeAdminDrop,
  selectPublicWeeklyDrops,
  validateAndPriceWeeklyOrder,
  sanitizeWeeklyAnalyticsEvent,
  summarizeWeeklyDropAnalytics,
  createWeeklyDropPreviewToken,
  verifyWeeklyDropPreviewToken,
  checkDropVersionConflict,
} from './weekly-drop-lib.js';
import {
  buildQuoteReplyUrl,
  buildQuoteReplyAddress,
  parseInboundRoutingTarget,
  resolveForwardDestination,
  isAutoResponderEmail,
  stripHtmlToText,
  stripQuotedEmailReply,
  buildQuoteClarificationEmail,
  BAKERY_PHONE_DISPLAY,
  BAKERY_PHONE_E164,
} from './quote-messaging-lib.js';
import {
  normalizeAlertCode,
  wasRecentlyAlerted,
  recordAndDispatchPaymentAlert,
  resolvePaymentAlertEmails,
} from './payment-alerts-lib.js';

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    // --- Access check ---
    // Identity sources, strongest first:
    //   1) VERIFIED Cloudflare Access JWT (Cf-Access-Jwt-Assertion header or the
    //      CF_Authorization cookie) — signature checked against the team JWKS.
    //      Enabled by setting ACCESS_TEAM_DOMAIN + ACCESS_AUD.
    //   2) Trusted-device bearer token (home-screen app).
    // Legacy fallbacks (raw email header + unsigned cookie decode) are only used
    // when hardening is NOT configured, so enabling it never locks anyone out
    // mid-deploy but closes the forgery hole once configured.
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    const accessHardened = !isLocal && Boolean(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
    let actorEmail = isLocal ? 'local@dev' : '';
    let authDevice = null;

    if (!actorEmail && accessHardened) {
      const assertion = request.headers.get('Cf-Access-Jwt-Assertion') || cookieValue(request, 'CF_Authorization') || '';
      actorEmail = (await verifyAccessJwt({ token: assertion, teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD })) || '';
    }
    if (!actorEmail && !isLocal && !accessHardened) {
      actorEmail = request.headers.get('cf-access-authenticated-user-email') || '';
    }
    if (!actorEmail && !isLocal) {
      const bearer = (request.headers.get('Authorization') || '').trim();
      if (bearer.toLowerCase().startsWith('bearer ')) {
        const record = await resolveDeviceToken(env, bearer.slice(7).trim());
        if (record) {
          authDevice = record;
          actorEmail = record.email;
        }
      }
    }
    if (!actorEmail && !isLocal && !accessHardened) {
      actorEmail = emailFromAccessCookie(request) || '';
    }
    let actorName  = actorEmail.split('@')[0] || 'unknown';

    // Allow public POST to /api/orders, public GETs to /api/products
    const isPublicPost = path === '/api/orders' && method === 'POST';
    const isPublicProductGet =
      (path === '/api/products' || path.match(/^\/api\/products\/[^/]+$/)) && method === 'GET';
    const isPublicGalleryGet = path === '/api/gallery' && method === 'GET';
    // Public read-only homepage slideshow slides
    const isPublicSlideshowGet = path === '/api/slideshow' && method === 'GET';
    // Public read-only homepage content (photos, visit info, published testimonials)
    const isPublicSiteGet = path === '/api/site' && method === 'GET';
    // Internal mark-paid endpoint: public (no Cloudflare Access) but authenticated
    // by the shared X-Webhook-Secret header inside markOrderPaid().
    const isPublicMarkPaid =
      path.match(/^\/api\/orders\/\d+\/mark-paid$/) && method === 'POST';
    // Internal payable endpoint: same shared-secret pattern as mark-paid (used by checkout worker)
    const isPublicPayable =
      path.match(/^\/api\/orders\/\d+\/payable$/) && method === 'GET';
    // Public read-only payment status (browser polling after payment)
    const isPublicPaymentStatus =
      path.match(/^\/api\/orders\/\d+\/payment-status$/) && method === 'GET';
    // Public quote submission endpoints (no auth required)
    const isPublicQuotePost =
      path === '/api/quotes' && method === 'POST';
    const isPublicQuoteUpload =
      path === '/api/quotes/upload-image' && method === 'POST';
    const isPublicPaymentOptions =
      path === '/api/public/payment-options' && method === 'GET';
    // Quote deposit read: public but token-guarded inside the handler
    const isPublicQuoteDepositGet =
      path.match(/^\/api\/quotes\/\d+\/payable-deposit$/) && method === 'GET';
    // Quote deposit write: public route, authenticated by X-Webhook-Secret inside the handler
    const isPublicQuoteDepositPaid =
      path.match(/^\/api\/quotes\/\d+\/deposit-paid$/) && method === 'POST';
    // Invoice payable read + payment write: public routes, token- or shared-secret-guarded inside the handler
    const isPublicInvoicePayable =
      path.match(/^\/api\/invoices\/\d+\/payable$/) && method === 'GET';
    const isPublicInvoicePaid =
      path.match(/^\/api\/invoices\/\d+\/paid$/) && method === 'POST';
    // Order balance statement read: public route, token-guarded inside the handler
    const isPublicOrderBalance =
      path.match(/^\/api\/public\/orders\/\d+\/balance$/) && method === 'GET';
    // Balance payment webhook: public route, authenticated by X-Webhook-Secret inside the handler
    const isPublicBalancePaid =
      path.match(/^\/api\/orders\/\d+\/balance-paid$/) && method === 'POST';
    // Market Day Stripe webhook reconciliation: authenticated by X-Webhook-Secret inside handler
    const isPublicMarketStripePaid =
      path.match(/^\/api\/market\/sales\/\d+\/stripe-paid$/) && method === 'POST';
    // Uploaded product/market photos served directly from R2 (especially for local wrangler dev)
    const isPublicUploadsGet = path.startsWith('/api/uploads/') && method === 'GET';
    // Public Coqui Prints storefront catalog, request submission, and reference photo upload
    const isPublicPrintsGet = path === '/api/prints' && method === 'GET';
    const isPublicPrintRequestPost = path === '/api/prints/requests' && method === 'POST';
    const isPublicPrintUpload = path === '/api/prints/upload-image' && method === 'POST';
    // Public Weekly Sale storefront drop read, order hold creation, waitlist/vote signup, and traffic beacon
    const isPublicWeeklyDropGet = path === '/api/weekly-drops/current' && method === 'GET';
    const isPublicWeeklyDropOrderPost = path === '/api/weekly-drops/current/order' && method === 'POST';
    const isPublicWeeklyNotifyPost = path === '/api/weekly-drops/notify' && method === 'POST';
    const isPublicWeeklyTrackPost = path === '/api/weekly-drops/track' && method === 'POST';
    // Public site-wide AI Chat Concierge + direct customer message handoff
    const isPublicChatPost = path === '/api/chat' && method === 'POST';
    const isPublicSupportPost = path === '/api/support-messages' && method === 'POST';
    // Public tokenized quote messaging & inspo-photo upload thread
    const isPublicQuoteThreadGet = path.match(/^\/api\/quotes\/\d+\/public-thread$/) && method === 'GET';
    const isPublicQuoteReplyPost = path.match(/^\/api\/quotes\/\d+\/public-reply$/) && method === 'POST';
    // Payment failure beacons (public client + authenticated checkout-worker internal)
    const isPublicPaymentFailedPost = path === '/api/public/payment-failed' && method === 'POST';
    const isInternalPaymentFailedPost = path === '/api/internal/payment-failed' && method === 'POST';

    if (!actorEmail && !isLocal && !isPublicPost && !isPublicProductGet && !isPublicGalleryGet && !isPublicSlideshowGet && !isPublicSiteGet && !isPublicMarkPaid && !isPublicPayable && !isPublicPaymentStatus && !isPublicQuotePost && !isPublicQuoteUpload && !isPublicPaymentOptions && !isPublicQuoteDepositGet && !isPublicQuoteDepositPaid && !isPublicInvoicePayable && !isPublicInvoicePaid && !isPublicOrderBalance && !isPublicBalancePaid && !isPublicMarketStripePaid && !isPublicUploadsGet && !isPublicPrintsGet && !isPublicPrintRequestPost && !isPublicPrintUpload && !isPublicWeeklyDropGet && !isPublicWeeklyDropOrderPost && !isPublicWeeklyNotifyPost && !isPublicWeeklyTrackPost && !isPublicChatPost && !isPublicSupportPost && !isPublicQuoteThreadGet && !isPublicQuoteReplyPost && !isPublicPaymentFailedPost && !isInternalPaymentFailedPost) {
      return json({ error: 'Unauthorized — Cloudflare Access required' }, 401);
    }

    if ((isPublicPost || isPublicWeeklyDropOrderPost) && !actorEmail && !isLocal) {
      actorName = 'website';
    }

    try {
      // ─── Trusted-device auth (home-screen app) ────────────────────────────
      if (path === '/api/auth/device-token' && method === 'POST') return await mintDeviceTokenHandler(request, env, actorEmail);
      if (path === '/api/auth/device-token' && method === 'DELETE') return await revokeCurrentDeviceHandler(request, env);
      if (path === '/api/auth/verify' && method === 'GET') return await verifyTokenHandler(request, env, actorEmail, authDevice);
      if (path === '/api/auth/devices' && method === 'GET') return await listDevicesHandler(env, actorEmail);
      const devicePatchMatch = path.match(/^\/api\/auth\/devices\/(\d+)$/);
      if (devicePatchMatch && method === 'PATCH') return await renameDeviceHandler(request, env, actorEmail, Number(devicePatchMatch[1]));
      if (path.match(/^\/api\/auth\/devices\/\d+\/revoke$/) && method === 'POST') return await revokeDeviceHandler(request, env, actorEmail, path);
      if (path === '/api/auth/revoke-all' && method === 'POST') return await revokeAllDevicesHandler(env, actorEmail);

      if (path === '/api/orders' && method === 'POST')  return await createOrder(request, env, ctx, actorName);
      if (path === '/api/orders' && method === 'GET')   return await listOrders(request, env, actorName);
      if (path === '/api/stats'  && method === 'GET')   return await getStats(env, actorName);
      if (path === '/api/products' && method === 'GET') return await listProducts(env, url.searchParams.get('include_hidden') === '1' && !!actorEmail);
      if (isPublicUploadsGet) return await serveUploadedImage(path, env);
      if (path === '/api/upload' && method === 'POST') return await uploadImage(request, env, url, isLocal);
      if (path === '/api/products' && method === 'POST') return await createProduct(request, env, actorName);
      if (path === '/api/inventory' && method === 'GET') return await listInventory(env, request);
      if (path === '/api/inventory' && method === 'POST') return await createInventory(request, env, actorName);
      // /api/inventory/lookup must be matched BEFORE the /api/inventory/:id regex below
      if (path === '/api/inventory/lookup' && method === 'GET') return await lookupInventoryByCode(request, env, actorName);
      // Scan audit trail (must also precede the :id regex)
      if (path === '/api/inventory/scan-history' && method === 'GET') return await listScanHistory(request, env);
      // External-source enrichment lookups
      if (path === '/api/inventory/lookup-ingredient' && method === 'GET') return await lookupIngredientUsda(request, env);
      if (path === '/api/inventory/enrich' && method === 'GET') return await enrichInventoryOff(request, env, actorName);

      // Ingredient groups (must precede the /api/inventory/:id regex below)
      if (path === '/api/inventory/groups' && method === 'GET') return await listInventoryGroups(env);
      if (path === '/api/inventory/groups' && method === 'POST') return await createInventoryGroup(request, env);
      const igm = path.match(/^\/api\/inventory\/groups\/([A-Za-z0-9_-]+)$/);
      if (igm && method === 'PATCH') return await updateInventoryGroup(igm[1], request, env, actorName);

      const obm = path.match(/^\/api\/public\/orders\/(\d+)\/balance$/);
      if (obm && method === 'GET') return await getPublicOrderBalance(Number(obm[1]), url, env);

      const om = path.match(/^\/api\/orders\/(\d+)$/);
      if (om) {
        const id = Number(om[1]);
        if (method === 'GET')    return await getOrder(id, env, actorName);
        if (method === 'PATCH')  return await updateOrder(id, request, env, ctx, actorName);
        if (method === 'DELETE') {
          const permanent = url.searchParams.get('permanent') === 'true';
          return permanent
            ? await deleteOrder(id, env, actorName)
            : await cancelOrder(id, env, actorName);
        }
      }

      const mpm = path.match(/^\/api\/orders\/(\d+)\/mark-paid$/);
      if (mpm && method === 'POST') {
        return await markOrderPaid(Number(mpm[1]), request, env, ctx);
      }

      const bpm = path.match(/^\/api\/orders\/(\d+)\/balance-paid$/);
      if (bpm && method === 'POST') {
        return await markOrderBalancePaid(Number(bpm[1]), request, env, ctx);
      }

      const grm = path.match(/^\/api\/orders\/(\d+)\/generate-receipt$/);
      if (grm && method === 'POST') {
        return await generateReceiptForOrder(Number(grm[1]), request, env, ctx, actorName);
      }

      const paym = path.match(/^\/api\/orders\/(\d+)\/payable$/);
      if (paym && method === 'GET') {
        return await getOrderPayable(Number(paym[1]), request, env);
      }

      const psm = path.match(/^\/api\/orders\/(\d+)\/payment-status$/);
      if (psm && method === 'GET') {
        return await getOrderPaymentStatus(Number(psm[1]), env);
      }

      const dm = path.match(/^\/api\/orders\/(\d+)\/deduct$/);
      if (dm && method === 'POST') {
        return await deductOrderInventory(Number(dm[1]), env, actorName);
      }

      // On-demand label generation for a single order
      const glm = path.match(/^\/api\/orders\/(\d+)\/generate-labels$/);
      if (glm && method === 'POST') {
        const id = Number(glm[1]);
        return await generateLabelsForOrderById(id, env);
      }

      // Bulk backfill labels for ALL past orders
      if (path === '/api/orders/backfill-labels' && method === 'POST') {
        return await backfillAllOrderLabels(env);
      }

      const stm = path.match(/^\/api\/orders\/(\d+)\/send-statement$/);
      if (stm && method === 'POST') {
        return await sendOrderStatement(Number(stm[1]), env, actorName);
      }
      if (path === '/api/orders/send-statements' && method === 'POST') {
        return await sendOverdueStatements(env, actorName);
      }

      // Receipt backfill: orders with an email but no successful receipt
      if (path === '/api/orders/missing-receipts' && method === 'GET') {
        return await listOrdersMissingReceipts(request, env);
      }
      if (path === '/api/orders/send-receipts' && method === 'POST') {
        return await sendReceiptsForOrders(request, env, actorName);
      }

      const pm = path.match(/^\/api\/products\/([A-Za-z0-9_-]+)$/);
      if (pm) {
        const id = pm[1];
        if (method === 'GET')    return await getProduct(id, env);
        if (method === 'PATCH')  return await updateProduct(id, request, env, actorName);
        if (method === 'DELETE') return await deleteProduct(id, env, actorName);
      }

      if (path === '/api/gallery' && method === 'GET') return await listGallery(env);
      if (path === '/api/gallery/all' && method === 'GET') return await listGalleryAdmin(env);
      if (path === '/api/gallery' && method === 'POST') return await createGalleryPhoto(request, env, actorName);

      const gm = path.match(/^\/api\/gallery\/([A-Za-z0-9_-]+)$/);
      if (gm) {
        const id = gm[1];
        if (method === 'PATCH')  return await updateGalleryPhoto(id, request, env, actorName);
        if (method === 'DELETE') return await deleteGalleryPhoto(id, env, actorName);
      }

      if (path === '/api/slideshow' && method === 'GET') return await listSlideshow(env);
      if (path === '/api/slideshow/all' && method === 'GET') return await listSlideshowAdmin(env);
      if (path === '/api/slideshow' && method === 'POST') return await createSlideshowSlide(request, env, actorName);

      const sm = path.match(/^\/api\/slideshow\/([A-Za-z0-9_-]+)$/);
      if (sm) {
        const id = sm[1];
        if (method === 'PATCH')  return await updateSlideshowSlide(id, request, env, actorName);
        if (method === 'DELETE') return await deleteSlideshowSlide(id, env);
      }

      if (path === '/api/site' && method === 'GET') return await getSiteContent(env);
      if (path === '/api/site' && method === 'PUT') return await putSiteContent(request, env, actorName);
      if (path === '/api/testimonials' && method === 'GET') return await listTestimonials(env);
      if (path === '/api/testimonials' && method === 'POST') return await createTestimonial(request, env, actorName);

      const tm = path.match(/^\/api\/testimonials\/([A-Za-z0-9_-]+)$/);
      if (tm) {
        const id = tm[1];
        if (method === 'PATCH')  return await updateTestimonial(id, request, env, actorName);
        if (method === 'DELETE') return await deleteTestimonial(id, env, actorName);
      }

      const im = path.match(/^\/api\/inventory\/([A-Za-z0-9_-]+)$/);
      if (im) {
        const id = im[1];
        if (method === 'GET')    return await getInventoryItem(id, env);
        if (method === 'PATCH')  return await updateInventoryItem(id, request, env, actorName);
        if (method === 'DELETE') return await deleteInventoryItem(id, env, actorName);
      }

      const ia = path.match(/^\/api\/inventory\/([A-Za-z0-9_-]+)\/adjust$/);
      if (ia && method === 'POST') return await adjustInventoryItem(ia[1], request, env, actorName);

      const ish = path.match(/^\/api\/inventory\/([A-Za-z0-9_-]+)\/scan-history$/);
      if (ish && method === 'GET') return await itemScanHistory(ish[1], request, env);

      if (path === '/api/labels/print-logs' && method === 'GET') {
        return await listLabelPrintLogs(url, env);
      }

      const lpm = path.match(/^\/api\/labels\/([A-Za-z0-9_-]+)\/prints$/);
      if (lpm && method === 'POST') {
        return await recordLabelPrint(lpm[1], request, env, actorName);
      }

      const lm = path.match(/^\/api\/labels\/([A-Za-z0-9_-]+)$/);
      if (lm) {
        const id = lm[1];
        if (method === 'GET')    return await getLabelTemplate(id, env);
        if (method === 'PATCH')  return await updateLabelTemplate(id, request, env, actorName);
        if (method === 'DELETE') return await deleteLabelTemplate(id, env, actorName);
      }

      // Customer merge/duplicates — MUST be before the :id route below
      if (method === 'POST' && path === '/api/customers/merge')             return mergeCustomers(request, env, ctx, actorName);
      if (method === 'POST' && path.match(/^\/api\/customers\/merge\/([^/]+)\/reverse$/))
        return reverseMerge(path.match(/^\/api\/customers\/merge\/([^/]+)\/reverse$/)[1], request, env, actorName);
      if (method === 'GET' && path === '/api/customers/duplicates')          return listDuplicates(env);

      const cm = path.match(/^\/api\/customers\/([A-Za-z0-9_-]+)$/);
      if (cm) {
        const id = cm[1];
        if (method === 'GET')    return await getCustomer(id, env);
        if (method === 'PATCH')  return await updateCustomer(id, request, env, actorName);
        if (method === 'DELETE') return await deleteCustomer(id, env, actorName);
      }

      if (path === '/api/customers' && method === 'GET') return await listCustomers(env);
      if (path === '/api/customers' && method === 'POST') return await createCustomer(request, env, actorName);
      if (path === '/api/payments' && method === 'GET') return await listPayments(request, env);
      if (path === '/api/payments' && method === 'POST') return await createPayment(request, env, actorName);
      const payDelete = path.match(/^\/api\/payments\/([^/]+)$/);
      if (payDelete && method === 'DELETE') return await deletePayment(payDelete[1], env, actorName);
      // Own verb and own path: a restore must never be reachable by, or
      // confusable with, the deactivate above.
      const payRestore = path.match(/^\/api\/payments\/([^/]+)\/restore$/);
      if (payRestore && method === 'POST') return await restorePayment(payRestore[1], env, actorName);

      if (path === '/api/quote-accessories' && method === 'GET')  return await listQuoteAccessories(url, env);
      if (path === '/api/quote-accessories' && method === 'POST') return await createQuoteAccessory(request, env);
      const qaccM = path.match(/^\/api\/quote-accessories\/([^/]+)$/);
      if (qaccM && method === 'PATCH')  return await updateQuoteAccessory(qaccM[1], request, env);
      if (qaccM && method === 'DELETE') return await deleteQuoteAccessory(qaccM[1], env);

      if (path === '/api/quotes' && method === 'POST') return await createQuote(request, env, ctx, actorName);
      if (path === '/api/quotes' && method === 'GET')  return await listQuotes(env);
      if (path === '/api/quotes/upload-image' && method === 'POST') return await uploadQuoteImage(request, env);

      const qhm = path.match(/^\/api\/quotes\/(\d+)\/html$/);
      if (qhm && method === 'GET') return await getQuoteDocumentHtml(Number(qhm[1]), env, url);

      const qem = path.match(/^\/api\/quotes\/(\d+)\/email$/);
      if (qem && method === 'POST') return await emailQuote(Number(qem[1]), env, ctx);

      const qdp = path.match(/^\/api\/quotes\/(\d+)\/payable-deposit$/);
      if (qdp && method === 'GET') return await getQuoteDepositPayable(Number(qdp[1]), request, env);

      const qdpaid = path.match(/^\/api\/quotes\/(\d+)\/deposit-paid$/);
      if (qdpaid && method === 'POST') return await quoteDepositPaid(Number(qdpaid[1]), request, env, ctx);

      const qpt = path.match(/^\/api\/quotes\/(\d+)\/public-thread$/);
      if (qpt && method === 'GET') return await getQuotePublicThread(Number(qpt[1]), request, env);

      const qpr = path.match(/^\/api\/quotes\/(\d+)\/public-reply$/);
      if (qpr && method === 'POST') return await postQuotePublicReply(Number(qpr[1]), request, env, ctx);

      const qmsg = path.match(/^\/api\/quotes\/(\d+)\/messages$/);
      if (qmsg) {
        const id = Number(qmsg[1]);
        if (method === 'GET') return await getAdminQuoteMessages(id, env);
        if (method === 'POST') return await sendAdminQuoteMessage(id, request, env);
      }

      const qim = path.match(/^\/api\/quotes\/(\d+)\/items$/);
      if (qim && method === 'POST') return await addQuoteItem(Number(qim[1]), request, env);

      const qiim = path.match(/^\/api\/quotes\/(\d+)\/items\/(\d+)$/);
      if (qiim && method === 'PATCH') return await updateQuoteItem(Number(qiim[1]), Number(qiim[2]), request, env);
      if (qiim && method === 'DELETE') return await deleteQuoteItemHandler(Number(qiim[1]), Number(qiim[2]), env);

      const qam = path.match(/^\/api\/quotes\/(\d+)\/accessories$/);
      if (qam && method === 'POST') return await addQuoteLineAccessory(Number(qam[1]), request, env);

      const qaam = path.match(/^\/api\/quotes\/(\d+)\/accessories\/(\d+)$/);
      if (qaam && method === 'PATCH')  return await updateQuoteLineAccessory(Number(qaam[1]), Number(qaam[2]), request, env);
      if (qaam && method === 'DELETE') return await deleteQuoteLineAccessory(Number(qaam[1]), Number(qaam[2]), env);

      const qm = path.match(/^\/api\/quotes\/(\d+)$/);
      if (qm) {
        const id = Number(qm[1]);
        if (method === 'GET')    return await getQuote(id, env);
        if (method === 'PATCH')  return await updateQuote(id, request, env, ctx, actorName);
        if (method === 'DELETE') return await deleteQuote(id, env);
      }

      const qcm = path.match(/^\/api\/quotes\/(\d+)\/convert$/);
      if (qcm && method === 'POST') return await convertQuote(Number(qcm[1]), request, env, ctx, actorName);

      if (path === '/api/invoices' && method === 'POST') return await createInvoice(request, env, ctx, actorName);
      if (path === '/api/invoices' && method === 'GET')  return await listInvoices(request, env);

      const ivhm = path.match(/^\/api\/invoices\/(\d+)\/html$/);
      if (ivhm && method === 'GET') return await getInvoiceDocumentHtml(Number(ivhm[1]), env, url);

      const ivsend = path.match(/^\/api\/invoices\/(\d+)\/send$/);
      if (ivsend && method === 'POST') return await emailInvoice(Number(ivsend[1]), env, ctx);

      const ivvoid = path.match(/^\/api\/invoices\/(\d+)\/void$/);
      if (ivvoid && method === 'POST') return await voidInvoice(Number(ivvoid[1]), env);

      const ivpay = path.match(/^\/api\/invoices\/(\d+)\/payable$/);
      if (ivpay && method === 'GET') return await getInvoicePayable(Number(ivpay[1]), request, env);

      const ivpaid = path.match(/^\/api\/invoices\/(\d+)\/paid$/);
      if (ivpaid && method === 'POST') return await invoicePaid(Number(ivpaid[1]), request, env, ctx);

      const ivim = path.match(/^\/api\/invoices\/(\d+)\/items$/);
      if (ivim && method === 'POST') return await addInvoiceItem(Number(ivim[1]), request, env);

      const iviim = path.match(/^\/api\/invoices\/(\d+)\/items\/(\d+)$/);
      if (iviim && method === 'PATCH') return await updateInvoiceItem(Number(iviim[1]), Number(iviim[2]), request, env);
      if (iviim && method === 'DELETE') return await deleteInvoiceItem(Number(iviim[1]), Number(iviim[2]), env);

      const ivm = path.match(/^\/api\/invoices\/(\d+)$/);
      if (ivm) {
        const id = Number(ivm[1]);
        if (method === 'GET')    return await getInvoice(id, env);
        if (method === 'PATCH')  return await updateInvoice(id, request, env);
        if (method === 'DELETE') return await deleteInvoice(id, env);
      }

      if (path === '/api/receipts' && method === 'GET') return await listReceipts(request, env);
      const rm = path.match(/^\/api\/receipts\/([^/]+)$/);
      if (rm && method === 'GET') return await getReceipt(rm[1], env);
      const rhm = path.match(/^\/api\/receipts\/([^/]+)\/html$/);
      if (rhm && method === 'GET') return await getReceiptHtml(rhm[1], env, url);
      const rsm = path.match(/^\/api\/receipts\/([^/]+)\/resend$/);
      if (rsm && method === 'POST') return await resendReceipt(rsm[1], request, env, ctx, actorName);

      if (path === '/api/labels' && method === 'GET') return await listLabelTemplates(env);
      if (path === '/api/labels' && method === 'POST') return await createLabelTemplate(request, env, actorName);
      if (path === '/api/public/payment-options' && method === 'GET') return await getPublicPaymentOptions(env);
      if (path === '/api/profile' && method === 'GET') return await getProfile(env);
      if (path === '/api/profile' && method === 'PUT') return await updateProfile(request, env, actorName);
      if (path === '/api/seed/reset' && method === 'POST') return await resetSeed(env, actorName);

      // ─── Costing rates & thresholds ──────────────────────────────────────────
      if (path === '/api/costing/settings' && method === 'GET') return await getCostingSettings(env);
      if (path === '/api/costing/settings' && method === 'PATCH') return await updateCostingSettings(request, env);

      // ─── AI Chat Concierge & Support Messages Inbox (@muy-rico.com) ──────────
      if (path === '/api/chat' && method === 'POST') return await handlePublicChat(request, env);
      if (path === '/api/support-messages' && method === 'POST') return await createSupportMessage(request, env, ctx);
      if (path === '/api/support-messages' && method === 'GET') return await listSupportMessages(env, url);
      const smReplyMatch = path.match(/^\/api\/support-messages\/(\d+)\/reply$/);
      if (smReplyMatch && method === 'POST') return await replySupportMessage(Number(smReplyMatch[1]), request, env);
      const smMatch = path.match(/^\/api\/support-messages\/(\d+)$/);
      if (smMatch) {
        if (method === 'PATCH') return await updateSupportMessage(Number(smMatch[1]), request, env);
        if (method === 'DELETE') return await deleteSupportMessage(Number(smMatch[1]), env);
      }

      // ─── Weekly Sale & Rotating Drop ─────────────────────────────────────────
      if (path === '/api/weekly-drops/current' && method === 'GET') return await getCurrentWeeklyDrop(env, url);
      if (isPublicPaymentFailedPost) return await handlePublicPaymentFailed(request, env, ctx);
      if (isInternalPaymentFailedPost) return await handleInternalPaymentFailed(request, env, ctx);
      if (path === '/api/payments/health' && method === 'GET') return await handleAdminPaymentHealth(env);
      const payLinkMatch = path.match(/^\/api\/orders\/(\d+)\/pay-link$/);
      if (payLinkMatch && method === 'POST') return await handleAdminCreateOrderPayLink(Number(payLinkMatch[1]), env);
      const refundMatch = path.match(/^\/api\/orders\/(\d+)\/refund$/);
      if (refundMatch && method === 'POST') return await handleAdminRefundOrder(Number(refundMatch[1]), request, env, ctx, actorName);
      if (path === '/api/weekly-drops/current/order' && method === 'POST') return await createWeeklyDropOrder(request, env, actorName);
      if (path === '/api/weekly-drops/notify' && method === 'POST') return await subscribeWeeklyDrop(request, env);
      if (path === '/api/weekly-drops/track' && method === 'POST') return await trackWeeklyDropEvent(request, env);
      if (path === '/api/weekly-drops/subscribers' && method === 'GET') return await listWeeklyDropSubscribers(env);
      if (path === '/api/weekly-drops' && method === 'GET') return await listWeeklyDrops(env);
      if (path === '/api/weekly-drops' && method === 'POST') return await createWeeklyDrop(request, env);
      if (path === '/api/storefront-mode' && method === 'PUT') return await updateStorefrontMode(request, env);
      const wdptm = path.match(/^\/api\/weekly-drops\/([A-Za-z0-9_-]+)\/preview-token$/);
      if (wdptm && method === 'GET') return await getWeeklyDropPreviewToken(wdptm[1], env);
      const wdam = path.match(/^\/api\/weekly-drops\/([A-Za-z0-9_-]+)\/analytics$/);
      if (wdam && method === 'GET') return await getWeeklyDropAnalytics(wdam[1], env);
      const wdom = path.match(/^\/api\/weekly-drops\/([A-Za-z0-9_-]+)\/orders$/);
      if (wdom && method === 'GET') return await listWeeklyDropOrders(wdom[1], env);
      const wdm = path.match(/^\/api\/weekly-drops\/([A-Za-z0-9_-]+)$/);
      if (wdm) {
        if (method === 'PATCH') return await updateWeeklyDrop(wdm[1], request, env);
        if (method === 'DELETE') return await deleteWeeklyDrop(wdm[1], env);
      }

      // ─── Coqui Prints Storefront & Custom Print Requests ─────────────────────
      if (path === '/api/prints' && method === 'GET') return await listPublicPrints(env);
      if (path === '/api/prints/upload-image' && method === 'POST') return await uploadPrintRequestImage(request, env);
      if (path === '/api/prints/requests' && method === 'POST') return await createPrintRequest(request, env, ctx);
      if (path === '/api/prints/requests' && method === 'GET') return await listPrintRequests(env, url);
      const prm = path.match(/^\/api\/prints\/requests\/(\d+)$/);
      if (prm) {
        if (method === 'PATCH') return await updatePrintRequest(Number(prm[1]), request, env);
        if (method === 'DELETE') return await deletePrintRequest(Number(prm[1]), env);
      }

      // ─── Market Day POS & WisePOS E Terminal ─────────────────────────────────
      if (path === '/api/market/items' && method === 'GET') return await listMarketItems(env, url);
      if (path === '/api/market/items' && method === 'POST') return await createMarketItem(request, env);
      if (path === '/api/market/items/import-from-menu' && method === 'POST') return await importMarketItemsFromMenu(request, env);
      const mim = path.match(/^\/api\/market\/items\/([A-Za-z0-9_-]+)$/);
      if (mim) {
        if (method === 'PATCH') return await updateMarketItem(mim[1], request, env, actorName);
        if (method === 'DELETE') return await deleteMarketItem(mim[1], env);
      }

      if (path === '/api/market/stock-logs' && method === 'GET') return await listMarketStockLogs(url, env);

      if (path === '/api/market/settings' && method === 'GET') return await getMarketSettings(env);
      if (path === '/api/market/settings' && method === 'PATCH') return await updateMarketSettings(request, env);

      if (path === '/api/market/expenses' && method === 'GET') return await listMarketExpenses(url, env);
      const mem = path.match(/^\/api\/market\/expenses\/(\d{4}-\d{2}-\d{2})$/);
      if (mem && method === 'PUT') return await upsertMarketExpense(mem[1], request, env);

      if (path === '/api/market/terminal/readers' && method === 'GET') return await listMarketTerminalReaders(url, env);
      if (path === '/api/market/terminal/readers' && method === 'POST') return await registerMarketTerminalReader(request, env);
      if (path === '/api/market/terminal/tipping-status' && method === 'GET') return await getMarketTerminalTippingStatus(url, env);
      if (path === '/api/market/terminal/sync-tipping' && method === 'POST') return await syncMarketTerminalTipping(request, env);

      if (path === '/api/market/sales' && method === 'GET') return await listMarketSales(url, env);
      if (path === '/api/market/sales' && method === 'POST') return await createMarketSale(request, env, ctx, actorName, isLocal);
      if (path === '/api/market/sales/test-data' && method === 'DELETE') return await clearMarketTestSales(env);

      const mssm = path.match(/^\/api\/market\/sales\/(\d+)\/(terminal-status|simulate-tap|cancel-terminal|stripe-paid|send-receipt|void)$/);
      if (mssm) {
        const saleId = Number(mssm[1]);
        const action = mssm[2];
        if (action === 'terminal-status' && method === 'GET') return await getMarketTerminalStatus(saleId, url, env, ctx, isLocal);
        if (action === 'simulate-tap' && method === 'POST') return await simulateMarketTap(saleId, request, env, ctx, isLocal);
        if (action === 'cancel-terminal' && method === 'POST') return await cancelMarketTerminalSale(saleId, env);
        if (action === 'stripe-paid' && method === 'POST') return await handleMarketStripePaidWebhook(saleId, request, env, ctx, isLocal);
        if (action === 'send-receipt' && method === 'POST') return await sendMarketReceiptEndpoint(saleId, request, env, isLocal);
        if (action === 'void' && method === 'POST') return await voidMarketSale(saleId, request, env, actorName);
      }

      return json({ error: 'Not found' }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: 'Server error', detail: String(err) }, 500);
    }
  },

  async email(message, env, ctx) {
    await handleInboundEmail(message, env, ctx);
  },

  async scheduled(event, env, ctx) {
    const nowIso = new Date().toISOString();
    // 1. Expire stale 15-minute weekly drop holds so stock & waves open back up
    await env.DB.prepare(
      "UPDATE weekly_drop_reservations SET status = 'expired' WHERE status = 'held' AND expires_at <= ?"
    ).bind(nowIso).run();

    // 2. One-time stuck-in-checkout alert for orders awaiting payment >= 15 minutes
    try {
      const { results: stuckOrders } = await env.DB.prepare(`
        SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email
        FROM orders o
        LEFT JOIN customers c ON c.id = o.customer_id
        WHERE o.status = 'awaiting_payment'
          AND o.payment_status != 'paid'
          AND o.created_at <= datetime('now', '-15 minutes')
          AND o.created_at >= datetime('now', '-24 hours')
        ORDER BY o.created_at ASC
        LIMIT 20
      `).all();

      for (const ord of (stuckOrders || [])) {
        const dedupeKey = `abandoned:order:${ord.id}`;
        const seen = await wasRecentlyAlerted(env, dedupeKey, null);
        if (seen) continue;
        const token = await ensurePayToken(env, ord);
        const payUrl = statementPayUrl(ord, token);
        await recordAndDispatchPaymentAlert(
          env,
          {
            kind: 'abandoned_checkout',
            dedupeKey,
            entityType: 'order',
            entityId: ord.id,
            provider: ord.payment_method || 'checkout',
            stage: 'abandoned_15m',
            customerName: ord.customer_name || '',
            customerEmail: ord.email || '',
            customerPhone: ord.phone || '',
            amountCents: ord.total_cents,
            itemsSummary: summarizeOrderItems(ord.items_json),
            pickupLabel: [ord.pickup_date, ord.pickup_time].filter(Boolean).join(' '),
            payUrl,
          },
          { dedupeWindowMinutes: null }
        );
      }
    } catch (err) {
      console.error('Stuck-in-checkout alert check failed:', err);
    }

    // 3. Keep awaiting_payment orders (including weekly drops) for 24h so owners can recover them
    //    Inventory holds already expired at 15 min above.
    await env.DB.prepare(
      "DELETE FROM order_events WHERE order_id IN (SELECT id FROM orders WHERE status = 'awaiting_payment' AND created_at < datetime('now', '-24 hours'))"
    ).run();
    await env.DB.prepare(
      "DELETE FROM orders WHERE status = 'awaiting_payment' AND created_at < datetime('now', '-24 hours')"
    ).run();
    await env.DB.prepare(
      "DELETE FROM payment_alert_log WHERE created_at < datetime('now', '-90 days')"
    ).run();

    // 4. Automated payment health check every 6 hours (on the hour)
    const schedDate = new Date(event?.scheduledTime || Date.now());
    if (schedDate.getUTCMinutes() === 0 && schedDate.getUTCHours() % 6 === 0) {
      try {
        const healthRes = await checkoutApiFetch(env, '/health/payments');
        let health = null;
        if (healthRes) {
          health = await healthRes.json().catch(() => null);
        }
        if (!healthRes || !healthRes.ok || !health || !health.ok) {
          const issues = Array.isArray(health?.issues) && health.issues.length
            ? health.issues
            : [`Checkout health check unreachable (HTTP ${healthRes ? healthRes.status : 'no_binding'})`];
          await recordAndDispatchPaymentAlert(
            env,
            {
              kind: 'health_check',
              dedupeKey: `health:${normalizeAlertCode(issues.join('|'))}`,
              entityType: 'system',
              entityId: null,
              provider: 'system',
              stage: 'health_check',
              errorCode: 'health_check_failed',
              errorMessage: issues.join('; ').slice(0, 300),
              issues,
              checkedAt: health?.checked_at || new Date().toISOString(),
            },
            { dedupeWindowMinutes: 360 }
          );
        }
      } catch (err) {
        console.error('Scheduled payment health check failed:', err);
      }
    }
  },
};

/** Read a single cookie value from the request Cookie header. */
function cookieValue(request, name) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
  return match ? match[1] : null;
}

/**
 * LEGACY fallback only (used when ACCESS_TEAM_DOMAIN/ACCESS_AUD are unset).
 * Decodes the Access JWT payload WITHOUT verifying the signature — the token is
 * forgeable by any client, so this must never be the sole identity source once
 * hardening is configured. Prefer verifyAccessJwt().
 */
function emailFromAccessCookie(request) {
  const token = cookieValue(request, 'CF_Authorization');
  if (!token) return null;
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const decoded = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return decoded.email || null;
  } catch {
    return null;
  }
}

// ─── Trusted-device auth handlers (home-screen app) ──────────────────────────

function describeUserAgent(ua) {
  if (!ua) return 'Device';
  let device = 'Device';
  if (/iPad/i.test(ua)) device = 'iPad';
  else if (/iPhone|iPod/i.test(ua)) device = 'iPhone';
  else if (/Android/i.test(ua)) device = 'Android';
  else if (/Macintosh|Mac OS X/i.test(ua)) device = 'Mac';
  else if (/Windows/i.test(ua)) device = 'Windows';
  else if (/Linux/i.test(ua)) device = 'Linux';

  let browser = 'Browser';
  if (/Edg|EdgiOS|EdgA/i.test(ua)) browser = 'Edge';
  else if (/CriOS|Chrome/i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox/i.test(ua)) browser = 'Firefox';
  else if (/Safari/i.test(ua)) browser = 'Safari';

  return `${device} · ${browser}`;
}

async function mintDeviceTokenHandler(request, env, actorEmail) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  const body = await request.json().catch(() => ({}));
  const label = typeof body.label === 'string' && body.label.trim()
    ? body.label.trim().slice(0, 100)
    : describeUserAgent(request.headers.get('User-Agent'));
  const { id, token, expiresAt } = await mintDeviceToken(env, actorEmail, label);
  return json({ id, token, expiresAt, email: actorEmail, label, ttlDays: TOKEN_TTL_DAYS });
}

async function verifyTokenHandler(request, env, actorEmail, authDevice = null) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  let record = authDevice;
  if (!record) {
    const bearer = (request.headers.get('Authorization') || '').trim();
    if (bearer.toLowerCase().startsWith('bearer ')) {
      record = await resolveDeviceToken(env, bearer.slice(7).trim());
    }
  }
  if (record) {
    return json({
      email: record.email,
      id: record.id,
      label: record.label,
      expiresAt: record.expiresAt,
      ttlDays: TOKEN_TTL_DAYS,
    });
  }
  return json({
    email: actorEmail,
    id: null,
    label: null,
    expiresAt: null,
    ttlDays: TOKEN_TTL_DAYS,
  });
}

async function listDevicesHandler(env, actorEmail) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  return json({ devices: await listDevices(env, actorEmail) });
}

async function renameDeviceHandler(request, env, actorEmail, id) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  const body = await request.json().catch(() => ({}));
  const label = typeof body.label === 'string' ? body.label.trim().slice(0, 100) : '';
  if (!label) return json({ error: 'Device name is required' }, 400);
  const ok = await renameDevice(env, actorEmail, id, label);
  if (!ok) return json({ error: 'Device not found' }, 404);
  return json({ ok: true, id, label });
}

async function revokeDeviceHandler(request, env, actorEmail, path) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  const id = Number(path.match(/\/api\/auth\/devices\/(\d+)\/revoke/)[1]);
  const ok = await revokeDevice(env, actorEmail, id);
  return json({ ok });
}

async function revokeAllDevicesHandler(env, actorEmail) {
  if (!actorEmail) return json({ error: 'Unauthorized' }, 401);
  await revokeAllDevices(env, actorEmail);
  return json({ ok: true });
}

async function revokeCurrentDeviceHandler(request, env) {
  const bearer = (request.headers.get('Authorization') || '').trim();
  const raw = bearer.toLowerCase().startsWith('bearer ') ? bearer.slice(7).trim() : '';
  const record = await resolveDeviceToken(env, raw);
  if (!record) return json({ error: 'Unauthorized' }, 401);
  await revokeDevice(env, record.email, record.id);
  return json({ ok: true });
}

function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS, ...extra },
  });
}



// Optional catalog price enforcement. Enable with ENFORCE_CATALOG_PRICES=1.
// Confirms each line item's unit price equals the product's catalog price or one
// of its pack prices. Items whose product is unknown/inactive are recorded but
// NOT rejected, so a stale static fallback can never block a real order.
// Returns { ok, mismatches, unknown }.
async function verifyCatalogPrices(env, items) {
  let parsed = items;
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed); } catch { parsed = []; }
  }
  if (!Array.isArray(parsed)) return { ok: true, mismatches: [], unknown: [] };

  const ids = [...new Set(parsed.map((i) => i && i.productId).filter(Boolean))];
  if (!ids.length) return { ok: true, mismatches: [], unknown: [] };

  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT id, name, price, pack_sizes, active FROM products WHERE id IN (${placeholders})`
  ).bind(...ids).all();
  const byId = new Map((results || []).map((r) => [String(r.id), r]));

  const mismatches = [];
  const unknown = [];
  for (const item of parsed) {
    const price = Number(item && item.price);
    const pid = item && item.productId;
    if (!pid) { unknown.push(item && item.name); continue; }
    const prod = byId.get(String(pid));
    if (!prod || Number(prod.active) === 0) { unknown.push(item && item.name); continue; }
    const packs = safeJsonParse(prod.pack_sizes, []) || [];
    const allowed = [Number(prod.price), ...packs.map((p) => Number(p && p.price))].filter(Number.isFinite);
    if (!Number.isFinite(price) || !allowed.some((a) => Math.abs(a - price) < 0.005)) {
      mismatches.push({ name: item && item.name, productId: pid, price, allowed });
    }
  }
  return { ok: mismatches.length === 0, mismatches, unknown };
}

async function createOrder(request, env, ctx, actor) {
  const body = await request.json();
  for (const f of ['customer_name', 'pickup_date', 'items_json', 'payment_method']) {
    if (!body[f]) return json({ error: `Missing field: ${f}` }, 400);
  }
  if (!ALLOWED_PAYMENT.includes(body.payment_method)) {
    return json({ error: `Invalid payment_method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }
  if (body.payment_status && !ALLOWED_PAYSTAT.includes(body.payment_status)) {
    return json({ error: `Invalid payment_status. Must be one of: ${ALLOWED_PAYSTAT.join(', ')}` }, 400);
  }
  if (body.status && !ALLOWED_STATUS.includes(body.status)) {
    return json({ error: `Invalid status. Must be one of: ${ALLOWED_STATUS.join(', ')}` }, 400);
  }
  if (body.source && !ALLOWED_SOURCE.includes(body.source)) {
    return json({ error: `Invalid source. Must be one of: ${ALLOWED_SOURCE.join(', ')}` }, 400);
  }

  const items = typeof body.items_json === 'string' ? body.items_json : JSON.stringify(body.items_json);

  // Optional: refuse orders whose line-item prices don't match the catalog.
  if (env.ENFORCE_CATALOG_PRICES === '1') {
    const check = await verifyCatalogPrices(env, items);
    if (!check.ok) {
      return json({ error: 'Item price does not match the current catalog', mismatches: check.mismatches }, 409);
    }
  }

  const customerId = getBodyField(body, 'customer_id') || null;
  // Hardening: ignore client-provided customer_id for website orders.
  // Website orders go through the email-based backfill below.
  const isWebsite = (body.source || 'in-person') === 'website';
  const rawCustomerId = isWebsite ? null : customerId;
  // Unauthenticated website orders can never self-declare as paid, nor skip the
  // payment step. Derive the effective initial state once and use it everywhere
  // (insert + notification/label guards) so client input can't influence it.
  const effectivePaymentStatus = isWebsite ? 'unpaid' : (body.payment_status || 'unpaid');
  const effectiveStatus = isWebsite ? 'awaiting_payment' : (body.status || 'pending');

  // Website backfill: link order to existing customer by email, or create one.
  let effectiveCustomerId = rawCustomerId;
  if (isWebsite && !effectiveCustomerId) {
    const emailNorm = normalizeEmail(body.email);
    if (emailNorm) {
      // Look up existing customer by normalized email
      const { results: existingCustomers } = await env.DB.prepare(
        'SELECT id, name, email_normalized FROM customers WHERE active = 1 AND email_normalized = ?'
      ).bind(emailNorm).all();

      if (existingCustomers.length > 0) {
        effectiveCustomerId = existingCustomers[0].id;
      } else {
        // Create a new customer from the website order data
        const custId = 'cust_web_' + Math.random().toString(36).slice(2, 9);
        const phoneNorm = normalizePhone(body.phone);
        await env.DB.prepare(`
          INSERT INTO customers (id, name, phone, email, email_normalized, phone_normalized, created_at, active)
          VALUES (?, ?, ?, ?, ?, ?, datetime('now'), 1)
        `).bind(
          custId,
          body.customer_name?.trim() || '',
          body.phone || null,
          body.email?.trim() || null,
          emailNorm,
          phoneNorm,
        ).run();
        effectiveCustomerId = custId;
      }
    } else {
      // No email on website order — log skip event (will happen after insert)
    }
  }

  const result = await env.DB.prepare(`
    INSERT INTO orders
      (customer_name, customer_id, phone, email, pickup_date, pickup_time,
       items_json, total_cents, subtotal_cents, discount_cents,
       payment_method, payment_status, status, notes, created_by, source, language, food_coloring)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    body.customer_name.trim(),
    effectiveCustomerId,
    body.phone || null,
    body.email?.trim() || null,
    body.pickup_date,
    body.pickup_time || null,
    items,
    Number(body.total_cents) || 0,
    body.subtotal_cents != null ? Number(body.subtotal_cents) : Number(body.total_cents) || 0,
    body.discount_cents != null ? Number(body.discount_cents) : 0,
    body.payment_method,
    effectivePaymentStatus,
    effectiveStatus,
    body.notes || null,
    actor,
    body.source || 'in-person',
    body.language || 'es',
    body.food_coloring?.trim() || null,
  ).run();

  const id = result.meta.last_row_id;
  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:created')
  `).bind(id, actor).run();

  // Log when a website order couldn't be linked due to missing email
  if (isWebsite && !effectiveCustomerId && !rawCustomerId) {
    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'customer_match_skipped')
    `).bind(id, 'system').run();
  }

  // Only fire notifications and labels for real orders (not awaiting_payment)
  if (effectiveStatus !== 'awaiting_payment') {
    ctx.waitUntil(notifyOrderCreated(env, body, id, actor));
    ctx.waitUntil(generateLabelsForOrder(env, id, body));
  }

  return json({ ok: true, id }, 201);
}



async function notifyOrderCreated(env, body, id, actor) {
  const customer = body.customer_name.trim();
  const total = body.total_cents ? '$' + (body.total_cents / 100).toFixed(2) : '—';
  const items = typeof body.items_json === 'string' ? body.items_json : JSON.stringify(body.items_json);
  let itemsStr = '';
  try { itemsStr = JSON.parse(items).map(i => `${i.qty}× ${i.name}`).join(', '); } catch { itemsStr = items; }
  const date = body.pickup_date || '—';
  const time = body.pickup_time || '—';
  const paymentLabel = body.payment_method.charAt(0).toUpperCase() + body.payment_method.slice(1);
  const msg = [
    `🆕 Order #${id}`,
    `👤 ${customer}`,
    `📦 ${itemsStr}`,
    `💰 ${total}`,
    `📅 ${date} ${time}`,
    `💳 ${paymentLabel}`,
    `🆔 #${id}`,
  ].join('\n');

  // Telegram
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }

  // Email
  if (env.EMAIL_RECIPIENT && env.RESEND_API_KEY) {
    notifyEmail(env, msg, id, { customer, itemsStr, total, date, time, paymentLabel, actor });
  }
}

// Legacy Telegram Markdown breaks the send (HTTP 400) on unescaped _ * ` [ in
// interpolated values (e.g. Stripe ids like cs_live_xxx). Escape only those.
function escapeTgMarkdown(s) {
  return String(s ?? '').replace(/([_*`\[])/g, '\\$1');
}

async function notifyTelegram(env, msg) {
  try {
    const chatIds = String(env.TELEGRAM_CHAT_ID).split(',').map(id => id.trim()).filter(Boolean);
    await Promise.all(chatIds.map(chat_id => 
      fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          chat_id,
          text: msg,
          parse_mode: 'Markdown',
        }),
      })
    ));
  } catch (e) { console.error('Telegram notify failed:', e); }
}

async function notifyEmail(env, msg, id, info = {}) {
  try {
    const emails = String(env.EMAIL_RECIPIENT).split(',').map(e => e.trim()).filter(Boolean);
    const html = `<div style="font-family: sans-serif; max-width: 480px; padding: 16px;">
  <h2 style="color: #333;">🆕 Order #${id}</h2>
  <table style="width: 100%; border-collapse: collapse;">
    <tr><td style="padding: 6px 0; color: #555; width: 100px;"><strong>Customer</strong></td><td style="padding: 6px 0;">${info.customer || ''}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Items</strong></td><td style="padding: 6px 0;">${info.itemsStr || ''}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Total</strong></td><td style="padding: 6px 0;">${info.total || ''}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Pickup</strong></td><td style="padding: 6px 0;">${info.date || ''} ${info.time || ''}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Payment</strong></td><td style="padding: 6px 0;">${info.paymentLabel || ''}</td></tr>
  </table>
  <p style="color: #999; font-size: 12px; margin-top: 16px;">Order #${id} · Muy Rico Bakery</p>
</div>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || "orders@muy-rico.com",
        to: emails,
        subject: `🆕 Order #${id} — New Muy Rico Order`,
        text: msg,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.error("Resend email failed:", res.status, err);
    }
  } catch (e) { console.error('Email notify failed:', e); }
}

async function notifyOrderRescheduled(env, order, oldDate, newDate) {
  const customer = (order.customer_name || '').trim();
  const msg = [
    `📅 Pickup date moved — MR-${order.id}`,
    `👤 ${customer}`,
    `📅 ${oldDate} → ${newDate}`,
  ].join('\n');

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
  if (env.EMAIL_RECIPIENT && env.RESEND_API_KEY) {
    await notifyRescheduleEmail(env, order, oldDate, newDate, msg);
  }
}

async function notifyRescheduleEmail(env, order, oldDate, newDate, msg) {
  try {
    const emails = String(env.EMAIL_RECIPIENT).split(',').map(e => e.trim()).filter(Boolean);
    const html = `<div style="font-family: sans-serif; max-width: 480px; padding: 16px;">
  <h2 style="color: #333;">📅 Order #${order.id} — Pickup Date Moved</h2>
  <table style="width: 100%; border-collapse: collapse;">
    <tr><td style="padding: 6px 0; color: #555; width: 110px;"><strong>Customer</strong></td><td style="padding: 6px 0;">${order.customer_name || ''}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Previous pickup</strong></td><td style="padding: 6px 0;">${oldDate}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>New pickup</strong></td><td style="padding: 6px 0;">${newDate}</td></tr>
  </table>
  <p style="color: #999; font-size: 12px; margin-top: 16px;">Order #${order.id} · Muy Rico Bakery</p>
</div>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || "orders@muy-rico.com",
        to: emails,
        subject: `📅 Order #${order.id} — Pickup Date Moved`,
        text: msg,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.error("Resend email failed:", res.status, err);
    }
  } catch (e) { console.error('Email notify failed:', e); }
}

async function listOrders(request, env, actor) {
  const sp = new URL(request.url).searchParams;
  const status  = sp.get('status');
  const payment = sp.get('payment');
  const paystat = sp.get('payment_status');
  const from    = sp.get('from');
  const to      = sp.get('to');
  const search  = sp.get('search');
  const limit = Math.min(Number(sp.get('limit')) || 200, 500);

  const where = [];
  const binds = [];
  if (status)  { where.push('status = ?');         binds.push(status); }
  if (payment) { where.push('payment_method = ?'); binds.push(payment); }
  if (paystat) { where.push('payment_status = ?'); binds.push(paystat); }
  if (from)    { where.push('pickup_date >= ?');   binds.push(from); }
  if (to)      { where.push('pickup_date <= ?');   binds.push(to); }
  if (search)  { where.push('(customer_name LIKE ? OR notes LIKE ?)'); binds.push(`%${search}%`, `%${search}%`); }

  // Default: hide awaiting_payment orders unless explicitly requested
  if (!status) {
    where.push('status != ?');
    binds.push('awaiting_payment');
  }

  const sql = `
    SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY o.pickup_date ASC, o.pickup_time ASC, o.created_at DESC
    LIMIT ?`;
  binds.push(limit);
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ orders: results }, 200);
}

async function getOrder(id, env, actor) {
  const order = await env.DB.prepare(
    "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
    "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
  ).bind(id).first();
  if (!order) return json({ error: 'Not found' }, 404);
  const { results: events } = await env.DB.prepare(
    'SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at ASC'
  ).bind(id).all();
  let refunds = [];
  try {
    const r = await env.DB.prepare(
      'SELECT * FROM order_refunds WHERE order_id = ? ORDER BY created_at DESC'
    ).bind(id).all();
    refunds = r?.results || [];
  } catch { /* table may not exist in older unit-test mocks */ }
  return json({ order, events, refunds }, 200);
}

async function updateOrder(id, request, env, ctx, actor) {
  const body = await request.json();
  const allowed = ['status', 'payment_status', 'notes', 'pickup_date', 'pickup_time', 'payment_method', 'payment_sub_method', 'food_coloring', 'customer_id', 'email', 'customer_name', 'language'];
  const sets = [], binds = [];
  for (const f of allowed) {
    if (body[f] === undefined) continue;
    if (f === 'payment_method' && !ALLOWED_PAYMENT.includes(body[f])) return json({ error: 'Invalid payment_method' }, 400);
    if (f === 'payment_status' && !ALLOWED_PAYSTAT.includes(body[f])) return json({ error: 'Invalid payment_status' }, 400);
    if (f === 'status' && !ALLOWED_STATUS.includes(body[f])) return json({ error: 'Invalid status' }, 400);
    if (f === 'email') { const v = String(body.email || '').trim(); if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return json({ error: 'Invalid email' }, 400); }
    if (f === 'language' && !['en', 'es'].includes(String(body.language))) return json({ error: 'Invalid language' }, 400);
    sets.push(`${f} = ?`); binds.push(body[f]);
  }

  // Items + totals edits — server-authoritative, validated before any write.
  let itemsChanged = false;
  let itemsCount = 0;
  if (body.items_json !== undefined || body.discount_cents !== undefined) {
    if (body.discount_cents !== undefined && (!Number.isInteger(body.discount_cents) || body.discount_cents < 0)) {
      return json({ error: 'Invalid discount_cents' }, 400);
    }
    const existing = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!existing) return json({ error: 'Not found' }, 404);
    const discountCents = body.discount_cents !== undefined ? body.discount_cents : (existing.discount_cents || 0);

    if (body.items_json !== undefined) {
      const itemsJson = typeof body.items_json === 'string' ? body.items_json : JSON.stringify(body.items_json);
      let items;
      try {
        items = JSON.parse(itemsJson);
      } catch {
        return json({ error: 'Invalid items_json' }, 400);
      }
      const check = validateOrderItems(items);
      if (!check.ok) return json({ error: check.error }, 400);
      const totals = computeOrderTotals(items, discountCents);
      sets.push('items_json = ?'); binds.push(JSON.stringify(items));
      sets.push('subtotal_cents = ?'); binds.push(totals.subtotalCents);
      sets.push('discount_cents = ?'); binds.push(totals.discountCents);
      sets.push('total_cents = ?'); binds.push(totals.totalCents);
      itemsChanged = true;
      itemsCount = items.length;
    } else {
      const subtotalCents = existing.subtotal_cents ?? existing.total_cents ?? 0;
      const clamped = Math.min(Math.max(Math.round(discountCents), 0), subtotalCents);
      sets.push('discount_cents = ?'); binds.push(clamped);
      sets.push('total_cents = ?'); binds.push(subtotalCents - clamped);
    }
  }

  // Backfill the email from the linked customer if one is being set
  // (and the caller didn't already provide an email).
  if (body.customer_id !== undefined && body.email === undefined) {
    const cust = await env.DB.prepare('SELECT email FROM customers WHERE id = ?').bind(body.customer_id).first();
    const cemail = cust && cust.email ? String(cust.email).trim() : '';
    if (cemail) {
      sets.push('email = ?'); binds.push(cemail);
    }
  }

  if (!sets.length) return json({ error: 'Nothing to update' }, 400);

  // Pickup date move: validate first, and capture the old date for the audit event.
  let pickupMoved = null;
  let orderForNotify = null;
  if (body.pickup_date !== undefined) {
    const check = validatePickupDate(body.pickup_date);
    if (!check.ok) return json({ error: check.error }, 400);
    const existing = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!existing) return json({ error: 'Not found' }, 404);
    if (existing.pickup_date !== body.pickup_date) {
      pickupMoved = { old: existing.pickup_date, new: body.pickup_date };
      orderForNotify = existing;
    }
  }

  binds.push(id);
  const updateStmt = env.DB.prepare(`UPDATE orders SET ${sets.join(', ')} WHERE id = ?`).bind(...binds);

  // When marking unpaid, deactivate all payments so they don't inflate totals.
  // Batched WITH the order update, never after it. As two separate committed
  // statements a failure in between left the order 'unpaid' while its payments
  // stayed active=1: revenue still counted them, so the dashboard reported the
  // number the owner was trying to void, and the confirm dialog's promise that
  // they "will no longer count toward revenue" was false. That is the mirror
  // image of the over-collection this branch fixed.
  const voidPayments = body.payment_status === 'unpaid'
    ? env.DB.prepare(`UPDATE payments SET active = 0 WHERE order_id = ? AND active = 1`).bind(id)
    : null;

  const r = voidPayments
    ? (await env.DB.batch([updateStmt, voidPayments]))[0]
    : await updateStmt.run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);

  // Keep the latest recorded payment in sync when the method is corrected
  if (body.payment_method !== undefined) {
    const latest = await env.DB.prepare(
      `SELECT id FROM payments WHERE order_id = ? AND active = 1 ORDER BY created_at DESC, id DESC LIMIT 1`
    ).bind(id).first();
    if (latest) {
      await env.DB.prepare(
        `UPDATE payments SET method = ?, method_details = COALESCE(?, method_details) WHERE id = ?`
      ).bind(body.payment_method, body.payment_sub_method ?? null, latest.id).run();
      await env.DB.prepare(
        `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:payment_method_corrected')`
      ).bind(id, actor).run();
    }
  }

  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:updated')
  `).bind(id, actor).run();

  if (itemsChanged) {
    await env.DB.prepare(
      'INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)'
    ).bind(id, actor, `order:items_changed: ${itemsCount} items`).run();
  }

  if (pickupMoved) {
    await env.DB.prepare(
      'INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)'
    ).bind(id, actor, pickupChangeEvent(pickupMoved.old, pickupMoved.new)).run();
    ctx.waitUntil(notifyOrderRescheduled(env, orderForNotify, pickupMoved.old, pickupMoved.new));
  }

  if (body.status === 'cancelled') {
    await env.DB.prepare(
      "UPDATE weekly_drop_reservations SET status = 'cancelled' WHERE order_id = ? AND status IN ('held', 'paid')"
    ).bind(id).run();
  }

  return json({ ok: true }, 200);
}

async function deductOrderInventory(orderId, env, actor) {
  try {
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
    if (!order) return json({ error: 'Order not found' }, 404);
    if (order.inventory_deducted) return json({ ok: true, already_deducted: true });

    const items = safeJsonParse(order.items_json, []);
    const { results: prods } = await env.DB.prepare('SELECT id, recipe, flavor_deduction_map FROM products').all();
    const prodMap = Object.fromEntries(prods.map(p => [p.id, p]));

    const { results: invRows } = await env.DB.prepare('SELECT id, quantity FROM inventory WHERE active = 1').all();
    const invMap = Object.fromEntries(invRows.map(i => [i.id, { ...i }]));

    const updates = [];
    const skipped = [];

    for (const item of items) {
      const prod = prodMap[item.productId];
      if (!prod) continue;
      const recipe = safeJsonParse(prod.recipe, []);
      const deductionMap = prod.flavor_deduction_map ? safeJsonParse(prod.flavor_deduction_map, null) : null;
      const flavorNote = item.flavorNote || '';

      let deductIds = new Set();
      if (deductionMap && flavorNote) {
        for (const [groupName, options] of Object.entries(deductionMap)) {
          for (const [optionName, invIds] of Object.entries(options)) {
            if (flavorNote.includes(optionName)) {
              invIds.forEach(id => deductIds.add(id));
            }
          }
        }
      }

      for (const rec of recipe) {
        if (deductIds.size > 0 && !deductIds.has(rec.inventoryItemId)) continue;
        const inv = invMap[rec.inventoryItemId];
        if (!inv) {
          // Recipe references an item that is inactive or missing — record it
          // instead of silently skipping, so the discrepancy is auditable.
          skipped.push({ productId: item.productId, inventoryItemId: rec.inventoryItemId, reason: 'inactive_or_missing_inventory' });
          continue;
        }
        const used = rec.qtyPerUnit * item.qty;
        const newQty = Math.max(0, +(inv.quantity - used).toFixed(2));
        updates.push(env.DB.prepare('UPDATE inventory SET quantity = ?, updated_at = datetime(\'now\') WHERE id = ?')
          .bind(newQty, rec.inventoryItemId));
        inv.quantity = newQty;
      }
    }

    // Apply all deductions atomically — never a partial write on failure.
    if (updates.length) await env.DB.batch(updates);

    await env.DB.prepare('UPDATE orders SET inventory_deducted = 1 WHERE id = ?')
      .bind(orderId).run();

    await env.DB.prepare(
      `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:inventory-deducted')`
    ).bind(orderId, actor || 'system').run();

    if (skipped.length) {
      await env.DB.prepare(
        `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
      ).bind(orderId, actor || 'system', 'order:inventory-deduction-skipped: ' + JSON.stringify(skipped)).run();
    }

    return json({ ok: true, skipped }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function markOrderPaid(id, request, env, ctx) {
  // Authenticate via shared secret (no Cloudflare Access on this public route)
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden — invalid webhook secret' }, 401);
  }

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const method = body.method;
  if (!method || !ALLOWED_PAYMENT.includes(method)) {
    return json({ error: `Invalid or missing method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }
  const subMethod = body.sub_method || null;
  const amountCents = body.amount_cents != null ? Number(body.amount_cents) : null;
  const ref = typeof body.ref === 'string' && body.ref.trim() ? body.ref.trim().slice(0, 200) : null;

  const order = await env.DB.prepare(
    "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
    "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
  ).bind(id).first();
  if (!order) return json({ error: 'Not found' }, 404);

  // Idempotent: already paid → no-op (still log the event below).
  // If a replay with a different method arrives, we reject it to avoid silently overwriting.
  const alreadyPaid = order.payment_status === 'paid';

  // Never mark an order paid for less than it is owed. The checkout worker sends
  // the settled amount from Stripe/PayPal; a mismatch (e.g. a tampered or legacy
  // checkout session) is refused and recorded for review.
  if (!alreadyPaid && amountCents != null && Number.isFinite(amountCents) && amountCents !== Number(order.total_cents)) {
    await env.DB.prepare(
      `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
    ).bind(id, 'system', `order:payment-amount-mismatch: paid=${amountCents} expected=${order.total_cents}`).run();
    return json({ error: 'Payment amount does not match order total' }, 409);
  }

  if (!alreadyPaid) {
    await env.DB.prepare(`
      UPDATE orders SET payment_status = 'paid', payment_method = ?, payment_sub_method = ? WHERE id = ?
    `).bind(method, subMethod, id).run();
  }

  // Audit trail (additive — always record the webhook fired)
  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:paid')
  `).bind(id, 'system').run();

  // Mirror the dashboard's recordPayment: insert a payments row so the Payments page shows it.
  // Guard against double-counting on replay: only insert when not already paid.
  // NOTE: orders table has NO order_number column, so we bind null for it.
  if (!alreadyPaid) {
    const payId = `pay_${id}_${Date.now().toString(36)}`;
    const customerName = order.customer_name || '';
    const amount = (Number(order.total_cents) || 0) / 100;
    await env.DB.prepare(`
      INSERT INTO payments (id, order_id, order_number, customer_name, amount, method, method_details, ref, date, created_at, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), 1)
    `).bind(payId, id, `MR-${id}`, customerName, amount, method, subMethod, ref).run();

    // Transition from awaiting_payment to pending on first payment
    const wasAwaiting = order.status === 'awaiting_payment';
    if (wasAwaiting) {
      await env.DB.prepare(`UPDATE orders SET status = 'pending' WHERE id = ?`).bind(id).run();
      await env.DB.prepare(`
        INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:status_changed')
      `).bind(id, 'system').run();
    }

    // Confirm any weekly drop reservations held by this order
    if (order.weekly_drop_id) {
      await env.DB.prepare(
        "UPDATE weekly_drop_reservations SET status = 'paid' WHERE order_id = ?"
      ).bind(id).run();
    }

    // Re-read order with email + language + fulfillment fields for notifications
    const updatedOrder = await env.DB.prepare(
      'SELECT id, customer_name, email, phone, language, items_json, subtotal_cents, discount_cents, total_cents, pickup_date, pickup_time, payment_method, payment_sub_method, payment_status, status, created_at, weekly_drop_id, fulfillment_type, fulfillment_slot_id, fulfillment_label, delivery_address, delivery_zip, delivery_zone_name, delivery_fee_cents FROM orders WHERE id = ?'
    ).bind(id).first();

    let confirmOpts = {};
    if (updatedOrder?.weekly_drop_id) {
      const dropRow = await env.DB.prepare(
        'SELECT pickup_address_full, meetup_location FROM weekly_drops WHERE id = ?'
      ).bind(updatedOrder.weekly_drop_id).first();
      if (dropRow) {
        confirmOpts = {
          pickupAddressFull: dropRow.pickup_address_full || '',
          meetupLocation: dropRow.meetup_location || '',
        };
      }
    }

    // Fire owner notification + customer confirmation email in background
    if (ctx) {
      ctx.waitUntil(notifyOrderPaid(env, updatedOrder, id, method));
      ctx.waitUntil((async () => {
        const result = await sendCustomerConfirmation(env, updatedOrder, confirmOpts);
        await logReceipt(env, updatedOrder, result, id);
      })());
      // Labels were deferred for awaiting_payment orders — generate them now
      if (wasAwaiting) {
        ctx.waitUntil(generateLabelsForOrder(env, id, order));
      }
    }
  }

  if (alreadyPaid) return json({ ok: true, skipped: 'already-paid' }, 200);
  return json({ ok: true }, 200);
}

async function getOrderPayable(id, request, env) {
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden' }, 401);
  }
  const order = await env.DB.prepare(
    'SELECT id, total_cents, status, payment_status, email, customer_name FROM orders WHERE id = ?'
  ).bind(id).first();
  if (!order) return json({ error: 'Not found' }, 404);
  return json(order, 200);
}

async function getPublicOrderBalance(id, url, env) {
  const token = url.searchParams.get('t') || '';
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!order || !order.pay_token || !token || !timingSafeEqualStr(token, order.pay_token)) {
    return json({ error: 'Not found' }, 404);
  }
  if (order.status === 'cancelled') {
    return json({ error: 'Order is no longer payable' }, 409);
  }

  const payments = await loadActivePayments(env, id);
  const paidCents = payments.reduce((s, p) => s + Math.round((Number(p.amount) || 0) * 100), 0);
  const totalCents = Number(order.total_cents) || 0;
  const balanceCents = orderBalanceCents(order, payments);
  const isEn = order.language === 'en';

  let items = [];
  try { items = JSON.parse(order.items_json || '[]'); } catch { /* keep [] */ }

  return json({
    orderId: order.id,
    customerName: order.customer_name || '',
    pickupDate: order.pickup_date || null,
    language: order.language || 'es',
    status: order.status,
    subtotalCents: Number(order.subtotal_cents) || (totalCents + (Number(order.discount_cents) || 0)),
    discountCents: Number(order.discount_cents) || 0,
    totalCents,
    paidCents,
    balanceCents,
    paid: balanceCents <= 0,
    items: items.map((i) => ({
      name: isEn ? (i.name_en || i.name) : (i.name_es || i.name),
      qty: i.qty,
      price: i.price,
    })),
    payments: payments.map((p) => ({
      date: String(p.date || '').slice(0, 10),
      amountCents: Math.round((Number(p.amount) || 0) * 100),
      methodLabel: buildMethodLabel(
        { payment_method: p.method, payment_sub_method: p.method_details }, isEn
      ),
    })),
  }, 200);
}

async function markOrderBalancePaid(id, request, env, ctx) {
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden — invalid webhook secret' }, 401);
  }

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const method = body.method;
  if (!method || !ALLOWED_PAYMENT.includes(method)) {
    return json({ error: `Invalid or missing method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }
  const subMethod = body.sub_method || null;
  const ref = typeof body.ref === 'string' && body.ref.trim()
    ? body.ref.trim().slice(0, 200)
    : '';
  if (!ref) return json({ error: 'Missing ref' }, 400);
  const amountCents = Number(body.amount_cents);
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return json({ error: 'Invalid amount_cents' }, 400);
  }

  const order = await env.DB.prepare(
    "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
    "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
  ).bind(id).first();
  if (!order) return json({ error: 'Not found' }, 404);

  // Idempotency: a webhook replay with the same gateway ref is a no-op.
  const seen = await env.DB.prepare('SELECT id FROM payments WHERE ref = ?').bind(ref).first();
  if (seen) return json({ ok: true, already: true }, 200);

  const payments = await loadActivePayments(env, id);
  const balanceCents = orderBalanceCents(order, payments);

  // The money moved: always record the settled amount. A mismatch (balance
  // changed between page load and payment) is audited and flagged, not dropped —
  // mirrors the invoice `unexpected-amount` policy.
  if (amountCents !== balanceCents) {
    await env.DB.prepare(
      `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
    ).bind(id, 'system', `order:balance-amount-mismatch: paid=${amountCents} expected=${balanceCents}`).run();
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      await notifyTelegram(env,
        `⚠️ Balance amount mismatch on order #${id}: paid $${(amountCents / 100).toFixed(2)}, expected $${(balanceCents / 100).toFixed(2)} — recorded the settled amount`);
    }
  }

  const payId = `pay_${id}_${Date.now().toString(36)}_b`;
  await env.DB.prepare(`
    INSERT INTO payments (id, order_id, order_number, customer_name, amount, method, method_details, ref, date, created_at, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), 1)
  `).bind(
    payId, id, `MR-${id}`, order.customer_name || '',
    amountCents / 100, method, subMethod, ref,
  ).run();

  const derived = await rederiveOrderPaymentStatus(env, id);
  await env.DB.prepare(
    `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
  ).bind(id, 'system', 'payment:balance_online').run();

  // Recovery path: if a customer pays a stuck awaiting_payment order via its Direct Pay Link,
  // activate the order, confirm any weekly drop reservation, and generate deferred labels.
  const wasAwaiting = order.status === 'awaiting_payment';
  if (wasAwaiting && derived && derived.paymentStatus === 'paid') {
    await env.DB.prepare(`UPDATE orders SET status = 'pending' WHERE id = ?`).bind(id).run();
    await env.DB.prepare(
      `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:status_changed')`
    ).bind(id, 'system').run();
    if (order.weekly_drop_id) {
      await env.DB.prepare(
        "UPDATE weekly_drop_reservations SET status = 'paid' WHERE order_id = ?"
      ).bind(id).run();
    }
  }

  if (ctx) {
    ctx.waitUntil((async () => {
      const updatedOrder = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
      const updatedPayments = await loadActivePayments(env, id);
      await notifyOrderPaid(env, updatedOrder, id, method);
      const result = await sendCustomerConfirmation(env, updatedOrder, {
        payments: paymentsForEmail(updatedPayments, updatedOrder.language === 'en'),
        balanceCents: derived ? derived.balanceCents : 0,
        payUrl: null,
      });
      await logReceipt(env, updatedOrder, result, id);
    })());
    if (wasAwaiting && derived && derived.paymentStatus === 'paid') {
      ctx.waitUntil(generateLabelsForOrder(env, id, order));
    }
  }

  return json({
    ok: true,
    paymentStatus: derived ? derived.paymentStatus : null,
    balanceCents: derived ? derived.balanceCents : 0,
  }, 200);
}

async function getOrderPaymentStatus(id, env) {
  const order = await env.DB.prepare(
    'SELECT payment_status, status FROM orders WHERE id = ?'
  ).bind(id).first();
  if (!order) return json({ error: 'Not found' }, 404);
  return json({ payment_status: order.payment_status, status: order.status }, 200);
}

async function notifyOrderPaid(env, order, id, method) {
  const customer = order.customer_name.trim();
  const total = order.total_cents ? '$' + (order.total_cents / 100).toFixed(2) : '—';
  let itemsStr = '';
  try {
    itemsStr = JSON.parse(order.items_json).map((i) => {
      const b = formatItemBreakdown(i, true);
      return `${i.qty}× ${i.name}${b ? ` (${b})` : ''}`;
    }).join(', ');
  } catch { itemsStr = order.items_json; }
  const date = order.pickup_date || '—';
  const time = order.pickup_time || '—';
  const paymentLabel = method.charAt(0).toUpperCase() + method.slice(1);
  const fulfillmentLine = order.fulfillment_label
    ? `🚗 ${order.fulfillment_label}${order.delivery_address ? ' · ' + order.delivery_address + (order.delivery_zip ? ' ' + order.delivery_zip : '') : ''}`
    : '';
  const msg = [
    order.weekly_drop_id ? `🥖 Weekly Order #${id} — PAID` : `✅ Order #${id} — PAID`,
    `👤 ${customer}`,
    `📦 ${itemsStr}`,
    `💰 ${total}`,
    `📅 ${date} ${time}`,
    fulfillmentLine,
    `💳 ${paymentLabel}`,
    `🆔 #${id}`,
    `📧 ${order.email || '—'}`,
  ].filter(Boolean).join('\n');

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
  if (env.EMAIL_RECIPIENT && env.RESEND_API_KEY) {
    notifyEmail(env, msg, id, {
      customer,
      itemsStr,
      total,
      date,
      time: fulfillmentLine ? `${time} (${order.fulfillment_label})` : time,
      paymentLabel,
      actor: 'system',
    });
  }
}

async function resolveWeeklyReceiptOpts(env, order, opts = {}) {
  if (!order?.weekly_drop_id || (opts.pickupAddressFull !== undefined && opts.meetupLocation !== undefined)) {
    return opts;
  }
  try {
    const dropRow = await env.DB.prepare(
      'SELECT pickup_address_full, meetup_location FROM weekly_drops WHERE id = ?'
    ).bind(order.weekly_drop_id).first();
    if (dropRow) {
      return {
        ...opts,
        pickupAddressFull: opts.pickupAddressFull ?? (dropRow.pickup_address_full || ''),
        meetupLocation: opts.meetupLocation ?? (dropRow.meetup_location || ''),
      };
    }
  } catch { /* fallback to passed opts */ }
  return opts;
}

async function sendCustomerConfirmation(env, order, opts = {}) {
  const email = order.email;
  if (!email || !env.RESEND_API_KEY) {
    console.warn('sendCustomerConfirmation: missing email or RESEND_API_KEY for order', order.id);
    return { ok: false };
  }

  opts = await resolveWeeklyReceiptOpts(env, order, opts);
  const isEn = order.language === 'en';
  const html = buildReceiptHtml(order, isEn, opts);

  const customer = order.customer_name.trim();
  const total = order.total_cents ? '$' + (order.total_cents / 100).toFixed(2) : '$0.00';
  const orderDate = (order.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  const methodLabel = buildMethodLabel(order, isEn);
  const statusLabel = order.status ? formatStatusLabel(order.status, isEn) : '—';

  // Subject + wording come from receipt-html.js (single source of truth) so the
  // subject, plain-text part, and HTML part stay in sync for paid/unpaid/partial.
  const L = emailMeta(order, isEn);

  // Plain-text fallback (improves spam score + accessibility)
  let textItems = '';
  try {
    const items = JSON.parse(order.items_json);
    textItems = items.map(i => {
      const name = isEn ? (i.name_en || i.name) : (i.name_es || i.name);
      const b = formatItemBreakdown(i, isEn);
      return `${i.qty} x ${name} — $${(i.qty * i.price).toFixed(2)}${b ? ` (${b})` : ''}`;
    }).join('\n');
  } catch { textItems = order.items_json; }
  const deliveryFeeCents = Number(order.delivery_fee_cents) || 0;
  const fulfillmentText = order.fulfillment_label
    ? [
        `${isEn ? 'Fulfillment' : 'Entrega / Recogida'}: ${order.fulfillment_label}`,
        order.fulfillment_type === 'pickup' && order.payment_status === 'paid' && opts.pickupAddressFull
          ? `${isEn ? 'Address' : 'Dirección'}: ${opts.pickupAddressFull}`
          : '',
        order.fulfillment_type === 'meetup' && (opts.meetupLocation || order.delivery_address)
          ? `${isEn ? 'Meetup Spot' : 'Punto de Entrega'}: ${opts.meetupLocation || order.delivery_address}`
          : '',
        order.fulfillment_type === 'delivery' && order.delivery_address
          ? `${isEn ? 'Delivery Address' : 'Dirección de Entrega'}: ${order.delivery_address}${order.delivery_zip ? ' ' + order.delivery_zip : ''}`
          : '',
      ].filter(Boolean)
    : [];
  const text = [
    `Muy Rico Bakery — ${L.receipt}`,
    ``,
    `${L.thanks}`,
    `${customer} — ${L.paidNote}`,
    ``,
    `${L.date}: ${orderDate}`,
    `${L.payment}: ${methodLabel}`,
    `${L.statusLabel}: ${statusLabel}`,
    `${L.pickup}: ${order.pickup_date || '—'}${order.pickup_time ? ' ' + order.pickup_time : ''}`,
    ...fulfillmentText,
    `Order: #${order.id}`,
    ``,
    textItems,
    ``,
    deliveryFeeCents > 0 ? `${isEn ? 'Delivery / Meetup Fee' : 'Cargo de Entrega'}: $${(deliveryFeeCents / 100).toFixed(2)}` : null,
    `${L.total}: ${total}`,
    ``,
    L.contact,
    L.footer,
  ].filter((line) => line !== null).join('\n');

  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || "orders@muy-rico.com",
        to: [email],
        subject: L.subject,
        text,
        html,
      }),
    });
    if (!res.ok) {
      const err = await res.text();
      console.error("Resend customer email failed:", res.status, err);
      return { ok: false };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: true, messageId: data.id || null };
  } catch (e) {
    console.error('Customer email notify failed:', e);
    return { ok: false };
  }

  return { ok: false };
}

async function logReceiptWithId(env, order, emailResult, orderId, receiptId) {
  let status;
  if (emailResult && emailResult.ok) status = 'sent';
  else if (emailResult && emailResult.skipped) status = 'printed';
  else status = 'failed';
  const messageId = (emailResult && emailResult.messageId) || null;
  try {
    await env.DB.prepare(`
      INSERT INTO receipts (id, order_id, order_number, customer_name, email, items_json, total_cents, payment_method, payment_sub_method, order_status, status, message_id, language, sent_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
    `).bind(
      receiptId,
      orderId,
      `MR-${orderId}`,
      order.customer_name || '',
      order.email || null,
      order.items_json || '[]',
      Number(order.total_cents) || 0,
      order.payment_method || 'unknown',
      order.payment_sub_method || null,
      order.status || 'pending',
      status,
      messageId,
      order.language || 'es',
    ).run();
    const eventLabel = status === 'sent' ? 'receipt:sent' : status === 'printed' ? 'receipt:printed' : 'receipt:failed';
    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)
    `).bind(orderId, 'system', eventLabel).run();
  } catch (e) {
    console.error('logReceipt failed:', e);
  }
}

async function logReceipt(env, order, emailResult, orderId) {
  const receiptId = `rcpt_${orderId}_${Date.now().toString(36)}`;
  await logReceiptWithId(env, order, emailResult, orderId, receiptId);
}

async function listReceipts(request, env) {
  const sp = new URL(request.url).searchParams;
  const orderId = sp.get('order_id');
  const email = sp.get('email');
  const search = sp.get('search');
  const limit = Math.min(Number(sp.get('limit')) || 200, 500);
  const where = [];
  const binds = [];
  if (orderId) { where.push('order_id = ?'); binds.push(Number(orderId)); }
  if (email) { where.push('email LIKE ?'); binds.push(`%${email}%`); }
  if (search) { where.push('(customer_name LIKE ? OR order_number LIKE ?)'); binds.push(`%${search}%`, `%${search}%`); }
  const sql = `
    SELECT * FROM receipts
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY created_at DESC
    LIMIT ?
  `;
  binds.push(limit);
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ receipts: results.map(snakeToCamelObject) }, 200);
}

async function getReceipt(id, env) {
  const receipt = await env.DB.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first();
  if (!receipt) return json({ error: 'Not found' }, 404);
  return json({ receipt: snakeToCamelObject(receipt) }, 200);
}

async function getReceiptHtml(id, env, url) {
  const receipt = await env.DB.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first();
  if (!receipt) return json({ error: 'Not found' }, 404);
  // Fetch the full order for pickup_date, pickup_time, language, created_at
  let order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(receipt.order_id).first();
  let isEn = true;
  // Prefer the receipt's stored language; fall back to order.language
  const storedLang = receipt.language || (order && order.language) || 'es';
  isEn = storedLang === 'en';
  if (order) {
    // Override order.language so buildReceiptHtml picks the correct item names
    order = { ...order, language: storedLang };
  } else {
    // Order deleted — fall back to receipt snapshot (no pickup date/time)
    order = {
      id: receipt.order_id,
      customer_name: receipt.customer_name || '',
      email: receipt.email || null,
      items_json: receipt.items_json || '[]',
      total_cents: receipt.total_cents || 0,
      payment_method: receipt.payment_method || 'unknown',
      payment_sub_method: receipt.payment_sub_method || null,
      status: receipt.order_status || 'pending',
      payment_status: 'paid', // snapshot predates invoice rendering; keep old paid-RECEIPT behavior
      pickup_date: null,
      pickup_time: null,
      created_at: receipt.created_at,
      language: storedLang,
    };
  }
  // ?lang= query param overrides stored language
  const langParam = url?.searchParams?.get('lang');
  if (langParam === 'en') isEn = true;
  else if (langParam === 'es') isEn = false;
  if (order) order = { ...order, language: isEn ? 'en' : 'es' };

  const receiptOpts = await resolveWeeklyReceiptOpts(env, order, {});
  const html = buildReceiptHtml(order, isEn, receiptOpts);
  const togglePath = url?.pathname || `/api/receipts/${id}/html`;
  const autoPrint = !url?.searchParams?.has('lang');

  const toggleBar = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #faf7f2; padding: 8px 12px; text-align: center; border-bottom: 1px solid #e3dcd2;">
  <span style="color: #8a8078; font-size: 12px; margin-right: 8px;">Language / Idioma:</span>
  <a href="${togglePath}?lang=en" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${isEn ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">EN</a>
  <a href="${togglePath}?lang=es" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${!isEn ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">ES</a>
</div>`;

  const printable = toggleBar + html + (autoPrint ? '\n<script>window.print();</script>' : '');
  return new Response(printable, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
  });
}

async function resendReceipt(id, request, env, ctx, actor) {
  const receipt = await env.DB.prepare('SELECT * FROM receipts WHERE id = ?').bind(id).first();
  if (!receipt) return json({ error: 'Not found' }, 404);
  // Fetch the current order to send a fresh receipt
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(receipt.order_id).first();
  if (!order) return json({ error: 'Order not found' }, 404);
  // Use the receipt's stored language so resend reproduces the original language
  const orderForSend = { ...order, language: receipt.language || order.language };
  const result = await sendCustomerConfirmation(env, orderForSend);
  await logReceipt(env, orderForSend, result, receipt.order_id);
  return json({ ok: true, status: result.ok ? 'sent' : 'failed', messageId: result.messageId || null }, 200);
}

async function generateReceiptForOrder(id, request, env, ctx, actor) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!order) return json({ error: 'Order not found' }, 404);

  let emailResult;
  if (order.email && env.RESEND_API_KEY) {
    emailResult = await sendCustomerConfirmation(env, order);
  } else {
    emailResult = { ok: false, messageId: null, skipped: true };
  }

  const receiptId = `rcpt_${id}_${Date.now().toString(36)}`;
  await logReceiptWithId(env, order, emailResult, id, receiptId);

  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'receipt:generated')
  `).bind(id, actor || 'system').run();

  return json({
    ok: true,
    receiptId,
    status: emailResult.ok ? 'sent' : emailResult.skipped ? 'printed' : 'failed',
    messageId: emailResult.messageId || null,
  }, 200);
}

async function listOrdersMissingReceipts(request, env) {
  const sp = new URL(request.url).searchParams;
  const search = (sp.get('search') || '').trim();
  const limit = Math.min(Math.max(Number(sp.get('limit')) || 200, 1), 500);

  const where = [
    "TRIM(COALESCE(o.email, '')) != ''",
    "NOT EXISTS (SELECT 1 FROM receipts r WHERE r.order_id = o.id AND r.status = 'sent')",
  ];
  const binds = [];
  if (search) {
    where.push("(o.customer_name LIKE ? OR o.email LIKE ? OR ('MR-' || o.id) LIKE ?)");
    binds.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  binds.push(limit);

  const sql = `
    SELECT o.id, o.customer_name, o.email, o.phone, o.created_at, o.pickup_date,
           o.payment_status, o.status, o.total_cents, o.language,
           (SELECT COUNT(*) FROM receipts r WHERE r.order_id = o.id) AS receipt_attempts,
           (SELECT r.status FROM receipts r WHERE r.order_id = o.id
             ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_receipt_status,
           (SELECT r.created_at FROM receipts r WHERE r.order_id = o.id
             ORDER BY r.created_at DESC, r.id DESC LIMIT 1) AS last_receipt_at
    FROM orders o
    WHERE ${where.join(' AND ')}
    ORDER BY o.created_at DESC, o.id DESC
    LIMIT ?
  `;
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  return json({ orders: results }, 200);
}

const SEND_RECEIPTS_MAX_IDS = 25;
const SEND_RECEIPTS_DELAY_MS = 600;
const SEND_RECEIPTS_LANGUAGES = new Set(['auto', 'en', 'es']);

async function sendReceiptsForOrders(request, env, actor) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON body' }, 400); }
  const ids = body && body.ids;
  const language = (body && body.language) || 'auto';
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > SEND_RECEIPTS_MAX_IDS) {
    return json({ error: `ids must be an array of 1-${SEND_RECEIPTS_MAX_IDS} order ids` }, 400);
  }
  if (!ids.every((v) => Number.isInteger(v) && v > 0)) {
    return json({ error: 'ids must be positive integers' }, 400);
  }
  if (!SEND_RECEIPTS_LANGUAGES.has(language)) {
    return json({ error: 'language must be auto, en, or es' }, 400);
  }

  const results = [];
  const uniqueIds = [...new Set(ids)];
  let lastSendAt = 0;
  for (let i = 0; i < uniqueIds.length; i++) {
    const id = uniqueIds[i];
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!order) {
      results.push({ id, ok: false, status: 'skipped', reason: 'not_found' });
    } else if (!order.email || !String(order.email).trim()) {
      results.push({ id, ok: false, status: 'skipped', reason: 'no_email' });
    } else {
      const orderForSend = language === 'auto' ? order : { ...order, language };
      // Resend's default rate limit is 2 req/s — space actual sends.
      if (lastSendAt) {
        const elapsed = Date.now() - lastSendAt;
        if (elapsed < SEND_RECEIPTS_DELAY_MS) {
          await new Promise((r) => setTimeout(r, SEND_RECEIPTS_DELAY_MS - elapsed));
        }
      }
      const emailResult = await sendCustomerConfirmation(env, orderForSend);
      lastSendAt = Date.now();
      const receiptId = `rcpt_${id}_${Date.now().toString(36)}`;
      await logReceiptWithId(env, orderForSend, emailResult, id, receiptId);
      await env.DB.prepare(
        `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
      ).bind(id, actor || 'system', 'receipt:generated').run();
      results.push({
        id,
        ok: !!emailResult.ok,
        status: emailResult.ok ? 'sent' : 'failed',
        messageId: emailResult.messageId || null,
      });
    }
  }

  return json({
    results,
    sent: results.filter((r) => r.status === 'sent').length,
    failed: results.filter((r) => r.status === 'failed').length,
    skipped: results.filter((r) => r.status === 'skipped').length,
  }, 200);
}

async function cancelOrder(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE orders SET status = 'cancelled' WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  await env.DB.prepare(
    "UPDATE weekly_drop_reservations SET status = 'cancelled' WHERE order_id = ? AND status IN ('held', 'paid')"
  ).bind(id).run();
  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:cancelled')
  `).bind(id, actor).run();
  return json({ ok: true }, 200);
}

async function deleteOrder(id, env, actor) {
  // Hard-delete: remove order events & weekly reservations first, then the order row itself.
  await env.DB.prepare(`DELETE FROM weekly_drop_reservations WHERE order_id = ?`).bind(id).run();
  await env.DB.prepare(`DELETE FROM order_events WHERE order_id = ?`).bind(id).run();
  const r = await env.DB.prepare(`DELETE FROM orders WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function getStats(env, actor) {
  const { results } = await env.DB.prepare(`
    SELECT
      SUM(CASE WHEN status IN ('pending','in-progress','ready') THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN status = 'pending'     THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'in-progress' THEN 1 ELSE 0 END) AS in_progress,
      SUM(CASE WHEN status = 'ready'       THEN 1 ELSE 0 END) AS ready,
      SUM(CASE WHEN status IN ('completed','done') THEN 1 ELSE 0 END) AS done,
      SUM(CASE WHEN status = 'cancelled'   THEN 1 ELSE 0 END) AS cancelled,
      SUM(CASE WHEN payment_status = 'unpaid' AND status NOT IN ('cancelled') THEN 1 ELSE 0 END) AS unpaid,
      SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paid
    FROM orders WHERE status != 'awaiting_payment'
  `).all();
  const stats = results[0] || {};
  // Count pending cake quotes
  const { results: quoteRows } = await env.DB.prepare(`
    SELECT COUNT(*) AS cnt FROM cake_quotes WHERE status = 'new'
  `).all();
  stats.pending_quotes = (quoteRows && quoteRows[0] && quoteRows[0].cnt) || 0;
  return json(stats, 200);
}

// ─── Products ────────────────────────────────────────────────────────────────

function parseFlavors(v) {
  if (v == null || v === '') return '[]';
  if (Array.isArray(v)) return JSON.stringify(v);
  try {
    const parsed = JSON.parse(v);
    if (Array.isArray(parsed)) return JSON.stringify(parsed);
  } catch {}
  return JSON.stringify(String(v).split(',').map((s) => s.trim()).filter(Boolean));
}

function safeJsonParse(v, fallback) {
  if (v == null) return fallback;
  if (typeof v !== 'string') return v; // already parsed (array/object)
  try {
    const parsed = JSON.parse(v);
    return parsed;
  } catch {
    return fallback;
  }
}

function migrateFlavorGroups(v) {
  if (!Array.isArray(v)) return [];
  if (!v.length) return [];
  if (typeof v[0] === 'string') {
    return [{ name: 'Flavor', options: [...v] }];
  }
  return v;
}

// Raster only. SVG is intentionally excluded: it can carry script and is served
// back from a public R2 URL (stored-XSS vector).
const ALLOWED_IMG = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMG_BYTES = 5 * 1024 * 1024;

async function uploadImage(request, env, urlObj, isLocal = false) {
  try {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return json({ error: 'No file provided' }, 400);
    }
    if (!ALLOWED_IMG.includes(file.type)) {
      return json({ error: 'Only JPG, PNG, or WEBP images allowed' }, 400);
    }
    if (file.size > MAX_IMG_BYTES) {
      return json({ error: 'Image must be 5MB or smaller' }, 400);
    }
    const ext = (file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    const key = `products/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await env.IMAGES_BUCKET.put(key, file.stream(), {
      httpMetadata: { contentType: file.type },
    });
    const publicUrl = isLocal && urlObj
      ? `${urlObj.origin}/api/uploads/${key}`
      : `https://pub-${env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af'}.r2.dev/${key}`;

    return json({ url: publicUrl }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function serveUploadedImage(path, env) {
  const key = path.slice('/api/uploads/'.length);
  if (!key || key.includes('..')) {
    return json({ error: 'Invalid image path' }, 400);
  }
  const obj = await env.IMAGES_BUCKET.get(key);
  if (!obj) {
    return json({ error: 'Image not found' }, 404);
  }
  const contentType = obj.httpMetadata?.contentType || 'application/octet-stream';
  return new Response(obj.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=31536000',
      ...CORS,
    },
  });
}

function parseRecipe(v) {
  if (v == null || v === '') return '[]';
  if (Array.isArray(v)) return JSON.stringify(v);
  try {
    const parsed = JSON.parse(v);
    if (Array.isArray(parsed)) return JSON.stringify(parsed);
    return '[]';
  } catch {
    return '[]';
  }
}

// Recipe lines reference inventory by `id` (INVENTORY_ID_IS_STABLE_FOREIGN_KEY).
// Reject lines that point at ids that don't exist at all — storing phantom ids
// silently skews order deduction. Inactive items still exist, so they pass.
async function validateRecipeInventoryRefs(recipeArray, env) {
  if (!Array.isArray(recipeArray)) return null;
  const ids = [...new Set(recipeArray.map(r => r && r.inventoryItemId).filter(Boolean))];
  if (!ids.length) return null;
  const placeholders = ids.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT id FROM inventory WHERE id IN (${placeholders})`
  ).bind(...ids).all();
  const found = new Set(results.map(r => r.id));
  const missing = ids.filter(id => !found.has(id));
  return missing.length ? missing : null;
}

async function listProducts(env, includeHidden) {
  const where = includeHidden
    ? 'WHERE active = 1'
    : 'WHERE active = 1 AND show_online = 1';
  const cols = includeHidden
    ? '*'
    : 'id, name, name_es, description, description_es, category, price, sku, emoji, image_url, active, show_online, ingredients, allergens, flavors, pack_sizes, recipe, display_order, auto_generate_label, featured, flavor_deduction_map';
  const { results } = await env.DB.prepare(`
    SELECT ${cols} FROM products
    ${where}
    ORDER BY display_order ASC, name ASC
  `).all();
  const products = (results || []).map(r => {
    const flavorGroups = migrateFlavorGroups(safeJsonParse(r.flavors, []));
    return {
      ...r,
      flavor_groups: flavorGroups,
      flavors: flavorGroups,
      pack_sizes: safeJsonParse(r.pack_sizes, []),
      recipe: safeJsonParse(r.recipe, []),
      active: Boolean(r.active),
      auto_generate_label: Boolean(r.auto_generate_label),
      featured: Boolean(r.featured),
      show_online: r.show_online === undefined ? true : Boolean(r.show_online),
      flavor_deduction_map: r.flavor_deduction_map ? safeJsonParse(r.flavor_deduction_map, null) : null,
    };
  });
  return json({ products }, 200);
}

async function getProduct(id, env) {
  const row = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  const flavorGroups = migrateFlavorGroups(safeJsonParse(row.flavors, []));
  const product = {
    ...row,
    flavor_groups: flavorGroups,
    flavors: flavorGroups,
    pack_sizes: safeJsonParse(row.pack_sizes, []),
    recipe: safeJsonParse(row.recipe, []),
    active: Boolean(row.active),
    auto_generate_label: Boolean(row.auto_generate_label),
    featured: Boolean(row.featured),
    show_online: row.show_online === undefined ? true : Boolean(row.show_online),
    flavor_deduction_map: row.flavor_deduction_map ? safeJsonParse(row.flavor_deduction_map, null) : null,
  };
  return json({ product }, 200);
}

const PRODUCT_FIELDS = [
  'name', 'name_es', 'description', 'description_es', 'category',
  'price', 'cost', 'sku', 'emoji', 'image_url',
  'active', 'ingredients', 'allergens',
  'flavors', 'pack_sizes', 'recipe', 'display_order', 'auto_generate_label',
  'featured', 'show_online', 'flavor_deduction_map',
  'batch_yield', 'labor_minutes', 'packaging_cost_cents', 'label_cost_cents', 'overhead_cost_cents',
];

async function createProduct(request, env, actor) {
  const body = await request.json();
  if (!body.id || !body.name || !body.category || !body.emoji) {
    return json({ error: 'Missing required fields: id, name, category, emoji' }, 400);
  }
  if (typeof body.id !== 'string' || body.id.length > 64) {
    return json({ error: 'id must be a short string' }, 400);
  }
  const recipeArray = body.recipe == null || body.recipe === ''
    ? []
    : (Array.isArray(body.recipe) ? body.recipe : safeJsonParse(body.recipe, []));
  const missing = await validateRecipeInventoryRefs(recipeArray, env);
  if (missing && missing.length) {
    return json({ error: `Recipe references missing inventory items: ${missing.join(', ')}` }, 400);
  }
  try {
    await env.DB.prepare(`
      INSERT INTO products
        (id, name, name_es, description, description_es, category, price, cost,
         sku, emoji, image_url, active, ingredients, allergens, flavors, pack_sizes, recipe, display_order, auto_generate_label, featured, show_online, flavor_deduction_map,
         batch_yield, labor_minutes, packaging_cost_cents, label_cost_cents, overhead_cost_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      body.id,
      body.name,
      body.name_es || null,
      body.description || null,
      body.description_es || null,
      body.category,
      Number(body.price) || 0,
      Number(body.cost) || 0,
      body.sku || null,
      body.emoji,
      body.image_url || null,
      body.active === false ? 0 : 1,
      body.ingredients || null,
      body.allergens || null,
      parseFlavors(body.flavor_groups || body.flavors || []),
      parseFlavors(body.pack_sizes || []),
      parseRecipe(body.recipe),
      Number(body.display_order) || 0,
      body.auto_generate_label === false ? 0 : 1,
      body.featured ? 1 : 0,
      body.show_online === false ? 0 : 1,
      body.flavor_deduction_map ? (typeof body.flavor_deduction_map === 'string' ? body.flavor_deduction_map : JSON.stringify(body.flavor_deduction_map)) : null,
      Math.max(1, Math.round(Number(body.batch_yield) || 1)),
      Math.max(0, Math.round(Number(body.labor_minutes) || 0)),
      Math.max(0, Math.round(Number(body.packaging_cost_cents) || 0)),
      Math.max(0, Math.round(Number(body.label_cost_cents) || 0)),
      Math.max(0, Math.round(Number(body.overhead_cost_cents) || 0)),
    ).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id: body.id }, 201);
}

async function updateProduct(id, request, env, actor) {
  let body = await request.json();
  if (body.flavor_groups !== undefined && body.flavors === undefined) {
    body = { ...body, flavors: body.flavor_groups };
  }
  if (body.recipe !== undefined) {
    const recipeArray = body.recipe == null || body.recipe === ''
      ? []
      : (Array.isArray(body.recipe) ? body.recipe : safeJsonParse(body.recipe, []));
    const missing = await validateRecipeInventoryRefs(recipeArray, env);
    if (missing && missing.length) {
      return json({ error: `Recipe references missing inventory items: ${missing.join(', ')}` }, 400);
    }
  }
  const sets = [];
  const binds = [];
  for (const f of PRODUCT_FIELDS) {
    if (body[f] === undefined) continue;
    let val = body[f];
    if (f === 'active' || f === 'featured' || f === 'auto_generate_label' || f === 'show_online') val = val ? 1 : 0;
    if (f === 'flavors') val = parseFlavors(body.flavor_groups || body.flavors || []);
    if (f === 'pack_sizes') val = parseFlavors(body.pack_sizes || []);
    if (f === 'recipe')  val = parseRecipe(val);
    if (f === 'flavor_deduction_map') val = val ? (typeof val === 'string' ? val : JSON.stringify(val)) : null;
    if (f === 'price' || f === 'cost' || f === 'display_order') val = Number(val) || 0;
    if (f === 'batch_yield') val = Math.max(1, Math.round(Number(val) || 1));
    if (f === 'labor_minutes' || f === 'packaging_cost_cents' || f === 'label_cost_cents' || f === 'overhead_cost_cents') {
      val = Math.max(0, Math.round(Number(val) || 0));
    }
    sets.push(`${f} = ?`);
    binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE products SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function deleteProduct(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE products SET active = 0, updated_at = datetime('now') WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Gallery ───────────────────────────────────────────────────────────────

const GALLERY_FIELDS = [
  'product_id', 'title', 'title_es', 'image_url', 'active', 'display_order',
];

function mapGalleryRow(r) {
  return {
    id: r.id,
    product_id: r.product_id,
    title: r.title,
    title_es: r.title_es,
    image_url: r.image_url,
    active: Boolean(r.active),
    display_order: Number(r.display_order) || 0,
    created_at: r.created_at,
    updated_at: r.updated_at,
    product_name: r.product_name || null,
    product_name_es: r.product_name_es || null,
    product_emoji: r.product_emoji || null,
    product_display_order: Number(r.product_display_order) || 0,
  };
}

async function listGallery(env) {
  const { results } = await env.DB.prepare(`
    SELECT g.*,
           p.name AS product_name,
           p.name_es AS product_name_es,
           p.emoji AS product_emoji,
           p.display_order AS product_display_order
    FROM gallery g
    LEFT JOIN products p ON p.id = g.product_id
    WHERE g.active = 1
      AND (p.show_online IS NULL OR p.show_online = 1)
    ORDER BY COALESCE(p.display_order, 9999) ASC, g.display_order ASC, g.created_at ASC
  `).all();
  return json({ photos: (results || []).map(mapGalleryRow) }, 200);
}

async function listGalleryAdmin(env) {
  const { results } = await env.DB.prepare(`
    SELECT g.*,
           p.name AS product_name,
           p.name_es AS product_name_es,
           p.emoji AS product_emoji,
           p.display_order AS product_display_order
    FROM gallery g
    LEFT JOIN products p ON p.id = g.product_id
    ORDER BY COALESCE(p.display_order, 9999) ASC, g.display_order ASC, g.created_at ASC
  `).all();
  return json({ photos: (results || []).map(mapGalleryRow) }, 200);
}

async function createGalleryPhoto(request, env, actor) {
  const body = await request.json();
  if (!body.product_id || !body.title || !body.image_url) {
    return json({ error: 'Missing required fields: product_id, title, image_url' }, 400);
  }
  const product = await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(body.product_id).first();
  if (!product) return json({ error: 'product_id not found' }, 400);

  const id = body.id || `gal_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    await env.DB.prepare(`
      INSERT INTO gallery (id, product_id, title, title_es, image_url, active, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      body.product_id,
      body.title,
      body.title_es || null,
      body.image_url,
      body.active === false ? 0 : 1,
      Number(body.display_order) || 0,
    ).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id }, 201);
}

async function updateGalleryPhoto(id, request, env, actor) {
  const body = await request.json();
  if (body.product_id !== undefined) {
    if (!body.product_id) return json({ error: 'product_id is required' }, 400);
    const product = await env.DB.prepare('SELECT id FROM products WHERE id = ?').bind(body.product_id).first();
    if (!product) return json({ error: 'product_id not found' }, 400);
  }
  const sets = [];
  const binds = [];
  for (const f of GALLERY_FIELDS) {
    if (body[f] === undefined) continue;
    let val = body[f];
    if (f === 'active') val = val ? 1 : 0;
    if (f === 'display_order') val = Number(val) || 0;
    sets.push(`${f} = ?`);
    binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE gallery SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function deleteGalleryPhoto(id, env, actor) {
  const r = await env.DB.prepare(
    `DELETE FROM gallery WHERE id = ?`
  ).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Homepage slideshow (owner-managed, independent of products) ──────────

const SLIDESHOW_FIELDS = [
  'title', 'title_es', 'description', 'description_es', 'image_url', 'active', 'display_order',
];

function mapSlideshowRow(r) {
  return {
    id: r.id,
    title: r.title,
    title_es: r.title_es,
    description: r.description,
    description_es: r.description_es,
    image_url: r.image_url,
    active: Boolean(r.active),
    display_order: Number(r.display_order) || 0,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

async function listSlideshow(env) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM slideshow_slides
    WHERE active = 1
    ORDER BY display_order ASC, created_at ASC
  `).all();
  return json({ slides: (results || []).map(mapSlideshowRow) }, 200);
}

async function listSlideshowAdmin(env) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM slideshow_slides
    ORDER BY display_order ASC, created_at ASC
  `).all();
  return json({ slides: (results || []).map(mapSlideshowRow) }, 200);
}

async function createSlideshowSlide(request, env, actor) {
  const body = await request.json();
  if (!body.title || !body.image_url) {
    return json({ error: 'Missing required fields: title, image_url' }, 400);
  }
  const id = body.id || `sld_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    await env.DB.prepare(`
      INSERT INTO slideshow_slides (id, title, title_es, description, description_es, image_url, active, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      body.title,
      body.title_es || null,
      body.description || null,
      body.description_es || null,
      body.image_url,
      body.active === false ? 0 : 1,
      Number(body.display_order) || 0,
    ).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id }, 201);
}

async function updateSlideshowSlide(id, request, env, actor) {
  const body = await request.json();
  const sets = [];
  const binds = [];
  for (const f of SLIDESHOW_FIELDS) {
    if (body[f] === undefined) continue;
    let val = body[f];
    if (f === 'active') val = val ? 1 : 0;
    if (f === 'display_order') val = Number(val) || 0;
    sets.push(`${f} = ?`);
    binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE slideshow_slides SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function deleteSlideshowSlide(id, env) {
  const r = await env.DB.prepare(
    `DELETE FROM slideshow_slides WHERE id = ?`
  ).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Site content + testimonials (homepage editing) ───────────────────────

function mapSiteRow(r) {
  return { value_en: r.value_en, value_es: r.value_es, image_url: r.image_url };
}

async function getSiteContent(env) {
  const { results: rows } = await env.DB.prepare('SELECT * FROM site_content').all();
  const { results: ts } = await env.DB.prepare(`
    SELECT * FROM testimonials WHERE published = 1
    ORDER BY display_order ASC, created_at DESC LIMIT 12
  `).all();
  const content = {};
  for (const r of rows || []) content[r.key] = mapSiteRow(r);
  return json({ content, testimonials: (ts || []).map(mapTestimonialRow) }, 200);
}

async function putSiteContent(request, env, actor) {
  const body = await request.json();
  const source = body && typeof body === 'object' ? (body.content || body) : {};
  const stmts = [];
  for (const [key, val] of Object.entries(source)) {
    if (!/^[a-z0-9_]{1,64}$/.test(key)) continue;
    const v = val && typeof val === 'object' ? val : {};
    stmts.push(env.DB.prepare(`
      INSERT INTO site_content (key, value_en, value_es, image_url, updated_at)
      VALUES (?, ?, ?, ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET
        value_en = excluded.value_en,
        value_es = excluded.value_es,
        image_url = excluded.image_url,
        updated_at = datetime('now')
    `).bind(
      key,
      v.value_en != null ? String(v.value_en) : null,
      v.value_es != null ? String(v.value_es) : null,
      v.image_url != null ? String(v.image_url) : null,
    ));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return json({ ok: true, updated: stmts.length }, 200);
}

// ─── Testimonials ──────────────────────────────────────────────────────────

const TESTIMONIAL_FIELDS = ['quote_en', 'quote_es', 'author', 'occasion', 'published', 'display_order'];

function mapTestimonialRow(r) {
  return {
    id: r.id,
    quote_en: r.quote_en,
    quote_es: r.quote_es,
    author: r.author,
    occasion: r.occasion,
    published: Boolean(r.published),
    display_order: Number(r.display_order) || 0,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

async function listTestimonials(env) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM testimonials ORDER BY display_order ASC, created_at DESC
  `).all();
  return json({ testimonials: (results || []).map(mapTestimonialRow) }, 200);
}

async function createTestimonial(request, env, actor) {
  const body = await request.json();
  if (!body.quote_en) return json({ error: 'Missing required field: quote_en' }, 400);
  const id = body.id || `tst_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  try {
    await env.DB.prepare(`
      INSERT INTO testimonials (id, quote_en, quote_es, author, occasion, published, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      id,
      body.quote_en,
      body.quote_es || null,
      body.author || null,
      body.occasion || null,
      body.published ? 1 : 0,
      Number(body.display_order) || 0,
    ).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id }, 201);
}

async function updateTestimonial(id, request, env, actor) {
  const body = await request.json();
  const sets = [];
  const binds = [];
  for (const f of TESTIMONIAL_FIELDS) {
    if (body[f] === undefined) continue;
    let val = body[f];
    if (f === 'published') val = val ? 1 : 0;
    if (f === 'display_order') val = Number(val) || 0;
    sets.push(`${f} = ?`);
    binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE testimonials SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function deleteTestimonial(id, env, actor) {
  const r = await env.DB.prepare(`DELETE FROM testimonials WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Inventory ─────────────────────────────────────────────────────────────
// All endpoints are admin-only — never in the public allowlist. Inventory
// leaks cost/supplier/reorder-level data.

const INVENTORY_FIELDS = [
  'name', 'category', 'quantity', 'unit',
  'reorder_level', 'cost_per_unit', 'supplier',
  'ingredients_label', 'allergens', 'unit_weight',
  'active', 'barcode', 'nutrition_source', 'nutrition_fetched_at',
  'group_id', 'scope',
];

function normalizeInventoryScope(v) {
  return v === 'market_day' ? 'market_day' : 'website';
}

function parseAllergens(v) {
  if (v == null || v === '') return '[]';
  if (Array.isArray(v)) return JSON.stringify(v);
  try {
    const parsed = JSON.parse(v);
    if (Array.isArray(parsed)) return JSON.stringify(parsed);
  } catch {}
  return JSON.stringify(String(v).split(',').map((s) => s.trim()).filter(Boolean));
}

async function listInventory(env, request) {
  const scopeParam = request ? new URL(request.url).searchParams.get('scope') : null;
  if (scopeParam === 'website' || scopeParam === 'market_day') {
    const { results } = await env.DB.prepare(`
      SELECT * FROM inventory
      WHERE active = 1 AND scope = ?
      ORDER BY category ASC, name ASC
    `).bind(scopeParam).all();
    return json({ inventory: results }, 200);
  }
  const { results } = await env.DB.prepare(`
    SELECT * FROM inventory
    WHERE active = 1
    ORDER BY category ASC, name ASC
  `).all();
  return json({ inventory: results }, 200);
}

async function getInventoryItem(id, env) {
  const row = await env.DB.prepare('SELECT * FROM inventory WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  return json({ item: row }, 200);
}

// GET /api/inventory/lookup?code=… — used by phone-camera + scanner-gun scan modal.
// Returns the first inventory item whose `barcode` matches (case-insensitive trim).
// Codes are sanitized for the audit log, but lookup itself accepts any non-empty
// string so non-GTIN / internal codes keep working (checksum is warn-only).
async function lookupInventoryByCode(request, env, actor) {
  const code = (new URL(request.url).searchParams.get('code') || '').trim();
  if (!code) return json({ error: 'Missing code parameter' }, 400);
  // UPC-A vs zero-padded EAN-13 ambiguity: a gun can emit either form for the
  // same box, so try all equivalent codes before declaring a miss.
  const variants = barcodeLookupVariants(code);
  const placeholders = variants.map(() => '?').join(', ');
  const row = await env.DB.prepare(
    `SELECT * FROM inventory WHERE active = 1 AND LOWER(barcode) IN (${placeholders}) LIMIT 1`
  ).bind(...variants.map((v) => v.toLowerCase())).first();
  if (!row) {
    logScanEvent(env, { inventory_id: null, code, action: 'miss', source: 'manual', actor });
    return json({ error: 'Not found' }, 404);
  }
  logScanEvent(env, { inventory_id: row.id, code, action: 'lookup', source: 'manual', actor });
  return json({ item: row }, 200);
}

// ─── External data sources (USDA FoodData Central + Open Food Facts) ────────
// Admin-only, like the rest of inventory. USDA results are cached in memory
// (LRU, ~50 entries, 5-min TTL) so repeated edits don't re-hit upstream.

const usdaCache = createLruCache(50, 5 * 60 * 1000);

// GET /api/inventory/lookup-ingredient?q=…&limit=5 — USDA FoodData Central search.
// Falls back to DEMO_KEY when env.USDA_KEY is not set; signals that with the
// `demo` body flag (and X-Data-Source header) so the SPA can warn about the
// 30 req/hr limit. 3-second fetch timeout so a hung upstream can't leave the
// edit modal's search spinner spinning forever.
async function lookupIngredientUsda(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim();
  if (!q) return json({ error: 'Missing q parameter' }, 400);
  let limit = Number(url.searchParams.get('limit') || 5);
  if (!Number.isFinite(limit) || limit < 1 || limit > 10) limit = 5;

  const cacheKey = `${q}:${limit}`;
  const cached = usdaCache.get(cacheKey);
  if (cached) {
    return json({ candidates: cached.candidates, demo: cached.demo }, 200, { 'X-Data-Source': cached.demo ? 'demo' : 'usda' });
  }

  const apiKey = env.USDA_KEY || 'DEMO_KEY';
  const apiUrl = `https://api.nal.usda.gov/fdc/v1/foods/search?query=${encodeURIComponent(q)}&pageSize=${limit}&api_key=${encodeURIComponent(apiKey)}`;
  let data;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(apiUrl, { headers: { 'Accept': 'application/json' }, signal: ctrl.signal });
    if (!res.ok) return json({ error: 'USDA lookup failed', status: res.status }, 502);
    data = await res.json();
  } catch (e) {
    if (e && e.name === 'AbortError') return json({ error: 'USDA lookup timeout' }, 504);
    return json({ error: 'USDA lookup failed: ' + ((e && e.message) || e) }, 502);
  } finally {
    clearTimeout(timer);
  }

  const candidates = usdaCandidatesFromResponse(data);
  const demo = !env.USDA_KEY;
  usdaCache.set(cacheKey, { candidates, demo });
  return json({ candidates, demo }, 200, { 'X-Data-Source': demo ? 'demo' : 'usda' });
}

// GET /api/inventory/enrich?code=… — Open Food Facts product lookup by barcode.
const OFF_USER_AGENT = 'MuyRico/1.0 (contact@muy-rico.com)';

async function enrichInventoryOff(request, env, actor) {
  const url = new URL(request.url);
  const raw = (url.searchParams.get('code') || '').trim();
  const s = sanitizeBarcode(raw);
  // OFF only knows GTINs — non-numeric or implausibly short/long codes can't be enriched.
  if (!s.digits || s.digits.length < 8 || s.digits.length > 14) {
    logScanEvent(env, { inventory_id: null, code: raw, action: 'enrich_off_skipped', meta: { reason: 'non-gtin', format: s.format }, source: 'manual', actor });
    return json({ error: 'code must be a numeric barcode' }, 400);
  }
  const code = s.code;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 3000);
  try {
    const res = await fetch(`https://world.openfoodfacts.org/api/v3/product/${encodeURIComponent(code)}.json`, {
      headers: { 'User-Agent': OFF_USER_AGENT, 'Accept': 'application/json' },
      signal: ctrl.signal,
    });
    // OFF returns HTTP 404 for unknown barcodes — a clean miss, not an error
    if (res.status === 404) {
      logScanEvent(env, { inventory_id: null, code, action: 'enrich_off_miss', source: 'manual', actor });
      return json({ source: 'off', product: null }, 200);
    }
    if (!res.ok) {
      logScanEvent(env, { inventory_id: null, code, action: 'enrich_off_failed', meta: { status: res.status }, source: 'manual', actor });
      return json({ error: 'Open Food Facts lookup failed', status: res.status }, 502);
    }
    const data = await res.json();
    const product = data && data.product ? mapOffProduct(data.product) : null;
    logScanEvent(env, { inventory_id: null, code, action: 'enrich_off', meta: product ? { name: product.name, brand: product.brand } : null, source: 'manual', actor });
    return json({ source: 'off', product }, 200);
  } catch (e) {
    logScanEvent(env, { inventory_id: null, code, action: 'enrich_off_failed', meta: { error: String(e && e.message || e) }, source: 'manual', actor });
    if (e && e.name === 'AbortError') return json({ error: 'Open Food Facts timeout' }, 504);
    return json({ error: 'Open Food Facts lookup failed: ' + ((e && e.message) || e) }, 502);
  } finally {
    clearTimeout(timer);
  }
}

// ─── Scan audit trail ──────────────────────────────────────────────────────
// Every scan-relevant action lands in scan_events (migration 0038) so
// miscounts / binds / unbinds are traceable. Logging is best-effort: a failed
// INSERT must never break the scan flow itself.

async function logScanEvent(env, ev) {
  try {
    await env.DB.prepare(
      `INSERT INTO scan_events (inventory_id, code, action, delta, actor, source, meta)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      ev.inventory_id || null,
      ev.code || null,
      ev.action || 'lookup',
      ev.delta == null ? null : ev.delta,
      ev.actor || null,
      ev.source || 'manual',
      ev.meta ? JSON.stringify(ev.meta) : null
    ).run();
  } catch (e) {
    // swallow — logging is best-effort
  }
}

// POST /api/inventory/:id/adjust  body { delta: Number }
// Atomic quantity adjust (delta may be negative). Used by the scan modal's
// "Set the new count" stepper which sends delta = newCount − currentCount.
async function adjustInventoryItem(id, request, env, actor) {
  const body = await request.json().catch(() => ({}));
  const delta = Number(body.delta);
  if (!Number.isFinite(delta)) return json({ error: 'delta must be a finite number' }, 400);
  const r = await env.DB.prepare(
    `UPDATE inventory SET quantity = MAX(0, quantity + ?), updated_at = datetime('now') WHERE id = ? AND active = 1`
  ).bind(delta, id).run();
  if (!r.meta.changes) return json({ error: 'Not found or inactive' }, 404);
  const row = await env.DB.prepare('SELECT quantity FROM inventory WHERE id = ?').bind(id).first();
  logScanEvent(env, { inventory_id: id, code: null, action: 'adjust', delta, source: 'manual', actor });
  return json({ ok: true, quantity: row && row.quantity }, 200);
}

// GET /api/inventory/scan-history?limit=50 — page-wide scan audit trail.
async function listScanHistory(request, env) {
  const limit = Math.min(Number(new URL(request.url).searchParams.get('limit') || 50) || 50, 200);
  const { results } = await env.DB.prepare(
    'SELECT * FROM scan_events ORDER BY id DESC LIMIT ?'
  ).bind(limit).all();
  return json({ events: results }, 200);
}

// GET /api/inventory/:id/scan-history?limit=50 — per-item scan audit trail.
async function itemScanHistory(id, request, env) {
  const limit = Math.min(Number(new URL(request.url).searchParams.get('limit') || 50) || 50, 200);
  const { results } = await env.DB.prepare(
    'SELECT * FROM scan_events WHERE inventory_id = ? ORDER BY id DESC LIMIT ?'
  ).bind(id, limit).all();
  return json({ events: results }, 200);
}

// ─── Ingredient groups ───────────────────────────────────────────────────────

// GET /api/inventory/groups — groups with member items and the products that
// reference any member (used for the "used in" display + swap prompts).
async function listInventoryGroups(env) {
  const { results: groups } = await env.DB.prepare(
    'SELECT * FROM ingredient_groups WHERE active = 1 ORDER BY name ASC'
  ).all();
  const { results: items } = await env.DB.prepare(
    'SELECT * FROM inventory WHERE active = 1'
  ).all();
  const { results: prods } = await env.DB.prepare('SELECT id, name, recipe FROM products WHERE active = 1').all();

  const groupsOut = groups.map((g) => {
    const members = items.filter((i) => i.group_id === g.id);
    const memberIds = new Set(members.map((m) => m.id));
    const usedBy = prods
      .filter((p) => {
        const recipe = safeJsonParse(p.recipe, []);
        return recipe.some((r) => r && r.inventoryItemId && memberIds.has(r.inventoryItemId));
      })
      .map((p) => p.name);
    const active = members.find((m) => m.id === g.active_item_id) || null;
    return {
      id: g.id,
      name: g.name,
      category: g.category,
      active: g.active,
      active_item_id: g.active_item_id,
      active_item: active,
      members,
      used_by: usedBy,
    };
  });
  return json({ groups: groupsOut }, 200);
}

// POST /api/inventory/groups — create an ingredient group.
async function createInventoryGroup(request, env) {
  const body = await request.json();
  const name = String(body.name || '').trim();
  if (!name) return json({ error: 'Missing required field: name' }, 400);
  const id = typeof body.id === 'string' && body.id ? body.id : `grp_${Date.now().toString(36)}`;
  const category = body.category || null;
  const activeItemId = body.active_item_id || null;
  try {
    await env.DB.prepare(
      'INSERT INTO ingredient_groups (id, name, category, active_item_id) VALUES (?, ?, ?, ?)'
    ).bind(id, name, category, activeItemId).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id }, 201);
}

// PATCH /api/inventory/groups/:id — rename / recategorize / set the active item.
// Setting a new active item rewrites every product recipe line that references
// any member of the group to the new active id (all-or-nothing via batch).
async function updateInventoryGroup(id, request, env, actor) {
  const body = await request.json();
  const group = await env.DB.prepare('SELECT * FROM ingredient_groups WHERE id = ?').bind(id).first();
  if (!group) return json({ error: 'Not found' }, 404);

  const sets = [];
  const binds = [];
  const stmts = [];
  let newActiveId = group.active_item_id;
  const oldActiveId = group.active_item_id;

  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return json({ error: 'name must be a non-empty string' }, 400);
    sets.push('name = ?'); binds.push(name);
  }
  if (body.category !== undefined) {
    sets.push('category = ?'); binds.push(body.category || null);
  }

  const affectedProductIds = [];
  if (body.active_item_id !== undefined) {
    newActiveId = body.active_item_id || null;
    if (newActiveId === null) {
      return json({ error: 'active_item_id cannot be null; assign a member item' }, 400);
    }
    if (newActiveId !== oldActiveId) {
      const member = await env.DB.prepare(
        'SELECT id FROM inventory WHERE id = ? AND group_id = ? AND active = 1'
      ).bind(newActiveId, id).first();
      if (!member) return json({ error: 'Item is not an active member of this group' }, 400);
      const { results: members } = await env.DB.prepare(
        'SELECT id FROM inventory WHERE group_id = ?'
      ).bind(id).all();
      const memberIds = new Set(members.map((m) => m.id));
      const { results: prods } = await env.DB.prepare('SELECT id, recipe FROM products').all();
      for (const p of prods) {
        const recipe = safeJsonParse(p.recipe, []);
        const rewritten = rewriteRecipeForGroup(recipe, memberIds, newActiveId);
        if (JSON.stringify(rewritten) !== JSON.stringify(recipe)) {
          affectedProductIds.push(p.id);
          stmts.push(env.DB.prepare(
            `UPDATE products SET recipe = ?, updated_at = datetime('now') WHERE id = ?`
          ).bind(JSON.stringify(rewritten), p.id));
        }
      }
      sets.push('active_item_id = ?'); binds.push(newActiveId);
    }
  }

  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  stmts.push(env.DB.prepare(
    `UPDATE ingredient_groups SET ${sets.join(', ')} WHERE id = ?`
  ).bind(...binds));

  await env.DB.batch(stmts);

  if (newActiveId !== oldActiveId) {
    logScanEvent(env, {
      inventory_id: newActiveId,
      code: 'group:' + id,
      action: 'group_activate',
      meta: { groupId: id, from: oldActiveId, to: newActiveId, affected: affectedProductIds },
      source: 'manual',
      actor,
    });
  }
  return json({ ok: true, affectedProductIds }, 200);
}

async function createInventory(request, env, actor) {
  const body = await request.json();
  if (!body.id || !body.name || !body.category || !body.unit) {
    return json({ error: 'Missing required fields: id, name, category, unit' }, 400);
  }
  if (typeof body.id !== 'string' || body.id.length > 64) {
    return json({ error: 'id must be a short string' }, 400);
  }
  try {
    await env.DB.prepare(`
      INSERT INTO inventory
        (id, name, category, quantity, unit, reorder_level, cost_per_unit, supplier,
         ingredients_label, allergens, unit_weight, active, barcode,
         nutrition_source, nutrition_fetched_at, group_id, scope)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      body.id,
      body.name,
      body.category,
      Number(body.quantity) || 0,
      body.unit,
      Number(body.reorder_level) || 0,
      Number(body.cost_per_unit) || 0,
      body.supplier || null,
      body.ingredients_label || null,
      parseAllergens(body.allergens),
      typeof body.unit_weight === 'number' && !Number.isNaN(body.unit_weight) ? body.unit_weight : null,
      body.active === false ? 0 : 1,
      body.barcode || null,
      body.nutrition_source || null,
      body.nutrition_fetched_at || null,
      body.group_id || null,
      normalizeInventoryScope(body.scope),
    ).run();
  } catch (err) {
    const msg = String(err);
    if (msg.includes('UNIQUE') && msg.includes('inventory.barcode')) {
      const owner = body.barcode ? await env.DB.prepare(
        'SELECT id, name FROM inventory WHERE LOWER(barcode) = LOWER(?) LIMIT 1'
      ).bind(body.barcode).first() : null;
      logScanEvent(env, { inventory_id: null, code: body.barcode, action: 'conflict', meta: { conflict: owner }, source: 'manual', actor });
      return json({
        error: 'Barcode already bound to another item',
        code: 'barcode_conflict',
        conflict: owner || null,
      }, 409);
    }
    return json({ error: msg }, 400);
  }
  if (body.barcode) logScanEvent(env, { inventory_id: body.id, code: body.barcode, action: 'create', source: 'manual', actor });
  return json({ ok: true, id: body.id }, 201);
}

async function updateInventoryItem(id, request, env, actor) {
  const body = await request.json();

  // Group assignment validation + consistency: moving an item out of a group
  // whose active member it was must clear the group's active_item_id so the
  // group stays consistent (its active must be a member).
  if (body.group_id !== undefined) {
    if (body.group_id !== null) {
      const grp = await env.DB.prepare(
        'SELECT id FROM ingredient_groups WHERE id = ? AND active = 1'
      ).bind(body.group_id).first();
      if (!grp) return json({ error: 'Ingredient group not found' }, 400);
    }
    const prev = await env.DB.prepare('SELECT group_id FROM inventory WHERE id = ?').bind(id).first();
    if (prev && prev.group_id && prev.group_id !== body.group_id) {
      await env.DB.prepare(
        `UPDATE ingredient_groups SET active_item_id = NULL, updated_at = datetime('now')
         WHERE id = ? AND active_item_id = ?`
      ).bind(prev.group_id, id).run();
    }
  }

  const sets = [];
  const binds = [];
  for (const f of INVENTORY_FIELDS) {
    if (body[f] === undefined) continue;
    let val = body[f];
    if (f === 'active') val = val ? 1 : 0;
    if (f === 'scope') val = normalizeInventoryScope(val);
    if (f === 'allergens') val = parseAllergens(val);
    if (f === 'quantity' || f === 'reorder_level' || f === 'cost_per_unit' || f === 'unit_weight') {
      val = val === null || val === '' ? null : Number(val);
    }
    sets.push(`${f} = ?`);
    binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  // Detect barcode bind/unbind for the audit trail (only when the field is being written).
  let prevBarcode = null;
  if (body.barcode !== undefined) {
    const prev = await env.DB.prepare('SELECT barcode FROM inventory WHERE id = ?').bind(id).first();
    prevBarcode = prev ? prev.barcode : null;
  }
  try {
    var r = await env.DB.prepare(`UPDATE inventory SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  } catch (err) {
    // Unique-barcode conflict (idx_inventory_barcode). D1 reports it as
    // "UNIQUE constraint failed: inventory.barcode" — look up the owner.
    const msg = String(err);
    if (msg.includes('UNIQUE') && msg.includes('inventory.barcode')) {
      const code = body.barcode;
      const owner = code ? await env.DB.prepare(
        'SELECT id, name FROM inventory WHERE LOWER(barcode) = LOWER(?) LIMIT 1'
      ).bind(code).first() : null;
      logScanEvent(env, { inventory_id: id, code, action: 'conflict', meta: { conflict: owner }, source: 'manual', actor });
      return json({
        error: 'Barcode already bound to another item',
        code: 'barcode_conflict',
        conflict: owner || null,
      }, 409);
    }
    throw err;
  }
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  if (body.barcode !== undefined) {
    const newBarcode = body.barcode || null;
    if (newBarcode && newBarcode !== prevBarcode) {
      logScanEvent(env, { inventory_id: id, code: newBarcode, action: 'bind', source: 'manual', actor });
    } else if (!newBarcode && prevBarcode) {
      logScanEvent(env, { inventory_id: id, code: prevBarcode, action: 'unbind', source: 'manual', actor });
    }
  }
  return json({ ok: true }, 200);
}

async function deleteInventoryItem(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE inventory SET active = 0, updated_at = datetime('now') WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  await env.DB.prepare(
    `UPDATE ingredient_groups SET active_item_id = NULL, updated_at = datetime('now') WHERE active_item_id = ?`
  ).bind(id).run();
  return json({ ok: true }, 200);
}

// ─── Customers ──────────────────────────────────────────────────────────────

const CUSTOMER_FIELDS = ['name', 'phone', 'email', 'notes'];

async function listCustomers(env) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM customers WHERE active = 1 ORDER BY created_at DESC
  `).all();
  return json({ customers: results.map(snakeToCamelObject) }, 200);
}

async function getCustomer(id, env) {
  const row = await env.DB.prepare('SELECT * FROM customers WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  return json({ customer: snakeToCamelObject(row) }, 200);
}

async function createCustomer(request, env, actor) {
  const body = await request.json();
  if (!body.id || !body.name) return json({ error: 'Missing required fields: id, name' }, 400);
  if (typeof body.id !== 'string' || body.id.length > 64) return json({ error: 'id must be a short string' }, 400);

  const emailNorm = normalizeEmail(body.email);
  const phoneNorm = normalizePhone(body.phone);

  if (!body.force) {
    const { results: existingRows } = await env.DB.prepare(
      'SELECT id, name, active, email_normalized, phone_normalized FROM customers WHERE active = 1'
    ).all();

    const existing = existingRows.map(snakeToCamelObject);
    const match = matchCustomer(
      { name: body.name, email: body.email, phone: body.phone },
      existing
    );

    if (match) {
      return json({
        ok: false,
        duplicate: true,
        existingId: match.existingId,
        existingName: match.existingName,
        matchedBy: match.matchedBy,
      }, 200);
    }
  }

  try {
    await env.DB.prepare(`
      INSERT INTO customers (id, name, phone, email, email_normalized, phone_normalized, notes, created_at, active)
      VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), 1)
    `).bind(
      body.id, body.name, body.phone || null, body.email || null,
      emailNorm, phoneNorm, body.notes || null
    ).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }

  if (body.force) {
    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (0, ?, 'customer_created_despite_match')
    `).bind(actor).run();
  }

  return json({ ok: true, id: body.id }, 201);
}

async function updateCustomer(id, request, env, actor) {
  const body = await request.json();
  const sets = [], binds = [];
  for (const f of CUSTOMER_FIELDS) {
    const val = getBodyField(body, f);
    if (val === undefined) continue;
    sets.push(`${f} = ?`); binds.push(val);
    // Keep normalized columns in sync when email/phone changes
    if (f === 'email') {
      sets.push('email_normalized = ?'); binds.push(normalizeEmail(val));
    } else if (f === 'phone') {
      sets.push('phone_normalized = ?'); binds.push(normalizePhone(val));
    }
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE customers SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);

  // Backfill the new email onto any of this customer's orders that don't yet
  // have one, so statements/reminders work without recreating the order.
  if (body.email !== undefined && String(body.email || '').trim()) {
    const newEmail = String(body.email).trim();
    await env.DB.prepare(
      "UPDATE orders SET email = ? WHERE customer_id = ? AND (email IS NULL OR TRIM(email) = '')"
    ).bind(newEmail, id).run();
  }

  return json({ ok: true }, 200);
}

async function deleteCustomer(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE customers SET active = 0, updated_at = datetime('now') WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function listDuplicates(env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM customers WHERE active = 1 ORDER BY created_at ASC'
  ).all();
  const customers = results.map(snakeToCamelObject);
  const pairs = findDuplicates(customers);
  return json({ duplicates: pairs }, 200);
}

async function mergeCustomers(request, env, ctx, actor) {
  const body = await request.json();
  const { survivingId, mergedId } = body;
  if (!survivingId || !mergedId) return json({ error: 'Missing survivingId or mergedId' }, 400);
  if (survivingId === mergedId) return json({ error: 'Cannot merge a customer with itself' }, 400);

  const survivingRow = await env.DB.prepare('SELECT id, name, active, email, phone, email_normalized, phone_normalized, merged_into_id FROM customers WHERE id = ?').bind(survivingId).first();
  const mergedRow = await env.DB.prepare('SELECT id, name, active, email, phone, email_normalized, phone_normalized, merged_into_id FROM customers WHERE id = ?').bind(mergedId).first();
  if (!survivingRow || !mergedRow) return json({ error: 'Customer not found' }, 404);
  if (survivingRow.active !== 1 || mergedRow.active !== 1) return json({ error: 'Both customers must be active' }, 400);
  if (survivingRow.merged_into_id || mergedRow.merged_into_id) return json({ error: 'Cannot merge an already-merged customer' }, 400);

  const surviving = snakeToCamelObject(survivingRow);
  const merged = snakeToCamelObject(mergedRow);

  const match = matchCustomer(
    { name: merged.name, email: merged.email, phone: merged.phone },
    [surviving]
  );
  const matchedBy = match ? match.matchedBy : 'admin_manual';
  const matchedFields = JSON.stringify({
    surviving: { id: survivingId, name: surviving.name, email: surviving.email, phone: surviving.phone },
    merged: { id: mergedId, name: merged.name, email: merged.email, phone: merged.phone },
    matchedBy,
  });

  const { results: ordersToRelink } = await env.DB.prepare(
    'SELECT id FROM orders WHERE customer_id = ?'
  ).bind(mergedId).all();
  const relinkedCount = ordersToRelink.length;

  const statements = [];

  if (relinkedCount > 0) {
    statements.push(
      env.DB.prepare('UPDATE orders SET customer_id = ? WHERE customer_id = ?').bind(survivingId, mergedId)
    );
  }

  statements.push(
    env.DB.prepare("UPDATE customers SET active = 0, merged_into_id = ?, updated_at = datetime('now') WHERE id = ?")
      .bind(survivingId, mergedId)
  );

  statements.push(
    env.DB.prepare(`
      INSERT INTO customer_merges (surviving_id, merged_id, matched_by, matched_fields_json, merged_by)
      VALUES (?, ?, ?, ?, ?)
    `).bind(survivingId, mergedId, matchedBy, matchedFields, actor)
  );

  for (const o of ordersToRelink) {
    statements.push(
      env.DB.prepare("INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'customer:relinked')")
        .bind(o.id, actor)
    );
  }

  await env.DB.batch(statements);

  return json({ ok: true, survivingId, relinkedOrderCount: relinkedCount }, 200);
}

async function reverseMerge(mergeId, request, env, actor) {
  const mergeRow = await env.DB.prepare('SELECT * FROM customer_merges WHERE id = ?').bind(mergeId).first();
  if (!mergeRow) return json({ error: 'Merge record not found' }, 404);
  if (mergeRow.reversed_by) return json({ error: 'Merge already reversed' }, 400);

  await env.DB.batch([
    env.DB.prepare(
      "UPDATE customers SET active = 1, merged_into_id = NULL, updated_at = datetime('now') WHERE id = ?"
    ).bind(mergeRow.merged_id),
    env.DB.prepare(
      "UPDATE customer_merges SET reversed_by = ?, reversed_at = datetime('now') WHERE id = ?"
    ).bind(actor, mergeId),
  ]);

  return json({ ok: true, restoredId: mergeRow.merged_id }, 200);
}

// ─── Payments ───────────────────────────────────────────────────────────────

async function listPayments(request, env) {
  // Default stays active-only: eleven frontend consumers (Dashboard revenue,
  // both charts, the owed total, Payments totals, Orders balance maths) assume
  // the array is pre-filtered and none of them filter on `active` themselves.
  // Widening the default would silently change all of them at once.
  const includeVoided = new URL(request.url).searchParams.get('include_voided') === '1';
  const where = includeVoided ? '' : 'WHERE active = 1';
  const { results } = await env.DB.prepare(`
    SELECT * FROM payments ${where} ORDER BY date DESC, created_at DESC
  `).all();
  return json({ payments: results.map(snakeToCamelObject) }, 200);
}

// The read-sum-derive block every ledger write needs once its own statement is
// durable: order total, ACTIVE payments, derived status, guarded status write.
// Shared by createPayment, deletePayment and restorePayment so the three cannot
// drift into disagreeing answers about the same order.
//
// The read must run AFTER the caller's write — the sum it derives from is the
// point of the exercise, and a pre-write read derives the ledger state the
// caller just changed. Returns null when the order no longer exists, so a
// caller can tell "nothing to derive against" from "derivation ran".
//
// The totalCents > 0 guard: a derived 'unpaid' from (0 collected, 0 total)
// would park a 100%-discount order in the dashboard's awaiting-payment filter
// with a $0.00 balance, forever. Nothing is collectable, so there is nothing
// to derive.
async function rederiveOrderPaymentStatus(env, orderId) {
  const order = await env.DB.prepare(
    'SELECT total_cents FROM orders WHERE id = ?'
  ).bind(orderId).first();
  if (!order) return null;

  const active = await env.DB.prepare(
    'SELECT amount FROM payments WHERE order_id = ? AND active = 1'
  ).bind(orderId).all();
  const collected = activePaymentsCents((active && active.results) || []);
  const totalCents = Number(order.total_cents) || 0;
  const paymentStatus = derivePaymentStatus(collected, totalCents);
  const balanceCents = balanceCentsCents(collected, totalCents);

  if (totalCents > 0) {
    await env.DB.prepare('UPDATE orders SET payment_status = ? WHERE id = ?')
      .bind(paymentStatus, orderId).run();
  }

  return { paymentStatus, balanceCents };
}

async function createPayment(request, env, actor) {
  let body;
  try { body = await request.json(); } catch { body = {}; }

  const customerName = getBodyField(body, 'customer_name');
  if (!body.id || !customerName || !body.method) {
    return json({ error: 'Missing required fields: id, customer_name, method' }, 400);
  }
  if (!ALLOWED_PAYMENT.includes(body.method)) {
    return json({ error: `Invalid method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }

  const orderId = getBodyField(body, 'order_id');
  const amount = Number(body.amount) || 0;
  const methodDetails = getBodyField(body, 'method_details') || null;
  // `replace` defaults to TRUE so every pre-existing caller keeps today's exact
  // semantics. The falsy spellings are enumerated explicitly: a client sending
  // `replace: "false"` must not be read as true, because that deactivates the
  // order's prior payments — the exact failure this parameter exists to prevent.
  const replaceRaw = getBodyField(body, 'replace');
  const replace = replaceRaw === undefined || replaceRaw === null
    ? true
    : ![false, 0, '', 'false'].includes(replaceRaw);

  const insert = () => env.DB.prepare(`
    INSERT INTO payments (id, order_id, order_number, customer_name, amount, method, method_details, date, created_at, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 1)
  `).bind(
    body.id,
    orderId, // null on the orphan path, which returns early below.
    getBodyField(body, 'order_number') || null,
    customerName,
    amount,
    body.method,
    methodDetails,
    body.date || null,
  );

  // Orphan payment (no order): nothing to deactivate, nothing to derive.
  if (orderId == null) {
    try {
      await insert().run();
    } catch (err) {
      return json({ error: String(err) }, 400);
    }
    return json({ ok: true, id: body.id }, 201);
  }

  // Deactivate and insert commit as ONE batch. Previously the deactivate was a
  // separate statement outside the try/catch, so a failed insert left the order
  // with zero active payments while returning 400 to a client that logs and moves on.
  const stmts = [];
  if (replace) {
    stmts.push(env.DB.prepare(`
      UPDATE payments SET active = 0 WHERE order_id = ? AND active = 1
    `).bind(orderId));
  }
  stmts.push(insert());

  try {
    await env.DB.batch(stmts);
  } catch (err) {
    return json({ error: String(err) }, 400);
  }

  // Everything below runs AFTER the batch is durable. If it throws, the router
  // would return 500 for a payment that already committed — the same failure
  // class this handler exists to eliminate. The order_events insert alone can
  // do that: order_id is a foreign key (migrations/0001_initial.sql:29) and the
  // cron at api.js:445 deletes awaiting_payment orders, so one can disappear
  // between the read below and the insert. Log and still report success.
  // Deliberately left undefined: if a statement above throws before derivation
  // completes, these keys are omitted from the response so a caller can tell
  // "nothing is due" apart from "we could not determine this" — unlike the
  // missing-order path below, which likewise reports no derived fields.
  let paymentStatus;
  let balanceCents;
  try {
    const derived = await rederiveOrderPaymentStatus(env, orderId);
    // Order was deleted mid-flight; the payment row still stands on its own.
    if (!derived) return json({ ok: true, id: body.id }, 201);
    paymentStatus = derived.paymentStatus;
    balanceCents = derived.balanceCents;

    // Mirror the ledger row onto the order itself: receipt-html.js:15 reads
    // order.payment_method, and Orders.tsx falls back to a bare "Paid" without
    // it, so an order whose method lives only on `payments` produces a receipt
    // with no payment method on it. Written outside the helper's totalCents
    // guard on purpose — that guard exists because a *derived* status of
    // 'unpaid' on a $0.00 order is a lie, but the method is not derived: it is
    // simply how a payment that did land was paid, which stays true at any
    // order total. It is also the same value markPaid writes (api.js:1098), so
    // the two paths leave an order in the same shape.
    //
    // payment_sub_method is COALESCEd rather than assigned. markOrderPaid writes
    // the card brand and last4 there, and NO SPA payment supplies one — none of
    // the three recordPayment call sites passes a subMethod, so methodDetails is
    // always null on this path. A plain assignment would null the column the
    // moment the owner collects the balance in cash, destroying the only copy of
    // the card detail the customer paid with, and the receipt generated right
    // after would be the proof. COALESCE keeps a recorded sub-method and still
    // lets a payment that does supply one overwrite it.
    await env.DB.prepare('UPDATE orders SET payment_method = ?, payment_sub_method = COALESCE(?, payment_sub_method) WHERE id = ?')
      .bind(body.method, methodDetails, orderId).run();

    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:payment_recorded')
    `).bind(orderId, actor || 'unknown').run();
  } catch (e) {
    console.error('createPayment: payment committed but post-commit steps failed', e);
  }

  return json({ ok: true, id: body.id, paymentStatus, balanceCents }, 201);
}

async function deletePayment(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE payments SET active = 0 WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);

  // Same post-commit contract as restorePayment: the void is durable before
  // any of this runs, so a throw here must not become a 500 for a payment that
  // already stopped counting. paymentStatus/balanceCents stay undefined when
  // derivation did not complete, which is how createPayment already reports it.
  let paymentStatus;
  let balanceCents;
  try {
    const payment = await env.DB.prepare(
      'SELECT order_id FROM payments WHERE id = ?'
    ).bind(id).first();
    const orderId = payment && payment.order_id;
    // Orphan payment (no order): nothing to derive against, and
    // order_events.order_id is NOT NULL (migrations/0001_initial.sql:29).
    if (orderId == null) return json({ ok: true }, 200);

    const derived = await rederiveOrderPaymentStatus(env, orderId);
    // Order was deleted mid-flight; the voided row still stands on its own.
    if (!derived) return json({ ok: true }, 200);
    paymentStatus = derived.paymentStatus;
    balanceCents = derived.balanceCents;

    // Restoring writes its own event, so a void needs one too: without it the
    // audit log shows the un-void and never the void that preceded it.
    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:payment_voided')
    `).bind(orderId, actor || 'unknown').run();
  } catch (e) {
    console.error('deletePayment: payment voided but post-commit steps failed', e);
  }

  return json({ ok: true, paymentStatus, balanceCents }, 200);
}

// Reactivating a voided payment, NOT a second spelling of deletePayment.
// deletePayment sets active = 0, so calling it on an already-voided row is a
// no-op that still answers 200 — which is how the Payments "Restore" button
// shipped inert. Both read paths filter WHERE active = 1 and nothing else
// un-deactivated a row, so without this a voided payment was unrecoverable
// from the app. Soft, like the void: the row is an audit record and is never
// removed from D1.
async function restorePayment(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE payments SET active = 1 WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);

  // Everything below runs AFTER the reactivate is durable. Flipping active back
  // to 1 changes the order's ledger sum, so the order's cached payment_status
  // is now stale — leaving it is exactly the "status disagrees with the ledger"
  // failure this handler exists to prevent. A throw here would return 500 for a
  // restore that already committed, so log and still report success. The
  // derived keys are left undefined when derivation did not run, which is how
  // createPayment already distinguishes a re-derived status from a failed one.
  let paymentStatus;
  let balanceCents;
  try {
    const payment = await env.DB.prepare(
      'SELECT order_id FROM payments WHERE id = ?'
    ).bind(id).first();
    const orderId = payment && payment.order_id;
    // Orphan payment (no order): nothing to derive against, and
    // order_events.order_id is NOT NULL (migrations/0001_initial.sql:29).
    if (orderId == null) return json({ ok: true }, 200);

    // Sums AFTER the reactivate, so the restored row is in it.
    const derived = await rederiveOrderPaymentStatus(env, orderId);
    // Order was deleted mid-flight; the payment row still stands on its own.
    if (!derived) return json({ ok: true }, 200);
    paymentStatus = derived.paymentStatus;
    balanceCents = derived.balanceCents;

    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:payment_restored')
    `).bind(orderId, actor || 'unknown').run();
  } catch (e) {
    console.error('restorePayment: payment restored but post-commit steps failed', e);
  }

  return json({ ok: true, paymentStatus, balanceCents }, 200);
}

// ─── Label templates ─────────────────────────────────────────────────────────

const LABEL_FIELDS = [
  'name', 'shape', 'bg_color', 'accent_color', 'text_color', 'business_name',
  'product_name', 'details', 'ingredients', 'allergens', 'net_weight', 'price',
  'show_price', 'show_best_by', 'best_by_days', 'best_by_date', 'logo_emoji', 'logo_image', 'logo_size',
  'font', 'business_id_mode', 'address', 'phone_number', 'registration_number',
  'show_disclaimer', 'label_width', 'label_height', 'display_order',
  'elements', 'website_url', 'orientation',
  'disclaimer_variant', 'product_type', 'net_weight_us', 'net_weight_metric',
  'allergen_tags', 'no_allergens_confirmed', 'nutrient_claim', 'bg_image', 'avery_preset',
  'template_kind', 'product_id', 'linked_market_item_id',
];

// FDA major allergens for auto-tagging from allergen text
const FDA_ALLERGENS = ['milk', 'eggs', 'wheat', 'soybeans', 'soy', 'peanuts', 'tree nuts', 'fish', 'shellfish', 'sesame'];

function parseAllergenTags(allergenText) {
  if (!allergenText) return [];
  const lower = allergenText.toLowerCase();
  return FDA_ALLERGENS.filter(a => lower.includes(a));
}

async function generateLabelsForOrder(env, orderId, body) {
  if (!body || !body.items_json) {
    console.error(`generateLabelsForOrder: no items_json for order ${orderId}`);
    return 0;
  }
  let items = [];
  try {
    items = typeof body.items_json === 'string' ? JSON.parse(body.items_json) : body.items_json;
  } catch(e) {
    console.error(`generateLabelsForOrder: failed to parse items_json for order ${orderId}:`, e);
    return 0;
  }
  if (!Array.isArray(items) || items.length === 0) {
    console.error(`generateLabelsForOrder: empty items array for order ${orderId}`);
    return 0;
  }

  const profileRow = await env.DB.prepare("SELECT * FROM business_profile WHERE id = 'singleton'").first();
  const profile = profileRow || {};
  const foodColoring = (body.food_coloring || '').trim();
  // Products that can be tinted with food coloring (mirrors COLORABLE_PRODUCTS in OrderModal.tsx).
  // The disclosure is only appended to labels for these products, not the whole order.
  const COLORABLE_PRODUCTS = ['prod_cupcakes', 'prod_cakepop', 'prod_custom_cake'];
  const orderPrefix = `MR-${orderId}`;

  // Load all products once for name-based fallback matching
  const { results: allProducts } = await env.DB.prepare('SELECT * FROM products WHERE active = 1').all();

  // One label per line item, or per quoted sub-item when a quote-converted
  // line carries subItems (see expandOrderLineItems).
  const entries = expandOrderLineItems(items, allProducts);

  let generated = 0;

  for (const entry of entries) {
    const product = entry.product;
    const item = entry.item;

    // Label identity = the line item's own name (includes flavor/pack, e.g.
    // "Cupcakes (6) (Cupcake flavor: Chocolate)") so each flavor gets its own label.
    const itemName = entry.displayName;

    // Skip if label already exists for this order + item (active only)
    const existing = await env.DB.prepare(
      `SELECT id FROM label_templates WHERE name = ? AND active = 1 LIMIT 1`
    ).bind(`${orderPrefix} - ${itemName}`).first();
    if (existing) continue;

    const labelId = `label_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const labelName = `${orderPrefix} - ${itemName}`;

    // Clone the product's design template when one exists; else fall back to defaults.
    const prodTemplate = await env.DB.prepare(
      `SELECT * FROM label_templates WHERE template_kind = 'product' AND product_id = ? AND active = 1 LIMIT 1`
    ).bind(product.id).first();
    const t = prodTemplate;

    // Append food coloring disclosure to ingredients and allergens if provided
    // (only for products that can actually be tinted — e.g. not Conchas)
    let ingredients = t?.ingredients || product.ingredients || '';
    let allergens = t?.allergens || product.allergens || '';
    if (foodColoring && COLORABLE_PRODUCTS.includes(product.id)) {
      ingredients += ` Food coloring: ${foodColoring}.`;
      const dyeKeywords = ['Red 40', 'Red 3', 'Blue 1', 'Blue 2', 'Green 3', 'Yellow 5', 'Yellow 6', 'Violet 1', 'FD&C'];
      const usedDyes = dyeKeywords.filter(d => foodColoring.toLowerCase().includes(d.toLowerCase()));
      if (usedDyes.length > 0 && !allergens.toLowerCase().includes('color')) {
        allergens += ` Contains artificial color(s): ${usedDyes.join(', ')}.`;
      }
    }

    const bestByDays = Number(t?.best_by_days) || 7;

    const label = {
      id: labelId,
      name: labelName,
      template_kind: 'order',
      product_id: product.id,
      shape: t?.shape || 'rounded',
      bg_color: t?.bg_color || '#FBF3E7',
      accent_color: t?.accent_color || '#C17A3F',
      text_color: t?.text_color || '#4A3222',
      business_name: t?.business_name || profile.name || 'Muy Rico',
      product_name: itemName,
      details: t?.details || product.description || '',
      ingredients,
      allergens,
      net_weight: t?.net_weight || '',
      // Quote sub-items have no per-item price (the quote is a lump sum), so
      // their labels suppress the price rather than print a catalog price.
      price: entry.isSubItem ? '' : `$${((item.price || product.price) || 0).toFixed(2)}`,
      show_price: entry.showPrice ?? (t?.show_price ?? 1),
      show_best_by: t?.show_best_by ?? 1,
      best_by_days: bestByDays,
      logo_emoji: t?.logo_emoji || product.emoji || '🧁',
      logo_image: t?.logo_image || product.image_url || null,
      logo_size: Number(t?.logo_size) || 16,
      font: t?.font || "'Cormorant Garamond', Georgia, serif",
      business_id_mode: t?.business_id_mode || 'registration',
      address: t?.address || profile.address || '',
      phone_number: t?.phone_number || profile.phone || '',
      registration_number: t?.registration_number || profile.registration_number || '',
      show_disclaimer: t?.show_disclaimer ?? 1,
      label_width: Number(t?.label_width) || 3,
      label_height: Number(t?.label_height) || 4,
      display_order: 0,
      elements: t?.elements || null,
      website_url: t?.website_url || profile.website || 'https://muy-rico.com',
      orientation: t?.orientation || 'portrait',
      disclaimer_variant: t?.disclaimer_variant || 'standard',
      product_type: t?.product_type || 'standard',
      net_weight_us: t?.net_weight_us || '',
      net_weight_metric: t?.net_weight_metric || '',
      allergen_tags: t?.allergen_tags || JSON.stringify(parseAllergenTags(allergens)),
      no_allergens_confirmed: t?.no_allergens_confirmed || 0,
      nutrient_claim: t?.nutrient_claim || 0,
      bg_image: t?.bg_image || null,
      avery_preset: t?.avery_preset || 'single',
      active: 1,
      best_by_date: new Date(Date.now() + (bestByDays * 86400000)).toISOString().slice(0, 10),
    };

    const cols = ['id', ...LABEL_FIELDS, 'active'];
    const placeholders = cols.map(() => '?').join(', ');
    const binds = cols.map(c => label[c] ?? null);

    try {
      await env.DB.prepare(`INSERT INTO label_templates (${cols.join(', ')}) VALUES (${placeholders})`).bind(...binds).run();
      generated++;
    } catch(e) {
      console.error('Failed to auto-generate label:', e);
    }
  }
  return generated;
}

// Generate labels for a single order by ID (on-demand, for historical orders)
async function generateLabelsForOrderById(orderId, env) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return json({ error: 'Order not found' }, 404);
  const generated = await generateLabelsForOrder(env, orderId, order);
  return json({ ok: true, orderId, generated }, 200);
}

// ─── Order balance statements ────────────────────────────────────────────────

async function loadActivePayments(env, orderId) {
  const { results } = await env.DB.prepare(
    'SELECT id, amount, method, method_details, date FROM payments WHERE order_id = ? AND active = 1 ORDER BY date ASC'
  ).bind(orderId).all();
  return results || [];
}

async function ensurePayToken(env, order) {
  if (order.pay_token) return order.pay_token;
  const token = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  await env.DB.prepare('UPDATE orders SET pay_token = ? WHERE id = ?').bind(token, order.id).run();
  return token;
}

function statementPayUrl(order, token) {
  return `https://muy-rico.com/pay-order.html?o=${order.id}&t=${token}`;
}

function paymentsForEmail(payments, isEn) {
  return payments.map((p) => ({
    date: String(p.date || '').slice(0, 10),
    methodLabel: buildMethodLabel({ payment_method: p.method, payment_sub_method: p.method_details }, isEn),
    amountCents: Math.round((Number(p.amount) || 0) * 100),
  }));
}

async function sendStatementEmail(env, order, payments, balanceCents, token) {
  const email = order.email;
  if (!email || !env.RESEND_API_KEY) return { ok: false, skipped: true };
  const isEn = order.language === 'en';
  const payUrl = statementPayUrl(order, token);
  const html = buildReceiptHtml(order, isEn, {
    payments: paymentsForEmail(payments, isEn),
    balanceCents,
    payUrl,
  });
  const balance = '$' + (balanceCents / 100).toFixed(2);
  const paidCents = payments.reduce((s, p) => s + Math.round((Number(p.amount) || 0) * 100), 0);
  const text = [
    'Muy Rico Bakery — ' + (isEn ? 'BALANCE REMINDER' : 'RECORDATORIO DE SALDO'),
    '',
    (isEn ? 'Hi ' : 'Hola ') + order.customer_name + ',',
    isEn
      ? `Our records show a balance of ${balance} on your order from ${order.pickup_date}.`
      : `Nuestros registros muestran un saldo de ${balance} en tu pedido del ${order.pickup_date}.`,
    '',
    (isEn ? 'Total: ' : 'Total: ') + '$' + ((Number(order.total_cents) || 0) / 100).toFixed(2),
    (isEn ? 'Paid to date: ' : 'Pagado a la fecha: ') + '$' + (paidCents / 100).toFixed(2),
    (isEn ? 'Balance due: ' : 'Saldo pendiente: ') + balance,
    '',
    (isEn ? 'Pay online: ' : 'Paga en línea: ') + payUrl,
    '',
    isEn ? 'Questions? Reply to this email or call/text (616) 218-3582.' : '¿Preguntas? Responde a este correo o llámanos al (616) 218-3582.',
    'Muy Rico Bakery · Holland, Michigan · Familia · Tradición · Sabor',
  ].join('\n');

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'orders@muy-rico.com',
        to: [email],
        subject: statementSubject(order, isEn),
        text,
        html,
      }),
    });
    if (!res.ok) {
      console.error('statement email failed', res.status, await res.text().catch(() => ''));
      return { ok: false };
    }
    const data = await res.json().catch(() => ({}));
    return { ok: true, messageId: data.id || null };
  } catch (e) {
    console.error('statement email failed:', e);
    return { ok: false };
  }
}

async function logStatement(env, order, { paidCents, balanceCents, emailResult, actor }) {
  const id = `stmt_${order.id}_${Date.now().toString(36)}`;
  const status = emailResult && emailResult.ok ? 'sent' : 'failed';
  await env.DB.prepare(`
    INSERT INTO order_statements
      (id, order_id, customer_name, email, language, total_cents, paid_cents, balance_cents, status, message_id, sent_by)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    id, order.id, order.customer_name || '', order.email || null, order.language || 'es',
    Number(order.total_cents) || 0, paidCents, balanceCents, status,
    (emailResult && emailResult.messageId) || null, actor || 'system',
  ).run();
  await env.DB.prepare(
    `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
  ).bind(order.id, actor || 'system', status === 'sent' ? 'statement:sent' : 'statement:failed').run();
}

async function deliverStatement(env, order, actor, opts = {}) {
  const today = new Date().toISOString().slice(0, 10);
  const payments = await loadActivePayments(env, order.id);
  const balanceCents = orderBalanceCents(order, payments);
  if (!String(order.email || '').trim()) return { outcome: 'no-email', balanceCents };
  if (!isStatementEligible(order, { balanceCents, today, requireOverdue: opts.requireOverdue !== false })) return { outcome: 'not-eligible', balanceCents };

  const token = await ensurePayToken(env, order);
  const emailResult = await sendStatementEmail(env, order, payments, balanceCents, token);
  const paidCents = payments.reduce((s, p) => s + Math.round((Number(p.amount) || 0) * 100), 0);
  await logStatement(env, order, { paidCents, balanceCents, emailResult, actor });

  const latest = await env.DB.prepare(
    "SELECT MAX(created_at) AS last_sent_at FROM order_statements WHERE order_id = ? AND status = 'sent'"
  ).bind(order.id).first();

  return {
    outcome: emailResult.ok ? 'sent' : 'failed',
    balanceCents,
    messageId: emailResult.messageId || null,
    lastSentAt: (latest && latest.last_sent_at) || null,
  };
}

async function sendOrderStatement(orderId, env, actor) {
  const order = await env.DB.prepare(
    "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
    "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
  ).bind(orderId).first();
  if (!order) return json({ error: 'Not found' }, 404);
  const result = await deliverStatement(env, order, actor, { requireOverdue: false });
  if (result.outcome === 'no-email') return json({ error: 'Order has no email' }, 400);
  if (result.outcome === 'not-eligible') {
    return json({ error: 'Not eligible for a balance statement' }, 409);
  }
  if (result.outcome === 'failed') {
    return json({ ok: false, error: 'Statement email could not be sent', balanceCents: result.balanceCents }, 502);
  }
  return json({
    ok: true,
    status: 'sent',
    balanceCents: result.balanceCents,
    lastSentAt: result.lastSentAt,
  }, 200);
}

async function sendOverdueStatements(env, actor) {
  const today = new Date().toISOString().slice(0, 10);

  const { results: candidates } = await env.DB.prepare(
    `SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email
     FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
     WHERE o.status != 'cancelled' AND pickup_date IS NOT NULL AND pickup_date < ?`
  ).bind(today).all();

  const ids = (candidates || []).map((o) => o.id);
  const paymentsByOrder = {};
  const lastSentByOrder = {};
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    const { results: payRows } = await env.DB.prepare(
      `SELECT order_id, amount FROM payments WHERE active = 1 AND order_id IN (${placeholders})`
    ).bind(...ids).all();
    for (const r of payRows || []) (paymentsByOrder[r.order_id] ||= []).push(r);

    const { results: sentRows } = await env.DB.prepare(
      `SELECT order_id, MAX(created_at) AS last_sent_at FROM order_statements
        WHERE status = 'sent' AND order_id IN (${placeholders}) GROUP BY order_id`
    ).bind(...ids).all();
    for (const r of sentRows || []) lastSentByOrder[r.order_id] = r.last_sent_at;
  }

  const { send, skipped } = selectStatementRecipients(
    candidates, paymentsByOrder, lastSentByOrder, { today }
  );

  const results = [];
  let sent = 0;
  let failed = 0;
  for (const { order } of send) {
    try {
      const result = await deliverStatement(env, order, actor);
      if (result.outcome === 'sent') sent++;
      else failed++;
      results.push({ orderId: order.id, outcome: result.outcome });
    } catch (e) {
      console.error('sendOverdueStatements: failed for order', order.id, e);
      failed++;
      results.push({ orderId: order.id, outcome: 'failed' });
    }
  }

  return json({ ok: true, sent, failed, skipped, results }, 200);
}

// Backfill labels for ALL past orders that don't already have labels
async function backfillAllOrderLabels(env) {
  const { results: orders } = await env.DB.prepare(
    `SELECT * FROM orders WHERE status NOT IN ('cancelled') ORDER BY id ASC`
  ).all();

  let generated = 0;
  for (const order of orders) {
    const before = await env.DB.prepare(
      `SELECT COUNT(*) as cnt FROM label_templates WHERE (name LIKE ? OR name LIKE ?) AND active = 1`
    ).bind(`MR-${order.id} - %`, `Order #${order.id}%`).first();
    const alreadyHasLabels = before && before.cnt > 0;
    if (!alreadyHasLabels) {
      try {
        generated += await generateLabelsForOrder(env, order.id, order);
      } catch(e) {
        console.error(`backfillAllOrderLabels: failed for order ${order.id}:`, e);
      }
    }
  }
  return json({ ok: true, ordersProcessed: orders.length, labelsGenerated: generated }, 200);
}

async function uploadDataUrlToR2(dataUrl, env) {
  const [meta, b64] = dataUrl.split(',');
  const mimeMatch = meta.match(/data:(.*?);base64/);
  const ext = (mimeMatch ? mimeMatch[1].split('/')[1] : 'png').replace('jpeg', 'jpg');
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const key = `labels/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  await env.IMAGES_BUCKET.put(key, bin, { httpMetadata: { contentType: mimeMatch ? mimeMatch[1] : 'image/png' } });
  return `https://pub-${env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af'}.r2.dev/${key}`;
}

async function listLabelTemplates(env) {
  const { results } = await env.DB.prepare(`
    SELECT * FROM label_templates WHERE active = 1 ORDER BY display_order ASC, name ASC
  `).all();
  return json({ labelTemplates: results.map(snakeToCamelObject) }, 200);
}

async function getLabelTemplate(id, env) {
  const row = await env.DB.prepare('SELECT * FROM label_templates WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  return json({ labelTemplate: snakeToCamelObject(row) }, 200);
}

async function createLabelTemplate(request, env, actor) {
  const body = await request.json();
  if (!body.id || !body.name) return json({ error: 'Missing required fields: id, name' }, 400);
  if (typeof body.id !== 'string' || body.id.length > 64) return json({ error: 'id must be a short string' }, 400);
  if (body.logo_image && typeof body.logo_image === 'string' && body.logo_image.startsWith('data:')) {
    try {
      body.logo_image = await uploadDataUrlToR2(body.logo_image, env);
    } catch (e) { return json({ error: 'logo upload failed: ' + String(e) }, 400); }
  }
  const cols = ['id', ...LABEL_FIELDS];
  const placeholders = cols.map(() => '?').join(', ');
  const binds = [body.id];
  for (const f of LABEL_FIELDS) {
    let val = getBodyField(body, f) ?? null;
    if (f === 'template_kind') val = val || 'custom';
    if (f === 'linked_market_item_id') val = val ? String(val).trim() || null : null;
    if (f === 'show_price' || f === 'show_best_by' || f === 'show_disclaimer') val = val ? 1 : 0;
    if (f === 'best_by_days' || f === 'label_width' || f === 'label_height' || f === 'display_order') val = val === null || val === '' ? 0 : Number(val);
    if (f === 'elements' && typeof val === 'object' && val !== null) val = JSON.stringify(val);
    if (f === 'allergen_tags' && Array.isArray(val)) val = JSON.stringify(val);
    if (f === 'no_allergens_confirmed' || f === 'nutrient_claim' || f === 'show_price' || f === 'show_best_by' || f === 'show_disclaimer') val = val ? 1 : 0;
    if (f === 'best_by_days' || f === 'label_width' || f === 'label_height' || f === 'display_order') val = val === null || val === '' ? 0 : Number(val);
    binds.push(val);
  }
  try {
    await env.DB.prepare(`INSERT INTO label_templates (${cols.join(', ')}) VALUES (${placeholders})`).bind(...binds).run();
  } catch (err) {
    return json({ error: String(err) }, 400);
  }
  return json({ ok: true, id: body.id }, 201);
}

async function updateLabelTemplate(id, request, env, actor) {
  const body = await request.json();
  if (body.logo_image && typeof body.logo_image === 'string' && body.logo_image.startsWith('data:')) {
    try {
      body.logo_image = await uploadDataUrlToR2(body.logo_image, env);
    } catch (e) { return json({ error: 'logo upload failed: ' + String(e) }, 400); }
  }
  const sets = [], binds = [];
  for (const f of LABEL_FIELDS) {
    const valInBody = getBodyField(body, f);
    if (valInBody === undefined) continue;
    let val = valInBody;
    if (f === 'linked_market_item_id') val = val ? String(val).trim() || null : null;
    if (f === 'show_price' || f === 'show_best_by' || f === 'show_disclaimer') val = val ? 1 : 0;
    if (f === 'best_by_days' || f === 'label_width' || f === 'label_height' || f === 'display_order') val = val === null || val === '' ? null : Number(val);
    if (f === 'elements' && typeof val === 'object' && val !== null) val = JSON.stringify(val);
    if (f === 'allergen_tags' && Array.isArray(val)) val = JSON.stringify(val);
    if (f === 'no_allergens_confirmed' || f === 'nutrient_claim' || f === 'show_price' || f === 'show_best_by' || f === 'show_disclaimer') val = val ? 1 : 0;
    if (f === 'best_by_days' || f === 'label_width' || f === 'label_height' || f === 'display_order') val = val === null || val === '' ? null : Number(val);
    sets.push(`${f} = ?`); binds.push(val);
  }
  if (!sets.length) return json({ error: 'Nothing to update' }, 400);
  sets.push("updated_at = datetime('now')");
  binds.push(id);
  const r = await env.DB.prepare(`UPDATE label_templates SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function deleteLabelTemplate(id, env, actor) {
  const r = await env.DB.prepare(`UPDATE label_templates SET active = 0, updated_at = datetime('now') WHERE id = ?`).bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function recordLabelPrint(labelId, request, env, actorName) {
  const body = await request.json().catch(() => ({}));
  const rawCopies = Math.round(Number(body.copies) || 1);
  const copies = Math.max(1, Math.min(500, Number.isFinite(rawCopies) ? rawCopies : 1));
  const method = ['bluetooth', 'browser', 'pdf'].includes(body.method) ? body.method : 'bluetooth';
  const isReprint = Boolean(body.is_reprint);
  const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim().slice(0, 200) : null;

  const labelRow = labelId && labelId !== 'new'
    ? await env.DB.prepare('SELECT id, name, linked_market_item_id FROM label_templates WHERE id = ?').bind(labelId).first()
    : null;
  const labelName = String(labelRow?.name || body.label_name || 'Untitled Label').trim().slice(0, 120) || 'Untitled Label';

  const resolvedItemId = body.linked_market_item_id !== undefined
    ? (body.linked_market_item_id ? String(body.linked_market_item_id).trim() || null : null)
    : (labelRow?.linked_market_item_id || null);

  const syncRequested = body.sync_stock !== false;
  let stockDelta = 0;
  let updatedItem = null;

  if (!isReprint && syncRequested && resolvedItemId) {
    const itemRow = await env.DB.prepare(
      `SELECT mi.*, COALESCE(NULLIF(TRIM(mi.image_url), ''), p.image_url) AS resolved_image_url
       FROM market_items mi
       LEFT JOIN products p ON p.id = mi.source_product_id
       WHERE mi.id = ?`
    ).bind(resolvedItemId).first();

    if (itemRow) {
      const isBundle = normalizeBundleItems(itemRow.bundle_items_json, itemRow.id).length > 0;
      const calc = computeLabelPrintStockUpdate({
        currentStockQty: itemRow.stock_qty,
        copies,
        isReprint,
        syncStock: syncRequested,
        isBundle,
      });
      if (calc.stockDelta > 0) {
        stockDelta = calc.stockDelta;
        await env.DB.prepare(
          `UPDATE market_items
           SET stock_qty = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).bind(calc.nextStockQty, resolvedItemId).run();

        await insertMarketStockLog(env, {
          marketItemId: resolvedItemId,
          itemName: itemRow.name,
          previousQty: itemRow.stock_qty != null ? Number(itemRow.stock_qty) : null,
          newQty: calc.nextStockQty,
          delta: stockDelta,
          source: 'label_print',
          refId: labelId,
          note: note || `Printed ${copies} "${labelName}" label${copies === 1 ? '' : 's'} (${method})`,
          actor: actorName || null,
        });

        const freshItem = await env.DB.prepare(
          `SELECT mi.*, COALESCE(NULLIF(TRIM(mi.image_url), ''), p.image_url) AS resolved_image_url
           FROM market_items mi
           LEFT JOIN products p ON p.id = mi.source_product_id
           WHERE mi.id = ?`
        ).bind(resolvedItemId).first();
        if (freshItem) {
          updatedItem = normalizeMarketItemRow({ ...freshItem, image_url: freshItem.resolved_image_url });
        }
      }
    }
  }

  const ins = await env.DB.prepare(
    `INSERT INTO label_print_logs
      (label_id, label_name, linked_market_item_id, copies, method, is_reprint, stock_delta, actor, note)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    labelId || 'new',
    labelName,
    resolvedItemId,
    copies,
    method,
    isReprint ? 1 : 0,
    stockDelta,
    actorName || null,
    note,
  ).run();

  const logId = ins.meta?.last_row_id;
  const logRow = logId
    ? await env.DB.prepare('SELECT * FROM label_print_logs WHERE id = ?').bind(logId).first()
    : null;

  return json({
    ok: true,
    log: logRow
      ? {
          ...logRow,
          id: Number(logRow.id),
          copies: Number(logRow.copies),
          is_reprint: Boolean(Number(logRow.is_reprint)),
          stock_delta: Number(logRow.stock_delta),
        }
      : null,
    updated_item: updatedItem,
  }, 201);
}

async function listLabelPrintLogs(url, env) {
  const labelId = url.searchParams.get('label_id');
  const marketItemId = url.searchParams.get('market_item_id');
  const limit = Math.max(1, Math.min(200, Math.round(Number(url.searchParams.get('limit')) || 50)));

  const clauses = [];
  const binds = [];
  if (labelId) {
    clauses.push('lpl.label_id = ?');
    binds.push(labelId);
  }
  if (marketItemId) {
    clauses.push('lpl.linked_market_item_id = ?');
    binds.push(marketItemId);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await env.DB.prepare(
    `SELECT lpl.*, mi.name AS linked_item_name
     FROM label_print_logs lpl
     LEFT JOIN market_items mi ON mi.id = lpl.linked_market_item_id
     ${where}
     ORDER BY lpl.created_at DESC, lpl.id DESC
     LIMIT ?`
  ).bind(...binds, limit).all();

  return json({
    logs: (results || []).map((row) => ({
      ...row,
      id: Number(row.id),
      copies: Number(row.copies) || 0,
      is_reprint: Boolean(Number(row.is_reprint)),
      stock_delta: Number(row.stock_delta) || 0,
    })),
  });
}

// ─── Business profile (singleton) ────────────────────────────────────────────

const PROFILE_FIELDS = [
  'name', 'tagline', 'address', 'phone', 'email', 'website', 'registration_number',
  'accepted_methods', 'cashtag', 'venmo_handle', 'apple_pay_enabled', 'stripe_connected',
  'business_type', 'reminders',
];

async function getProfile(env) {
  const row = await env.DB.prepare("SELECT * FROM business_profile WHERE id = 'singleton'").first();
  if (!row) return json({ profile: null }, 200);
  return json({ profile: snakeToCamelObject(row) }, 200);
}

async function updateProfile(request, env, actor) {
  const body = await request.json();
  const cols = ['id', ...PROFILE_FIELDS];
  const binds = [];
  for (const f of PROFILE_FIELDS) {
    let val = getBodyField(body, f);
    if (f === 'apple_pay_enabled' || f === 'stripe_connected') val = val ? 1 : 0;
    if (f === 'accepted_methods' && typeof val === 'object') val = JSON.stringify(val);
    if (f === 'reminders' && typeof val === 'object' && val !== null) val = JSON.stringify(val);
    binds.push(val ?? null);
  }
  try {
    await env.DB.prepare(`
      INSERT INTO business_profile (${cols.join(', ')}) VALUES (?, ${PROFILE_FIELDS.map(() => '?').join(', ')})
      ON CONFLICT(id) DO UPDATE SET ${PROFILE_FIELDS.map((f) => `${f} = excluded.${f}`).join(', ')}, updated_at = datetime('now')
    `).bind('singleton', ...binds).run();
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
  return json({ ok: true }, 200);
}

// ─── Cake Quotes ────────────────────────────────────────────────────────────

const INVOICE_FIELDS = [
  'id', 'number', 'status', 'customer_name', 'email', 'phone', 'language', 'customer_id',
  'issue_date', 'due_date', 'payment_options', 'total_cents', 'notes', 'admin_notes',
  'public_token', 'paid_cents', 'paid_at', 'payment_method', 'payment_sub_method', 'payment_ref',
  'converted_order_id', 'created_at', 'updated_at', 'created_by',
];

function rowToInvoice(r) {
  return {
    id: r.id,
    number: r.number,
    status: r.status,
    customer_name: r.customer_name,
    email: r.email,
    phone: r.phone,
    language: r.language || 'es',
    customer_id: r.customer_id,
    issue_date: r.issue_date,
    due_date: r.due_date,
    payment_options: r.payment_options || 'both',
    total_cents: r.total_cents,
    notes: r.notes,
    admin_notes: r.admin_notes,
    public_token: r.public_token,
    paid_cents: r.paid_cents,
    paid_at: r.paid_at,
    payment_method: r.payment_method,
    payment_sub_method: r.payment_sub_method,
    payment_ref: r.payment_ref,
    converted_order_id: r.converted_order_id,
    created_at: r.created_at,
    updated_at: r.updated_at,
    created_by: r.created_by,
    items: [],
  };
}

async function loadInvoiceOr404(id, env) {
  return env.DB.prepare(
    `SELECT ${INVOICE_FIELDS.join(', ')} FROM invoices WHERE id = ?`
  ).bind(id).first();
}

async function getInvoiceItems(env, invoiceId) {
  const { results } = await env.DB.prepare(
    'SELECT id, invoice_id, description, qty, unit_price_cents, sort_order FROM invoice_items WHERE invoice_id = ? ORDER BY sort_order ASC, id ASC'
  ).bind(invoiceId).all();
  return (results || []).map((r) => ({
    id: r.id,
    description: r.description,
    qty: r.qty,
    unit_price_cents: r.unit_price_cents,
    sort_order: r.sort_order,
  }));
}

async function recomputeInvoiceTotal(env, invoiceId) {
  const items = await getInvoiceItems(env, invoiceId);
  const total = computeTotalCents(items);
  await env.DB.prepare(
    "UPDATE invoices SET total_cents = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(total, invoiceId).run();
  return total;
}

function assertInvoiceEditable(invoice) {
  if (invoice.status === 'converted' || invoice.status === 'void') {
    return json({ error: `Invoice is ${invoice.status}; it cannot be changed` }, 400);
  }
  return null;
}

const QUOTE_FIELDS = [
  'id', 'status', 'customer_name', 'email', 'phone', 'language',
  'occasion', 'serving_size', 'cake_flavor', 'filling', 'frosting',
  'toppings', 'dietary', 'reference_image_url',
  'comments', 'desired_date', 'budget',
  'quoted_price', 'admin_notes', 'converted_order_id',
  'inspiration',
  'public_token', 'deposit_paid_cents', 'deposit_paid_at', 'deposit_method', 'deposit_ref',
  'deposit_percent',
  'created_at', 'updated_at',
];

function parseQuoteInspiration(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    return [];
  }
}

function rowToQuote(r) {
  return {
    id: r.id,
    status: r.status,
    customer_name: r.customer_name,
    email: r.email,
    phone: r.phone,
    language: r.language || 'es',
    occasion: r.occasion,
    serving_size: r.serving_size,
    cake_flavor: r.cake_flavor,
    filling: r.filling,
    frosting: r.frosting,
    toppings: r.toppings ? JSON.parse(r.toppings) : [],
    dietary: r.dietary ? JSON.parse(r.dietary) : [],
    inspiration: parseQuoteInspiration(r.inspiration),
    reference_image_url: r.reference_image_url,
    comments: r.comments,
    desired_date: r.desired_date,
    budget: r.budget,
    quoted_price: r.quoted_price,
    admin_notes: r.admin_notes,
    converted_order_id: r.converted_order_id,
    // These are selected by QUOTE_FIELDS but were never mapped, which made
    // them write-only across the whole codebase: a quote deposit could be
    // taken and never displayed, filtered, or surfaced.
    public_token: r.public_token,
    deposit_paid_cents: r.deposit_paid_cents,
    deposit_paid_at: r.deposit_paid_at,
    deposit_method: r.deposit_method,
    // Down payment required to confirm the quote: 100 = payment in full.
    deposit_percent: quoteDepositPercent(r),
    created_at: r.created_at,
    updated_at: r.updated_at,
    items: [], // placeholder, populated by getQuoteItems()
    accessories: [], // placeholder, populated by getQuoteAccessories()
  };
}

function validateOptionalPriceCents(val) {
  if (val === undefined || val === null || val === '') return { ok: true, value: null };
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) {
    return { ok: false, error: 'price_cents must be a non-negative integer or null' };
  }
  return { ok: true, value: n };
}

function validateAccessoryPayload(acc, { partial = false } = {}) {
  if (!acc || typeof acc !== 'object') return 'Invalid accessory payload';
  if (!partial || acc.name !== undefined) {
    if (typeof acc.name !== 'string' || !acc.name.trim()) return 'Accessory name is required';
  }
  if (!partial || acc.qty !== undefined) {
    const qty = acc.qty === undefined ? 1 : Number(acc.qty);
    if (!Number.isFinite(qty) || qty < 1 || !Number.isInteger(qty)) {
      return 'Accessory qty must be a positive integer';
    }
  }
  if (!partial || acc.unit_price_cents !== undefined) {
    const p = acc.unit_price_cents === undefined ? 0 : Number(acc.unit_price_cents);
    if (!Number.isFinite(p) || p < 0 || !Number.isInteger(p)) {
      return 'Accessory unit_price_cents must be a non-negative integer';
    }
  }
  return null;
}

async function createQuote(request, env, ctx, actor) {
  try {
    const body = await request.json();
    if (!body.customer_name || !body.email) {
      return json({ error: 'Missing required fields: customer_name, email' }, 400);
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return json({ error: 'At least one item is required' }, 400);
    }

    // Validate product types
    const validTypes = ['cake', 'cakepops', 'cupcakes', 'product', 'custom'];
    const isAdmin = !!actor && actor !== 'website' && actor !== 'unknown';
    for (const item of body.items) {
      if (!item.product_type || !validTypes.includes(item.product_type)) {
        return json({ error: `Invalid product_type: ${item.product_type}. Must be cake, cakepops, cupcakes, product, or custom` }, 400);
      }
      if (!item.details || typeof item.details !== 'object') {
        return json({ error: 'Item details must be an object' }, 400);
      }
      if ((item.product_type === 'custom' || item.product_type === 'product') && (typeof item.details.name !== 'string' || !item.details.name.trim())) {
        return json({ error: `${item.product_type === 'product' ? 'Product' : 'Custom'} items require a name in details` }, 400);
      }
      if (isAdmin && item.price_cents !== undefined && item.price_cents !== null) {
        const pv = validateOptionalPriceCents(item.price_cents);
        if (!pv.ok) return json({ error: pv.error }, 400);
      }
    }

    // Admin-created quotes may carry an instant price and accessories; website submissions never do.
    const rawAccessories = isAdmin && Array.isArray(body.accessories) ? body.accessories : [];
    for (const acc of rawAccessories) {
      const accErr = validateAccessoryPayload(acc);
      if (accErr) return json({ error: accErr }, 400);
    }

    let quotedPrice = null;
    if (body.quoted_price !== undefined && body.quoted_price !== null) {
      const qp = Number(body.quoted_price);
      if (!Number.isFinite(qp) || qp <= 0) {
        return json({ error: 'Invalid quoted_price' }, 400);
      }
      quotedPrice = Math.round(qp);
    }

    // Extract cake_flavor from first item for back-compat (custom/product items fall back to their name)
    const firstItem = body.items[0];
    const firstItemDetails = firstItem.details;
    const cakeFlavor = firstItemDetails.cake_flavor || firstItemDetails.flavor || ((firstItem.product_type === 'custom' || firstItem.product_type === 'product') ? (firstItemDetails.name || '') : '') || '';

    const toppings = Array.isArray(body.toppings) ? JSON.stringify(body.toppings) : '[]';
    const dietary = Array.isArray(body.dietary) ? JSON.stringify(body.dietary) : '[]';

    // Optional inspiration list: [{ product_id, title, image_url }] — any value may
    // be a string or null. Never rejects the quote; bad input degrades to [].
    let inspiration = [];
    if (body.inspiration !== undefined) {
      if (!Array.isArray(body.inspiration)) {
        console.warn('createQuote: inspiration is not an array, ignoring:', body.inspiration);
      } else {
        try {
          inspiration = body.inspiration
            .slice(0, 24)
            .map((e) => {
              if (typeof e === 'string') return { title: e };
              if (e && typeof e === 'object') {
                const title = e.title != null ? String(e.title) : '';
                if (!title.trim()) return null;
                return {
                  product_id: e.product_id != null ? String(e.product_id) : undefined,
                  title,
                  image_url: e.image_url != null ? String(e.image_url) : undefined,
                };
              }
              return null;
            })
            .filter((e) => e !== null);
        } catch (err) {
          console.warn('createQuote: invalid inspiration field, ignoring:', err);
          inspiration = [];
        }
      }
    }
    const inspirationJson = inspiration.length ? JSON.stringify(inspiration) : null;

    // Payment terms: every quote defaults to payment in full. Only the admin
    // dashboard may lower it to a down payment; website submissions never can.
    let depositPercent = DEFAULT_QUOTE_DEPOSIT_PERCENT;
    if (isAdmin && body.deposit_percent !== undefined && body.deposit_percent !== null) {
      depositPercent = parseDepositPercent(body.deposit_percent);
      if (depositPercent == null) {
        return json({ error: 'deposit_percent must be a whole number from 1 to 100' }, 400);
      }
    }

    const status = isAdmin && quotedPrice != null ? 'replied' : 'new';

    const publicToken = generateQuoteToken();

    const result = await env.DB.prepare(`
      INSERT INTO cake_quotes
        (customer_name, email, phone, language, occasion, serving_size,
         cake_flavor, filling, frosting, toppings, dietary,
         reference_image_url, comments, desired_date, budget, inspiration,
         quoted_price, status, public_token, deposit_percent)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      body.customer_name.trim(),
      body.email.trim().toLowerCase(),
      body.phone || null,
      body.language || 'es',
      body.occasion || null,
      body.serving_size || null,
      cakeFlavor,
      body.filling || null,
      body.frosting || null,
      toppings,
      dietary,
      body.reference_image_url || null,
      body.comments || null,
      body.desired_date || null,
      body.budget || null,
      inspirationJson,
      quotedPrice,
      status,
      publicToken,
      depositPercent,
    ).run();

    const quoteId = result.meta.last_row_id;

    // Insert items into cake_quote_items
    const itemsForEmail = [];
    for (let i = 0; i < body.items.length; i++) {
      const item = body.items[i];
      const itemProductId = isAdmin && item.product_id ? String(item.product_id) : null;
      const itemPriceCents = isAdmin && item.price_cents !== undefined && item.price_cents !== null
        ? Math.round(Number(item.price_cents))
        : null;
      await env.DB.prepare(`
        INSERT INTO cake_quote_items (quote_id, product_type, sort_order, details, reference_image_url, price_cents, product_id)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).bind(
        quoteId,
        item.product_type,
        i,
        JSON.stringify(item.details),
        item.reference_image_url || null,
        itemPriceCents,
        itemProductId,
      ).run();
      itemsForEmail.push({
        product_type: item.product_type,
        details: item.details,
        price_cents: itemPriceCents,
        product_id: itemProductId,
      });
    }

    // Insert accessories into cake_quote_accessories (admin only)
    const accessoriesForEmail = [];
    for (let i = 0; i < rawAccessories.length; i++) {
      const acc = rawAccessories[i];
      const accRow = {
        accessory_id: acc.accessory_id ? String(acc.accessory_id) : null,
        name: String(acc.name).trim(),
        name_es: acc.name_es != null && String(acc.name_es).trim() ? String(acc.name_es).trim() : null,
        qty: Math.max(1, Math.round(Number(acc.qty ?? 1))),
        unit_price_cents: Math.max(0, Math.round(Number(acc.unit_price_cents ?? 0))),
        reason: acc.reason != null && String(acc.reason).trim() ? String(acc.reason).trim() : null,
        reason_es: acc.reason_es != null && String(acc.reason_es).trim() ? String(acc.reason_es).trim() : null,
      };
      await env.DB.prepare(`
        INSERT INTO cake_quote_accessories
          (quote_id, accessory_id, name, name_es, qty, unit_price_cents, reason, reason_es, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        quoteId,
        accRow.accessory_id,
        accRow.name,
        accRow.name_es,
        accRow.qty,
        accRow.unit_price_cents,
        accRow.reason,
        accRow.reason_es,
        i,
      ).run();
      accessoriesForEmail.push(accRow);
    }

    if (isAdmin) {
      // Admin-created quote: no owner notification, no ack. If priced, send the
      // priced quote document and the "quote replied" Telegram ping immediately.
      if (quotedPrice != null) {
        const quoteRow = {
          id: quoteId,
          email: body.email.trim().toLowerCase(),
          language: body.language || 'es',
          quoted_price: quotedPrice,
          customer_name: body.customer_name,
          occasion: body.occasion || null,
          desired_date: body.desired_date || null,
          public_token: publicToken,
          deposit_percent: depositPercent,
        };
        ctx.waitUntil(sendQuoteAutoReply(env, quoteRow, itemsForEmail, true, accessoriesForEmail));
        ctx.waitUntil(notifyQuoteReplied(env, quoteId, body.customer_name, quotedPrice));
      }
    } else {
      // Notify admin
      ctx.waitUntil(notifyQuoteCreated(env, body, quoteId));

      // Send auto-reply to customer (ack, no price yet)
      const quoteRow = {
        id: quoteId,
        email: body.email.trim().toLowerCase(),
        language: body.language || 'es',
        quoted_price: null,
        customer_name: body.customer_name,
        occasion: body.occasion || null,
        desired_date: body.desired_date || null,
        public_token: publicToken,
      };
      ctx.waitUntil(sendQuoteAutoReply(env, quoteRow, itemsForEmail, false));
    }

    return json({ ok: true, id: quoteId }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function uploadQuoteImage(request, env) {
  try {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return json({ error: 'No file provided' }, 400);
    }
    if (!ALLOWED_IMG.includes(file.type)) {
      return json({ error: 'Only JPG, PNG, or WEBP images allowed' }, 400);
    }
    if (file.size > MAX_IMG_BYTES) {
      return json({ error: 'Image must be 5MB or smaller' }, 400);
    }
    const ext = (file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    const key = `quotes/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await env.IMAGES_BUCKET.put(key, file.stream(), {
      httpMetadata: { contentType: file.type },
    });
    const url = `https://pub-${env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af'}.r2.dev/${key}`;
    return json({ url }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function getQuoteItems(env, quoteIds) {
  if (!quoteIds.length) return {};
  const placeholders = quoteIds.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT * FROM cake_quote_items WHERE quote_id IN (${placeholders}) ORDER BY sort_order ASC`
  ).bind(...quoteIds).all();
  const itemsByQuote = {};
  for (const row of results || []) {
    if (!itemsByQuote[row.quote_id]) itemsByQuote[row.quote_id] = [];
    itemsByQuote[row.quote_id].push({
      id: row.id,
      product_type: row.product_type,
      details: JSON.parse(row.details),
      reference_image_url: row.reference_image_url,
      price_cents: row.price_cents ?? null,
      product_id: row.product_id ?? null,
    });
  }
  return itemsByQuote;
}

async function getQuoteAccessories(env, quoteIds) {
  if (!quoteIds.length) return {};
  const placeholders = quoteIds.map(() => '?').join(',');
  const { results } = await env.DB.prepare(
    `SELECT * FROM cake_quote_accessories WHERE quote_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`
  ).bind(...quoteIds).all();
  const accByQuote = {};
  for (const row of results || []) {
    if (!accByQuote[row.quote_id]) accByQuote[row.quote_id] = [];
    accByQuote[row.quote_id].push({
      id: row.id,
      quote_id: row.quote_id,
      accessory_id: row.accessory_id ?? null,
      name: row.name,
      name_es: row.name_es ?? null,
      qty: Number(row.qty) || 1,
      unit_price_cents: Number(row.unit_price_cents) || 0,
      reason: row.reason ?? null,
      reason_es: row.reason_es ?? null,
      sort_order: Number(row.sort_order) || 0,
    });
  }
  return accByQuote;
}

async function listQuotes(env) {
  const { results } = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes ORDER BY created_at DESC`
  ).all();
  const quotes = results.map(rowToQuote);
  const ids = quotes.map(q => q.id);
  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, ids),
    getQuoteAccessories(env, ids),
  ]);
  for (const q of quotes) {
    q.items = itemsByQuote[q.id] || [];
    q.accessories = accessoriesByQuote[q.id] || [];
  }
  return json({ quotes }, 200);
}

async function getQuote(id, env) {
  const row = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  const quote = rowToQuote(row);
  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, [quote.id]),
    getQuoteAccessories(env, [quote.id]),
  ]);
  quote.items = itemsByQuote[quote.id] || [];
  quote.accessories = accessoriesByQuote[quote.id] || [];
  return json(quote, 200);
}

async function updateQuote(id, request, env, ctx, actor) {
  try {
    const body = await request.json();
    const existing = await env.DB.prepare(
      `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
    ).bind(id).first();
    if (!existing) return json({ error: 'Not found' }, 404);

    // A terminal quote's price is frozen: a converted quote's price is the
    // price of the order it produced, so rewriting it makes the two disagree.
    // Notes stay editable and the unarchive transition stays permitted.
    // Deliberately NARROWER than updateInvoice, which applies
    // assertInvoiceEditable to the whole endpoint: that shape rejects the
    // unarchive transition, since the Quotes tab unarchives by PATCHing
    // status on an archived quote. Do not widen this to match.
    if (body.quoted_price !== undefined) {
      const guard = assertQuoteEditable(existing, 'its price can no longer be changed');
      if (guard) return guard;
    }

    // Payment terms follow the same fence as the price, plus: once the customer
    // has paid online, the terms they paid under are frozen.
    let depositPercent;
    if (body.deposit_percent !== undefined) {
      const guard = assertQuoteEditable(existing, 'its payment terms can no longer be changed');
      if (guard) return guard;
      if (existing.deposit_paid_at != null) {
        return json({ error: 'A payment was already received; payment terms can no longer be changed' }, 400);
      }
      depositPercent = parseDepositPercent(body.deposit_percent);
      if (depositPercent == null) {
        return json({ error: 'deposit_percent must be a whole number from 1 to 100' }, 400);
      }
    }

    // Validated up front rather than where the value is consumed. Today a
    // request carrying `status` always pushes into `sets`, so the early return
    // below is unreachable for it — but checking here keeps a bad status from
    // being written if the `sets` construction ever changes shape.
    if (body.status !== undefined && !ALLOWED_QUOTE_STATUS.includes(body.status)) {
      return json({
        error: `Invalid status. Must be one of: ${ALLOWED_QUOTE_STATUS.join(', ')}`,
      }, 400);
    }

    if (body.customer_name !== undefined && !String(body.customer_name || '').trim()) {
      return json({ error: 'Customer name cannot be empty' }, 400);
    }
    if (body.email !== undefined) {
      const cleanedEmail = String(body.email || '').trim().toLowerCase();
      if (!cleanedEmail || !/^\S+@\S+\.\S+$/.test(cleanedEmail)) {
        return json({ error: 'A valid email address is required' }, 400);
      }
    }
    if (body.language !== undefined && body.language !== 'es' && body.language !== 'en') {
      return json({ error: "Invalid language. Must be 'es' or 'en'" }, 400);
    }

    const sets = [];
    const binds = [];

    if (body.quoted_price !== undefined) {
      sets.push('quoted_price = ?');
      binds.push(body.quoted_price);
    }
    if (depositPercent !== undefined) {
      sets.push('deposit_percent = ?');
      binds.push(depositPercent);
    }
    if (body.admin_notes !== undefined) {
      sets.push('admin_notes = ?');
      binds.push(body.admin_notes);
    }
    if (body.status !== undefined) {
      sets.push('status = ?');
      binds.push(body.status);
    }
    if (body.customer_name !== undefined) {
      sets.push('customer_name = ?');
      binds.push(String(body.customer_name).trim());
    }
    if (body.email !== undefined) {
      sets.push('email = ?');
      binds.push(String(body.email).trim().toLowerCase());
    }
    if (body.phone !== undefined) {
      sets.push('phone = ?');
      binds.push(body.phone && String(body.phone).trim() ? String(body.phone).trim() : null);
    }
    if (body.language !== undefined) {
      sets.push('language = ?');
      binds.push(body.language);
    }
    if (body.desired_date !== undefined) {
      sets.push('desired_date = ?');
      binds.push(body.desired_date && String(body.desired_date).trim() ? String(body.desired_date).trim() : null);
    }
    if (body.occasion !== undefined) {
      sets.push('occasion = ?');
      binds.push(body.occasion && String(body.occasion).trim() ? String(body.occasion).trim() : null);
    }

    if (sets.length === 0) return json({ ok: true }, 200);

    sets.push("updated_at = datetime('now')");
    binds.push(id);

    await env.DB.prepare(
      `UPDATE cake_quotes SET ${sets.join(', ')} WHERE id = ?`
    ).bind(...binds).run();

    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

// ─── Quote items (add / edit / remove on existing quotes) ───────────────────

const QUOTE_ITEM_TYPES = ['cake', 'cakepops', 'cupcakes', 'product', 'custom'];

function validateQuoteItem(item) {
  if (!item || typeof item !== 'object') return 'Invalid item';
  if (!QUOTE_ITEM_TYPES.includes(item.product_type)) return 'Invalid product type';
  const d = (item.details && typeof item.details === 'object') ? item.details : {};
  if ((item.product_type === 'custom' || item.product_type === 'product') && !String(d.name || '').trim()) {
    return `${item.product_type === 'product' ? 'Product' : 'Custom'} items require a name in details`;
  }
  if (item.price_cents !== undefined && item.price_cents !== null) {
    const pv = validateOptionalPriceCents(item.price_cents);
    if (!pv.ok) return pv.error;
  }
  return null;
}

// `what` names the thing being guarded so the message is accurate for both
// callers: item edits and the updateQuote field patch. Defaults to the
// original wording so existing item-edit callers are unaffected.
function assertQuoteEditable(quote, what = 'items cannot be changed') {
  if (quote.status === 'converted' || quote.status === 'archived') {
    return json({ error: `Quote is ${quote.status}; ${what}` }, 400);
  }
  return null;
}

async function loadQuoteOr404(id, env) {
  return env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(id).first();
}

async function loadQuoteItemOr404(quoteId, itemId, env) {
  return env.DB.prepare(
    'SELECT * FROM cake_quote_items WHERE id = ? AND quote_id = ?'
  ).bind(itemId, quoteId).first();
}

async function addQuoteItem(id, request, env) {
  try {
    const quote = await loadQuoteOr404(id, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote);
    if (guard) return guard;
    const body = await request.json();
    const err = validateQuoteItem(body);
    if (err) return json({ error: err }, 400);
    const refUrl = body.reference_image_url === undefined ? null : body.reference_image_url;
    const priceCents = body.price_cents === undefined || body.price_cents === null ? null : Math.round(Number(body.price_cents));
    const productId = body.product_id ? String(body.product_id) : null;
    const result = await env.DB.prepare(`
      INSERT INTO cake_quote_items (quote_id, product_type, sort_order, details, reference_image_url, price_cents, product_id)
      VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM cake_quote_items WHERE quote_id = ?), ?, ?, ?, ?)
    `).bind(id, body.product_type, id, JSON.stringify(body.details || {}), refUrl, priceCents, productId).run();
    return json({
      ok: true,
      item: {
        id: result.meta.last_row_id,
        product_type: body.product_type,
        details: body.details || {},
        reference_image_url: refUrl,
        price_cents: priceCents,
        product_id: productId,
      },
    }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function updateQuoteItem(id, itemId, request, env) {
  try {
    const quote = await loadQuoteOr404(id, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote);
    if (guard) return guard;
    const item = await loadQuoteItemOr404(id, itemId, env);
    if (!item) return json({ error: 'Not found' }, 404);
    const body = await request.json();
    const sets = [];
    const binds = [];
    if (body.details !== undefined) {
      const err = validateQuoteItem({ product_type: item.product_type, details: body.details });
      if (err) return json({ error: err }, 400);
      sets.push('details = ?');
      binds.push(JSON.stringify(body.details));
    }
    if (body.reference_image_url !== undefined) {
      sets.push('reference_image_url = ?');
      binds.push(body.reference_image_url);
    }
    if (body.price_cents !== undefined) {
      const pv = validateOptionalPriceCents(body.price_cents);
      if (!pv.ok) return json({ error: pv.error }, 400);
      sets.push('price_cents = ?');
      binds.push(pv.value);
    }
    if (body.product_id !== undefined) {
      sets.push('product_id = ?');
      binds.push(body.product_id ? String(body.product_id) : null);
    }
    if (sets.length === 0) return json({ error: 'Nothing to update' }, 400);
    await env.DB.prepare(`UPDATE cake_quote_items SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, itemId).run();
    return json({
      ok: true,
      item: {
        id: itemId,
        product_type: item.product_type,
        details: body.details !== undefined ? body.details : JSON.parse(item.details || '{}'),
        reference_image_url: body.reference_image_url !== undefined ? body.reference_image_url : item.reference_image_url,
        price_cents: body.price_cents !== undefined ? (body.price_cents == null ? null : Math.round(Number(body.price_cents))) : (item.price_cents ?? null),
        product_id: body.product_id !== undefined ? (body.product_id ? String(body.product_id) : null) : (item.product_id ?? null),
      },
    }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function deleteQuoteItemHandler(id, itemId, env) {
  try {
    const quote = await loadQuoteOr404(id, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote);
    if (guard) return guard;
    const item = await loadQuoteItemOr404(id, itemId, env);
    if (!item) return json({ error: 'Not found' }, 404);
    await env.DB.prepare('DELETE FROM cake_quote_items WHERE id = ?').bind(itemId).run();
    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

// ─── Quote accessories catalog + per-quote accessory lines ──────────────────

async function listQuoteAccessories(url, env) {
  const activeOnly = url.searchParams.get('active_only') === '1';
  const sql = activeOnly
    ? 'SELECT * FROM quote_accessories WHERE active = 1 ORDER BY display_order ASC, name ASC'
    : 'SELECT * FROM quote_accessories ORDER BY display_order ASC, name ASC';
  const { results } = await env.DB.prepare(sql).all();
  return json({ accessories: results || [] }, 200);
}

async function createQuoteAccessory(request, env) {
  try {
    const body = await request.json();
    const name = String((body && body.name) || '').trim();
    if (!name) return json({ error: 'Accessory name is required' }, 400);
    const priceCents = Number(body.price_cents ?? 0);
    if (!Number.isFinite(priceCents) || priceCents < 0 || !Number.isInteger(priceCents)) {
      return json({ error: 'price_cents must be a non-negative integer' }, 400);
    }
    const id = `acc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const nameEs = body.name_es != null && String(body.name_es).trim() ? String(body.name_es).trim() : null;
    const reason = body.reason != null && String(body.reason).trim() ? String(body.reason).trim() : null;
    const reasonEs = body.reason_es != null && String(body.reason_es).trim() ? String(body.reason_es).trim() : null;
    const category = String(body.category || 'Decoration').trim() || 'Decoration';
    const active = body.active === false || body.active === 0 ? 0 : 1;
    const displayOrder = Number.isFinite(Number(body.display_order)) ? Math.round(Number(body.display_order)) : 0;

    await env.DB.prepare(`
      INSERT INTO quote_accessories
        (id, name, name_es, price_cents, reason, reason_es, category, active, display_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(id, name, nameEs, priceCents, reason, reasonEs, category, active, displayOrder).run();

    const accessory = await env.DB.prepare('SELECT * FROM quote_accessories WHERE id = ?').bind(id).first();
    return json({ ok: true, accessory: accessory || { id, name, name_es: nameEs, price_cents: priceCents, reason, reason_es: reasonEs, category, active, display_order: displayOrder } }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function updateQuoteAccessory(id, request, env) {
  try {
    const existing = await env.DB.prepare('SELECT * FROM quote_accessories WHERE id = ?').bind(id).first();
    if (!existing) return json({ error: 'Not found' }, 404);
    const body = await request.json();
    const sets = [];
    const binds = [];

    if (body.name !== undefined) {
      const name = String(body.name || '').trim();
      if (!name) return json({ error: 'Accessory name is required' }, 400);
      sets.push('name = ?');
      binds.push(name);
    }
    if (body.name_es !== undefined) {
      sets.push('name_es = ?');
      binds.push(body.name_es != null && String(body.name_es).trim() ? String(body.name_es).trim() : null);
    }
    if (body.price_cents !== undefined) {
      const p = Number(body.price_cents);
      if (!Number.isFinite(p) || p < 0 || !Number.isInteger(p)) {
        return json({ error: 'price_cents must be a non-negative integer' }, 400);
      }
      sets.push('price_cents = ?');
      binds.push(p);
    }
    if (body.reason !== undefined) {
      sets.push('reason = ?');
      binds.push(body.reason != null && String(body.reason).trim() ? String(body.reason).trim() : null);
    }
    if (body.reason_es !== undefined) {
      sets.push('reason_es = ?');
      binds.push(body.reason_es != null && String(body.reason_es).trim() ? String(body.reason_es).trim() : null);
    }
    if (body.category !== undefined) {
      sets.push('category = ?');
      binds.push(String(body.category || 'Decoration').trim() || 'Decoration');
    }
    if (body.active !== undefined) {
      sets.push('active = ?');
      binds.push(body.active ? 1 : 0);
    }
    if (body.display_order !== undefined) {
      sets.push('display_order = ?');
      binds.push(Math.round(Number(body.display_order) || 0));
    }

    if (sets.length === 0) return json({ error: 'Nothing to update' }, 400);
    sets.push("updated_at = datetime('now')");
    binds.push(id);

    await env.DB.prepare(`UPDATE quote_accessories SET ${sets.join(', ')} WHERE id = ?`).bind(...binds).run();
    const updated = await env.DB.prepare('SELECT * FROM quote_accessories WHERE id = ?').bind(id).first();
    return json({ ok: true, accessory: updated || existing }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function deleteQuoteAccessory(id, env) {
  const r = await env.DB.prepare('DELETE FROM quote_accessories WHERE id = ?').bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

async function addQuoteLineAccessory(quoteId, request, env) {
  try {
    const quote = await loadQuoteOr404(quoteId, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote, 'accessories cannot be changed');
    if (guard) return guard;
    const body = await request.json();
    const err = validateAccessoryPayload(body);
    if (err) return json({ error: err }, 400);

    const acc = {
      accessory_id: body.accessory_id ? String(body.accessory_id) : null,
      name: String(body.name).trim(),
      name_es: body.name_es != null && String(body.name_es).trim() ? String(body.name_es).trim() : null,
      qty: Math.max(1, Math.round(Number(body.qty ?? 1))),
      unit_price_cents: Math.max(0, Math.round(Number(body.unit_price_cents ?? 0))),
      reason: body.reason != null && String(body.reason).trim() ? String(body.reason).trim() : null,
      reason_es: body.reason_es != null && String(body.reason_es).trim() ? String(body.reason_es).trim() : null,
    };

    const result = await env.DB.prepare(`
      INSERT INTO cake_quote_accessories
        (quote_id, accessory_id, name, name_es, qty, unit_price_cents, reason, reason_es, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM cake_quote_accessories WHERE quote_id = ?))
    `).bind(
      quoteId, acc.accessory_id, acc.name, acc.name_es,
      acc.qty, acc.unit_price_cents, acc.reason, acc.reason_es, quoteId,
    ).run();

    return json({
      ok: true,
      accessory: { id: result.meta.last_row_id, quote_id: quoteId, ...acc },
    }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function updateQuoteLineAccessory(quoteId, accId, request, env) {
  try {
    const quote = await loadQuoteOr404(quoteId, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote, 'accessories cannot be changed');
    if (guard) return guard;
    const existing = await env.DB.prepare(
      'SELECT * FROM cake_quote_accessories WHERE id = ? AND quote_id = ?'
    ).bind(accId, quoteId).first();
    if (!existing) return json({ error: 'Not found' }, 404);

    const body = await request.json();
    const err = validateAccessoryPayload(body, { partial: true });
    if (err) return json({ error: err }, 400);

    const sets = [];
    const binds = [];
    if (body.name !== undefined) { sets.push('name = ?'); binds.push(String(body.name).trim()); }
    if (body.name_es !== undefined) { sets.push('name_es = ?'); binds.push(body.name_es != null && String(body.name_es).trim() ? String(body.name_es).trim() : null); }
    if (body.qty !== undefined) { sets.push('qty = ?'); binds.push(Math.max(1, Math.round(Number(body.qty)))); }
    if (body.unit_price_cents !== undefined) { sets.push('unit_price_cents = ?'); binds.push(Math.max(0, Math.round(Number(body.unit_price_cents)))); }
    if (body.reason !== undefined) { sets.push('reason = ?'); binds.push(body.reason != null && String(body.reason).trim() ? String(body.reason).trim() : null); }
    if (body.reason_es !== undefined) { sets.push('reason_es = ?'); binds.push(body.reason_es != null && String(body.reason_es).trim() ? String(body.reason_es).trim() : null); }

    if (sets.length === 0) return json({ error: 'Nothing to update' }, 400);
    await env.DB.prepare(`UPDATE cake_quote_accessories SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, accId).run();
    return json({
      ok: true,
      accessory: {
        id: accId,
        quote_id: quoteId,
        accessory_id: existing.accessory_id ?? null,
        name: body.name !== undefined ? String(body.name).trim() : existing.name,
        name_es: body.name_es !== undefined ? (body.name_es != null && String(body.name_es).trim() ? String(body.name_es).trim() : null) : existing.name_es,
        qty: body.qty !== undefined ? Math.max(1, Math.round(Number(body.qty))) : existing.qty,
        unit_price_cents: body.unit_price_cents !== undefined ? Math.max(0, Math.round(Number(body.unit_price_cents))) : existing.unit_price_cents,
        reason: body.reason !== undefined ? (body.reason != null && String(body.reason).trim() ? String(body.reason).trim() : null) : existing.reason,
        reason_es: body.reason_es !== undefined ? (body.reason_es != null && String(body.reason_es).trim() ? String(body.reason_es).trim() : null) : existing.reason_es,
      },
    }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function deleteQuoteLineAccessory(quoteId, accId, env) {
  try {
    const quote = await loadQuoteOr404(quoteId, env);
    if (!quote) return json({ error: 'Not found' }, 404);
    const guard = assertQuoteEditable(quote, 'accessories cannot be changed');
    if (guard) return guard;
    const existing = await env.DB.prepare(
      'SELECT id FROM cake_quote_accessories WHERE id = ? AND quote_id = ?'
    ).bind(accId, quoteId).first();
    if (!existing) return json({ error: 'Not found' }, 404);
    await env.DB.prepare('DELETE FROM cake_quote_accessories WHERE id = ?').bind(accId).run();
    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

// ─── Quote email (deliberate send / re-send) ─────────────────────────────────

async function emailQuote(id, env, ctx) {
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(id).first();
  if (!quote) return json({ error: 'Not found' }, 404);
  if (quote.status === 'converted' || quote.status === 'archived') {
    return json({ error: `Quote is ${quote.status}; cannot email` }, 400);
  }
  if (quote.quoted_price == null) {
    return json({ error: 'Save a quoted price before emailing' }, 400);
  }
  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, [id]),
    getQuoteAccessories(env, [id]),
  ]);
  ctx.waitUntil(sendQuoteAutoReply(env, quote, itemsByQuote[id] || [], true, accessoriesByQuote[id] || []));
  let status = quote.status;
  if (quote.status === 'new') {
    await env.DB.prepare(
      "UPDATE cake_quotes SET status = 'replied', updated_at = datetime('now') WHERE id = ?"
    ).bind(id).run();
    status = 'replied';
    ctx.waitUntil(notifyQuoteReplied(env, id, quote.customer_name, quote.quoted_price));
  }
  return json({ ok: true, status }, 200);
}

async function deleteQuote(id, env) {
  const r = await env.DB.prepare('DELETE FROM cake_quotes WHERE id = ?').bind(id).run();
  if (!r.meta.changes) return json({ error: 'Not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Invoices ────────────────────────────────────────────────────────────────

async function createInvoice(request, env, ctx, actor) {
  try {
    const body = await request.json();
    const customerName = String(body.customer_name || '').trim();
    const email = String(body.email || '').trim();
    if (!customerName || !email) {
      return json({ error: 'Missing required fields: customer_name, email' }, 400);
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      return json({ error: 'At least one item is required' }, 400);
    }

    const items = [];
    for (const it of body.items) {
      const description = String((it && it.description) || '').trim();
      const qty = Number(it && it.qty);
      const unit = Number(it && it.unit_price_cents);
      if (!description) return json({ error: 'Each item requires a description' }, 400);
      if (!Number.isInteger(qty) || qty <= 0) return json({ error: 'Item qty must be a positive integer' }, 400);
      if (!Number.isFinite(unit) || unit < 0) return json({ error: 'Item unit_price_cents must be >= 0' }, 400);
      items.push({ description, qty, unit_price_cents: Math.round(unit) });
    }

    const lang = body.language === 'en' ? 'en' : 'es';
    const paymentOptions = ['full', 'deposit', 'both'].includes(body.payment_options)
      ? body.payment_options : 'both';
    const total = computeTotalCents(items);
    const token = generateInvoiceToken();
    const phone = body.phone != null ? String(body.phone) : null;
    const customerId = body.customer_id != null ? String(body.customer_id) : null;
    const dueDate = body.due_date != null ? String(body.due_date) : null;
    const notes = body.notes != null ? String(body.notes) : null;
    const adminNotes = body.admin_notes != null ? String(body.admin_notes) : null;

    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO invoices
          (number, status, customer_name, email, phone, language, customer_id,
           due_date, payment_options, total_cents, notes, admin_notes, public_token, created_by)
        VALUES ('tmp-' || lower(hex(randomblob(8))), 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        customerName, email, phone, lang, customerId,
        dueDate, paymentOptions, total, notes, adminNotes, token, actor || 'unknown',
      ),
      env.DB.prepare(
        "UPDATE invoices SET number = 'INV-' || printf('%04d', id + 1000) WHERE public_token = ?"
      ).bind(token),
      ...items.map((it, i) => env.DB.prepare(
        'INSERT INTO invoice_items (invoice_id, description, qty, unit_price_cents, sort_order) SELECT id, ?, ?, ?, ? FROM invoices WHERE public_token = ?'
      ).bind(it.description, it.qty, it.unit_price_cents, i, token)),
    ]);
    const id = results[0].meta.last_row_id;
    const number = invoiceNumberFor(id);

    let sent = false;
    if (body.send === true) {
      const r = await sendInvoiceCore(id, env);
      sent = !r.error;
      if (r.error) console.error('createInvoice: auto-send failed for', id);
    }

    return json({ ok: true, id, number, sent }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function listInvoices(request, env) {
  const url = new URL(request.url);
  const status = url.searchParams.get('status');
  const q = url.searchParams.get('q');
  const where = [];
  const binds = [];
  if (status) { where.push('status = ?'); binds.push(status); }
  if (q) {
    where.push('(number LIKE ? OR customer_name LIKE ? OR email LIKE ?)');
    const like = `%${q}%`;
    binds.push(like, like, like);
  }
  const sql = `SELECT ${INVOICE_FIELDS.join(', ')} FROM invoices`
    + (where.length ? ` WHERE ${where.join(' AND ')}` : '')
    + ' ORDER BY created_at DESC';
  const { results } = await env.DB.prepare(sql).bind(...binds).all();
  const invoices = (results || []).map(rowToInvoice);

  if (invoices.length) {
    const placeholders = invoices.map(() => '?').join(',');
    const { results: itemRows } = await env.DB.prepare(
      `SELECT id, invoice_id, description, qty, unit_price_cents, sort_order FROM invoice_items WHERE invoice_id IN (${placeholders}) ORDER BY sort_order ASC, id ASC`
    ).bind(...invoices.map((i) => i.id)).all();
    const byInvoice = {};
    for (const r of itemRows || []) {
      (byInvoice[r.invoice_id] ||= []).push({
        id: r.id, description: r.description, qty: r.qty,
        unit_price_cents: r.unit_price_cents, sort_order: r.sort_order,
      });
    }
    for (const inv of invoices) inv.items = byInvoice[inv.id] || [];
  }

  return json({ invoices }, 200);
}

async function getInvoice(id, env) {
  const raw = await loadInvoiceOr404(id, env);
  if (!raw) return json({ error: 'Not found' }, 404);
  const invoice = rowToInvoice(raw);
  invoice.items = await getInvoiceItems(env, id);
  return json({ invoice }, 200);
}

async function updateInvoice(id, request, env) {
  try {
    const invoice = await loadInvoiceOr404(id, env);
    if (!invoice) return json({ error: 'Not found' }, 404);
    const guard = assertInvoiceEditable(invoice);
    if (guard) return guard;

    const body = await request.json();
    if (body.customer_name !== undefined && !String(body.customer_name).trim()) {
      return json({ error: 'customer_name cannot be empty' }, 400);
    }
    if (body.email !== undefined && !String(body.email).trim()) {
      return json({ error: 'email cannot be empty' }, 400);
    }
    const sets = [];
    const binds = [];
    const textCols = {
      customer_name: 'customer_name', email: 'email', phone: 'phone',
      notes: 'notes', admin_notes: 'admin_notes', due_date: 'due_date',
      customer_id: 'customer_id',
    };
    for (const [key, col] of Object.entries(textCols)) {
      if (body[key] !== undefined) {
        sets.push(`${col} = ?`);
        binds.push(body[key] === null ? null : String(body[key]));
      }
    }
    if (body.language !== undefined) {
      sets.push('language = ?');
      binds.push(body.language === 'en' ? 'en' : 'es');
    }
    if (body.payment_options !== undefined) {
      if (!['full', 'deposit', 'both'].includes(body.payment_options)) {
        return json({ error: 'Invalid payment_options' }, 400);
      }
      sets.push('payment_options = ?');
      binds.push(body.payment_options);
    }
    if (sets.length === 0) return json({ error: 'Nothing to update' }, 400);

    sets.push("updated_at = datetime('now')");
    await env.DB.prepare(`UPDATE invoices SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, id).run();
    return json({ ok: true }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function deleteInvoice(id, env) {
  const invoice = await loadInvoiceOr404(id, env);
  if (!invoice) return json({ error: 'Not found' }, 404);
  if (invoice.status !== 'draft') {
    return json({ error: 'Only draft invoices can be deleted' }, 400);
  }
  await env.DB.prepare('DELETE FROM invoices WHERE id = ?').bind(id).run();
  return json({ ok: true }, 200);
}

async function addInvoiceItem(id, request, env) {
  try {
    const invoice = await loadInvoiceOr404(id, env);
    if (!invoice) return json({ error: 'Not found' }, 404);
    const guard = assertInvoiceEditable(invoice);
    if (guard) return guard;
    const body = await request.json();
    const description = String(body.description || '').trim();
    const qty = Number(body.qty);
    const unit = Number(body.unit_price_cents);
    if (!description) return json({ error: 'Item requires a description' }, 400);
    if (!Number.isInteger(qty) || qty <= 0) return json({ error: 'Item qty must be a positive integer' }, 400);
    if (!Number.isFinite(unit) || unit < 0) return json({ error: 'Item unit_price_cents must be >= 0' }, 400);

    const result = await env.DB.prepare(`
      INSERT INTO invoice_items (invoice_id, description, qty, unit_price_cents, sort_order)
      VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), -1) + 1 FROM invoice_items WHERE invoice_id = ?))
    `).bind(id, description, qty, Math.round(unit), id).run();
    const total_cents = await recomputeInvoiceTotal(env, id);
    return json({
      ok: true, total_cents,
      item: { id: result.meta.last_row_id, description, qty, unit_price_cents: Math.round(unit) },
    }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function updateInvoiceItem(id, itemId, request, env) {
  try {
    const invoice = await loadInvoiceOr404(id, env);
    if (!invoice) return json({ error: 'Not found' }, 404);
    const guard = assertInvoiceEditable(invoice);
    if (guard) return guard;
    const existing = await env.DB.prepare(
      'SELECT * FROM invoice_items WHERE id = ? AND invoice_id = ?'
    ).bind(itemId, id).first();
    if (!existing) return json({ error: 'Not found' }, 404);

    const body = await request.json();
    const sets = [];
    const binds = [];
    if (body.description !== undefined) {
      const description = String(body.description).trim();
      if (!description) return json({ error: 'Item requires a description' }, 400);
      sets.push('description = ?'); binds.push(description);
    }
    if (body.qty !== undefined) {
      const qty = Number(body.qty);
      if (!Number.isInteger(qty) || qty <= 0) return json({ error: 'Item qty must be a positive integer' }, 400);
      sets.push('qty = ?'); binds.push(qty);
    }
    if (body.unit_price_cents !== undefined) {
      const unit = Number(body.unit_price_cents);
      if (!Number.isFinite(unit) || unit < 0) return json({ error: 'Item unit_price_cents must be >= 0' }, 400);
      sets.push('unit_price_cents = ?'); binds.push(Math.round(unit));
    }
    if (sets.length === 0) return json({ error: 'Nothing to update' }, 400);

    await env.DB.prepare(`UPDATE invoice_items SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, itemId).run();
    const total_cents = await recomputeInvoiceTotal(env, id);
    return json({ ok: true, total_cents }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function deleteInvoiceItem(id, itemId, env) {
  try {
    const invoice = await loadInvoiceOr404(id, env);
    if (!invoice) return json({ error: 'Not found' }, 404);
    const guard = assertInvoiceEditable(invoice);
    if (guard) return guard;
    const existing = await env.DB.prepare(
      'SELECT id FROM invoice_items WHERE id = ? AND invoice_id = ?'
    ).bind(itemId, id).first();
    if (!existing) return json({ error: 'Not found' }, 404);
    await env.DB.prepare('DELETE FROM invoice_items WHERE id = ?').bind(itemId).run();
    const total_cents = await recomputeInvoiceTotal(env, id);
    return json({ ok: true, total_cents }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

// ─── Invoice payable / paid / conversion ────────────────────────────────────

async function getInvoicePayable(id, request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('t') || '';
  const raw = await loadInvoiceOr404(id, env);
  if (!raw) return json({ error: 'Not found' }, 404);
  if (!raw.public_token || token !== raw.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }
  if (raw.status === 'void') {
    // A voided invoice is a dead link. A converted (paid) invoice still returns 200
    // with paid:true so the pay page shows "already paid" rather than "invalid link";
    // new payment creation is separately blocked in the checkout worker.
    return json({ error: 'Invoice not payable' }, 409);
  }
  const items = await getInvoiceItems(env, id);
  const totalCents = Number(raw.total_cents) || 0;
  const depositCents = invoiceDepositCentsFor(totalCents);
  return json({
    ok: true,
    id: raw.id,
    number: raw.number,
    customer_name: raw.customer_name,
    total_cents: totalCents,
    deposit_cents: depositCents,
    balance_cents: totalCents - depositCents,
    payment_options: raw.payment_options || 'both',
    language: raw.language || 'es',
    status: raw.status,
    paid: raw.paid_at != null || raw.status === 'converted',
    items: items.map((i) => ({
      description: i.description, qty: i.qty, unit_price_cents: i.unit_price_cents,
    })),
  }, 200);
}

// Shared invoice → order conversion. `invoice` is an invoices row.
async function convertInvoiceToOrder(env, id, invoice, { amountCents, method, subMethod = null, actor }) {
  const paymentStatus = deriveConversionStatus(amountCents, invoice.total_cents);

  const invoiceItems = await getInvoiceItems(env, id);
  const itemsJson = JSON.stringify(
    invoiceItems.length
      ? invoiceItems.map((i) => ({
          name: i.description,
          qty: i.qty,
          price: i.unit_price_cents / 100,
        }))
      : [{ name: invoice.number, qty: 1, price: invoice.total_cents / 100 }]
  );

  const orderNotes = [
    `From ${invoice.number}`,
    invoice.notes || '',
  ].filter(Boolean).join('\n');

  const pickupDate = invoice.due_date || new Date().toISOString().slice(0, 10);

  const payId = `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    const results = await env.DB.batch([
      // The unique index on orders(invoice_id) makes this the conversion serialization point.
      env.DB.prepare(`
        INSERT INTO orders
          (customer_name, phone, email, pickup_date, items_json,
           total_cents, payment_method, payment_status, status, notes,
           created_by, source, language, invoice_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'website', ?, ?)
      `).bind(
        invoice.customer_name, invoice.phone, invoice.email, pickupDate, itemsJson,
        invoice.total_cents, method, paymentStatus, orderNotes, actor,
        invoice.language || 'es', id,
      ),
      env.DB.prepare(
        'UPDATE payments SET active = 0 WHERE order_id = (SELECT id FROM orders WHERE invoice_id = ?) AND active = 1'
      ).bind(id),
      env.DB.prepare(`
        UPDATE invoices SET status = 'converted',
          converted_order_id = (SELECT id FROM orders WHERE invoice_id = ?),
          paid_cents = ?, paid_at = datetime('now'), payment_method = ?, payment_sub_method = ?,
          updated_at = datetime('now')
        WHERE id = ? AND status NOT IN ('converted','void')
      `).bind(id, amountCents, method, subMethod, id),
      env.DB.prepare(`
        INSERT INTO payments (id, order_id, customer_name, amount, method, method_details, date)
        SELECT ?, id, ?, ?, ?, ?, datetime('now') FROM orders WHERE invoice_id = ?
      `).bind(payId, invoice.customer_name, amountCents / 100, method, subMethod, id),
      env.DB.prepare(`
        INSERT INTO order_events (order_id, actor, event)
        SELECT id, ?, 'order:created' FROM orders WHERE invoice_id = ?
      `).bind(actor, id),
    ]);

    return { orderId: results[0].meta.last_row_id, paymentStatus };
  } catch (e) {
    if (/UNIQUE constraint failed: orders\.invoice_id/i.test(String(e))) {
      // Match only idx_orders_invoice_id. A wider /UNIQUE constraint failed/
      // also catches payments.id (TEXT PRIMARY KEY, statement 4) and would
      // report a lost race for a rolled-back batch that committed nothing: the
      // caller would answer 200 with order_id: null — a paid invoice with no
      // order — and the 2xx would stop the provider from retrying. Here the
      // winner is guaranteed committed, so orderId is never null on this path.
      // Same narrowing as convertQuoteToOrder's orders.quote_id catch.
      const winner = await env.DB.prepare(
        'SELECT converted_order_id FROM invoices WHERE id = ?'
      ).bind(id).first();
      return { orderId: winner ? winner.converted_order_id : null, paymentStatus: null, already: true };
    }
    throw e;
  }
}

async function notifyDuplicateInvoicePayment(env, id, ref, why) {
  const msg = `⚠️ Duplicate invoice payment on Invoice #${id} (ref ${escapeTgMarkdown(ref)} — ${escapeTgMarkdown(why)}) — refund needed`;
  console.warn(msg);
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    return notifyTelegram(env, msg);
  }
}

// Shared heal/convert path: converts at most once (via convertInvoiceToOrder's
// atomic claim), notifies once, and returns the response. Used by the same-ref
// idempotency branch and the payment_ref claim-loser branch so a losing caller
// still returns the winner's order id.
async function healInvoiceConversion(env, id, invoice, { amountCents, method, subMethod, ctx }) {
  const converted = await convertInvoiceToOrder(env, id, invoice, {
    amountCents, method, subMethod, actor: 'online-payment',
  });
  if (converted.already) {
    return json({ ok: true, already: true, order_id: converted.orderId }, 200);
  }
  ctx.waitUntil(notifyInvoicePaid(env, id, invoice.number, invoice.customer_name, converted.orderId, amountCents, invoice.total_cents, method));
  ctx.waitUntil(sendInvoicePaidConfirmation(env, invoice, converted.orderId, amountCents));
  return json({ ok: true, healed: true, order_id: converted.orderId }, 200);
}

// Records a customer online payment, auto-converts the invoice, notifies owner + customer.
async function invoicePaid(id, request, env, ctx) {
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden — invalid webhook secret' }, 401);
  }

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const { token, method, ref } = body;
  const subMethod = body.sub_method || null;
  const amountCents = Number(body.amount_cents) || 0;

  const invoice = await loadInvoiceOr404(id, env);
  if (!invoice) return json({ error: 'Not found' }, 404);
  if (!invoice.public_token || token !== invoice.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }
  if (!ALLOWED_PAYMENT.includes(method)) {
    return json({ error: `Invalid method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }
  if (!ref) return json({ error: 'Missing ref' }, 400);

  const outcome = classifyInvoicePayment({
    hasPaymentRef: !!invoice.payment_ref,
    sameRef: invoice.payment_ref === ref,
    status: invoice.status,
    convertedOrderId: invoice.converted_order_id,
    paymentOptions: invoice.payment_options,
    totalCents: invoice.total_cents,
    amountCents,
  });

  // Idempotency: a replay with the same ref is a no-op ack
  if (outcome === 'duplicate') {
    ctx.waitUntil(notifyDuplicateInvoicePayment(env, id, ref, 'second payment'));
    return json({ ok: true, duplicate: true }, 200);
  }

  if (outcome === 'heal') {
    return await healInvoiceConversion(env, id, invoice, { amountCents, method, subMethod, ctx });
  }

  if (outcome === 'already') {
    return json({ ok: true, already: true, order_id: invoice.converted_order_id }, 200);
  }

  // Owner already converted/voided before this payment landed
  if (outcome === 'settled') {
    await env.DB.prepare(`
      UPDATE invoices SET paid_cents = ?, paid_at = datetime('now'),
        payment_method = ?, payment_sub_method = ?, payment_ref = ?, updated_at = datetime('now') WHERE id = ?
    `).bind(amountCents, method, subMethod, ref, id).run();
    ctx.waitUntil(notifyDuplicateInvoicePayment(env, id, ref, `invoice already ${invoice.status}`));
    return json({ ok: true, duplicate: true, reason: 'already_settled' }, 200);
  }

  // Provider-signed but not an allowed amount (e.g. total edited after checkout was created).
  // The money moved: record it + alert instead of returning 400 (a 400 would retry forever).
  if (outcome === 'unexpected-amount') {
    await env.DB.prepare(`
      UPDATE invoices SET paid_cents = ?, paid_at = datetime('now'),
        payment_method = ?, payment_sub_method = ?, payment_ref = ?, updated_at = datetime('now') WHERE id = ?
    `).bind(amountCents, method, subMethod, ref, id).run();
    ctx.waitUntil(notifyDuplicateInvoicePayment(env, id, ref, `amount $${(amountCents / 100).toFixed(2)} not an allowed mode — reconcile or refund`));
    return json({ ok: true, duplicate: true, reason: 'unexpected_amount' }, 200);
  }

  // Atomic claim: only the first writer wins
  const claim = await env.DB.prepare(`
    UPDATE invoices SET paid_cents = ?, paid_at = datetime('now'),
      payment_method = ?, payment_sub_method = ?, payment_ref = ?, updated_at = datetime('now')
    WHERE id = ? AND payment_ref IS NULL AND status NOT IN ('converted','void')
  `).bind(amountCents, method, subMethod, ref, id).run();
  if (claim.meta.changes === 0) {
    const again = await loadInvoiceOr404(id, env);
    if (again && again.payment_ref === ref
        && again.converted_order_id == null
        && again.status !== 'converted' && again.status !== 'void') {
      return await healInvoiceConversion(env, id, again, { amountCents, method, subMethod, ctx });
    }
    if (again && again.payment_ref === ref) {
      return json({ ok: true, already: true, order_id: again.converted_order_id }, 200);
    }
    if (again && (again.status === 'converted' || again.status === 'void')) {
      ctx.waitUntil(notifyDuplicateInvoicePayment(env, id, ref, `invoice already ${again.status}`));
      return json({ ok: true, duplicate: true, reason: 'already_settled' }, 200);
    }
    ctx.waitUntil(notifyDuplicateInvoicePayment(env, id, ref, 'concurrent payment'));
    return json({ ok: true, duplicate: true }, 200);
  }

  const converted = await convertInvoiceToOrder(env, id, invoice, {
    amountCents, method, subMethod, actor: 'online-payment',
  });
  if (converted.already) {
    return json({ ok: true, already: true, order_id: converted.orderId }, 200);
  }

  ctx.waitUntil(notifyInvoicePaid(env, id, invoice.number, invoice.customer_name, converted.orderId, amountCents, invoice.total_cents, method));
  ctx.waitUntil(sendInvoicePaidConfirmation(env, invoice, converted.orderId, amountCents));

  return json({ ok: true, order_id: converted.orderId }, 200);
}

// ─── Invoice email + notifications ──────────────────────────────────────────

async function sendInvoiceEmail(env, invoice, items) {
  const email = invoice.email;
  const lang = invoice.language || 'es';
  if (!email || !env.RESEND_API_KEY) return false;
  const isEn = lang === 'en';
  const meta = invoiceEmailMeta(invoice, isEn);
  const html = buildInvoiceDocumentHtml(invoice, items, isEn);
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'orders@muy-rico.com',
        to: email,
        subject: meta.subject,
        html,
      }),
    });
    if (!res.ok) {
      console.error('sendInvoiceEmail failed', res.status, await res.text().catch(() => ''));
      return false;
    }
    return true;
  } catch (e) {
    console.error('sendInvoiceEmail failed:', e);
    return false;
  }
}

// Shared send path used by createInvoice(?send), emailInvoice, and POST /send.
async function sendInvoiceCore(id, env) {
  const invoice = await loadInvoiceOr404(id, env);
  if (!invoice) return { error: json({ error: 'Not found' }, 404) };
  if (invoice.status === 'converted' || invoice.status === 'void') {
    return { error: json({ error: `Invoice is ${invoice.status}; cannot email` }, 400) };
  }
  const items = await getInvoiceItems(env, id);
  const delivered = await sendInvoiceEmail(env, invoice, items);
  if (!delivered) return { error: json({ error: 'Invoice email could not be sent' }, 502) };
  let status = invoice.status;
  if (invoice.status === 'draft') {
    await env.DB.prepare(
      "UPDATE invoices SET status = 'sent', updated_at = datetime('now') WHERE id = ?"
    ).bind(id).run();
    status = 'sent';
  }
  return { ok: true, status };
}

async function emailInvoice(id, env, ctx) {
  const r = await sendInvoiceCore(id, env);
  if (r.error) return r.error;
  return json({ ok: true, status: r.status }, 200);
}

async function voidInvoice(id, env) {
  const invoice = await loadInvoiceOr404(id, env);
  if (!invoice) return json({ error: 'Not found' }, 404);
  if (invoice.status === 'converted') {
    return json({ error: 'Invoice already paid/converted' }, 400);
  }
  await env.DB.prepare(
    "UPDATE invoices SET status = 'void', updated_at = datetime('now') WHERE id = ?"
  ).bind(id).run();
  return json({ ok: true }, 200);
}

async function notifyInvoicePaid(env, id, number, customerName, orderId, paidCents, totalCents, method) {
  const paid = '$' + (paidCents / 100).toFixed(2);
  const total = '$' + (totalCents / 100).toFixed(2);
  const methodLabel = method.charAt(0).toUpperCase() + method.slice(1);
  const msg = `🧾 ${escapeTgMarkdown(number)} paid → Order #${orderId} (${escapeTgMarkdown(customerName)})\n💰 ${paid} of ${total} via ${escapeTgMarkdown(methodLabel)}`;
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    return notifyTelegram(env, msg);
  }
}

async function sendInvoicePaidConfirmation(env, invoice, orderId, paidCents) {
  const email = invoice.email;
  const lang = invoice.language || 'es';
  if (!email || !env.RESEND_API_KEY) return;
  const isEn = lang === 'en';
  const number = invoice.number || `INV-${invoice.id}`;
  const paid = `$${(paidCents / 100).toFixed(2)}`;
  const balanceCents = Math.max((Number(invoice.total_cents) || 0) - paidCents, 0);
  const paidInFull = balanceCents === 0;

  const subject = isEn
    ? `Payment received for ${number} — Muy Rico Bakery`
    : `Pago recibido para ${number} — Muy Rico Bakery`;

  const rows = [
    [isEn ? (paidInFull ? 'Amount paid' : 'Deposit paid') : (paidInFull ? 'Monto pagado' : 'Depósito pagado'), `<strong>${paid}</strong>`],
    balanceCents > 0
      ? [isEn ? 'Balance due at pickup' : 'Restante al recoger', `$${(balanceCents / 100).toFixed(2)}`]
      : [isEn ? 'Paid in full' : 'Pagado por completo', isEn ? 'Nothing due at pickup' : 'Nada pendiente al recoger'],
  ].map(([k, v]) =>
    `<tr><td style="padding:10px 14px;color:#4a423d;font-size:14px;">${k}</td><td style="padding:10px 14px;text-align:right;color:#2c2523;font-size:14px;">${v}</td></tr>`
  ).join('');

  const html = `<div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #2c2523; line-height: 1.6;">
  <div style="text-align: center; margin-bottom: 24px;">
    <img src="https://muy-rico.com/muy_rico_logo_email.png" alt="Muy Rico Bakery" style="max-width: 160px;">
  </div>
  <h2 style="margin:0 0 8px;font-size:20px;">${isEn ? 'Payment received' : 'Pago recibido'}</h2>
  <p style="margin:0 0 12px;">${isEn ? `Thank you! We received your payment for ${escapeHtml(number)}.` : `¡Gracias! Recibimos tu pago de ${escapeHtml(number)}.`}</p>
  <table style="width:100%;border-collapse:collapse;margin:12px 0;background:#faf7f2;border-radius:8px;">${rows}</table>
  <p style="font-size:13px;color:#4a423d;margin:12px 0 0;">
    ${isEn ? 'Questions? Call or text us anytime:' : '¿Preguntas? Llámanos o envíanos texto en cualquier momento:'}
    <a href="tel:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${isEn ? `Call ${BAKERY_PHONE_DISPLAY}` : `Llamar ${BAKERY_PHONE_DISPLAY}`}</a>
    <span style="color:#8a8078;"> · </span>
    <a href="sms:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${isEn ? 'Text Us' : 'Enviar texto'}</a>
  </p>
  <p style="color:#706561;font-size:11px;margin:16px 0 0;">${isEn
    ? 'Baked in a home kitchen not inspected by the health department (Michigan Cottage Law). May contain or come into contact with common allergens.'
    : 'Horneado en una cocina doméstica no inspeccionada por el departamento de salud (Ley Cottage de Michigan). Puede contener alérgenos o haber tenido contacto con ellos.'}</p>
  <hr style="border: none; border-top: 1px solid #e8dbc4; margin: 24px 0;">
  <p style="color: #706561; font-size: 12px; text-align: center; margin: 0;">
    Muy Rico Bakery · Holland, MI · <a href="tel:${BAKERY_PHONE_E164}" style="color:#706561;text-decoration:underline;">${BAKERY_PHONE_DISPLAY}</a><br>${isEn ? 'Family · Tradition · Flavor' : 'Familia · Tradición · Sabor'}
  </p>
</div>`;

  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'orders@muy-rico.com',
        to: email,
        subject,
        html,
      }),
    });
  } catch (e) {
    console.error('sendInvoicePaidConfirmation failed:', e);
  }
}

// ─── Quote deposit: public token-guarded read for the pay page ──────────────

async function getQuoteDepositPayable(id, request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('t') || '';
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(id).first();
  if (!quote) return json({ error: 'Not found' }, 404);
  if (!quote.public_token || token !== quote.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }
  if (quote.quoted_price == null) {
    return json({ error: 'Quote not yet priced' }, 409);
  }
  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, [id]),
    getQuoteAccessories(env, [id]),
  ]);
  const rawItems = itemsByQuote[id] || [];
  const rawAccessories = accessoriesByQuote[id] || [];
  const breakdown = computeQuoteBreakdown(quote, rawItems, rawAccessories);
  const items = rawItems.map(i => ({
    name: quoteItemDisplayName(i),
    qty: quoteItemQty(i),
    price_cents: i.price_cents ?? null,
  }));
  const accessories = rawAccessories.map(a => ({
    name: a.name,
    name_es: a.name_es ?? null,
    qty: a.qty,
    unit_price_cents: a.unit_price_cents,
    line_total_cents: a.qty * a.unit_price_cents,
    reason: a.reason ?? null,
    reason_es: a.reason_es ?? null,
  }));
  const depositPercent = quoteDepositPercent(quote);
  const depositCents = depositCentsFor(quote.quoted_price, depositPercent);
  return json({
    ok: true,
    id: quote.id,
    customer_name: quote.customer_name,
    total_cents: quote.quoted_price,
    deposit_percent: depositPercent,
    // true → the customer must pay the whole total (no deposit option shown)
    full_payment_required: depositCents >= quote.quoted_price,
    deposit_cents: depositCents,
    balance_cents: quote.quoted_price - depositCents,
    language: quote.language || 'es',
    status: quote.status,
    deposit_paid: quote.deposit_paid_at != null,
    deposit_paid_at: quote.deposit_paid_at,
    items,
    accessories,
    items_subtotal_cents: breakdown.itemsSubtotalCents,
    accessories_subtotal_cents: breakdown.accessoriesSubtotalCents,
    adjustment_cents: breakdown.adjustmentCents,
  }, 200);
}

async function notifyDuplicateDeposit(env, id, ref, why) {
  const msg = `⚠️ Duplicate deposit payment on Quote #${id} (ref ${ref} — ${why}) — refund needed`;
  console.warn(msg);
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    return notifyTelegram(env, msg);
  }
}

// Records the customer-online deposit, auto-converts the quote, notifies owner + customer.
async function quoteDepositPaid(id, request, env, ctx) {
  // Shared-secret auth (same pattern as markOrderPaid — no Access on this route)
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden — invalid webhook secret' }, 401);
  }

  let body;
  try { body = await request.json(); } catch { body = {}; }
  const { token, method, ref } = body;
  const subMethod = body.sub_method || null;
  const amountCents = Number(body.amount_cents) || 0;

  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(id).first();
  if (!quote) return json({ error: 'Not found' }, 404);
  if (!quote.public_token || token !== quote.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }
  if (!ALLOWED_PAYMENT.includes(method)) {
    return json({ error: `Invalid method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}` }, 400);
  }
  if (!ref) return json({ error: 'Missing ref' }, 400);

  // Idempotency: a replay with the same ref is a no-op ack
  if (quote.deposit_ref) {
    if (quote.deposit_ref === ref) {
      // Crash-heal: deposit recorded but the conversion never ran → complete it now
      if (quote.converted_order_id == null
          && quote.status !== 'converted' && quote.status !== 'archived'
          && quote.quoted_price != null
          && isDepositSufficient(amountCents, quote.quoted_price, quoteDepositPercent(quote))) {
        const healed = await convertQuoteToOrder(env, id, quote, {
          depositCents: amountCents, method, subMethod, actor: 'online-deposit',
        });
        ctx.waitUntil(notifyQuoteConverted(env, id, quote.customer_name, healed.orderId, amountCents, quote.quoted_price, method));
        ctx.waitUntil(sendDepositConfirmationEmail(env, quote, healed.orderId, amountCents));
        return json({ ok: true, healed: true, order_id: healed.orderId }, 200);
      }
      return json({ ok: true, already: true, order_id: quote.converted_order_id }, 200);
    }
    // Different ref → a real second payment: alert owner, never double-convert
    ctx.waitUntil(notifyDuplicateDeposit(env, id, ref, 'second payment'));
    return json({ ok: true, duplicate: true }, 200);
  }

  // Owner already converted (e.g. cash) before this payment landed
  if (quote.status === 'converted' || quote.status === 'archived') {
    await env.DB.prepare(`
      UPDATE cake_quotes SET deposit_paid_cents = ?, deposit_paid_at = datetime('now'),
        deposit_method = ?, deposit_ref = ?, updated_at = datetime('now') WHERE id = ?
    `).bind(amountCents, method, ref, id).run();
    ctx.waitUntil(notifyDuplicateDeposit(env, id, ref, `quote already ${quote.status}`));
    return json({ ok: true, duplicate: true, reason: 'already_converted' }, 200);
  }

  if (quote.quoted_price == null) return json({ error: 'Quote not priced' }, 422);
  const requiredPercent = quoteDepositPercent(quote);
  if (!isDepositSufficient(amountCents, quote.quoted_price, requiredPercent)) {
    // Provider-signed but below the required minimum (e.g. price or terms raised after the checkout
    // session was created). The money moved: record it + alert instead of returning 400
    // (a 400 would retry forever and still never surface the payment anywhere).
    await env.DB.prepare(`
      UPDATE cake_quotes SET deposit_paid_cents = ?, deposit_paid_at = datetime('now'),
        deposit_method = ?, deposit_ref = ?, updated_at = datetime('now') WHERE id = ?
    `).bind(amountCents, method, ref, id).run();
    ctx.waitUntil(notifyDuplicateDeposit(env, id, ref, `below ${requiredPercent}% minimum ($${(amountCents / 100).toFixed(2)} paid) — reconcile or refund`));
    return json({ ok: true, duplicate: true, reason: 'insufficient_amount' }, 200);
  }

  // Atomic claim: only the first writer wins (guards against concurrent first payments)
  const claim = await env.DB.prepare(`
    UPDATE cake_quotes SET deposit_paid_cents = ?, deposit_paid_at = datetime('now'),
      deposit_method = ?, deposit_ref = ?, updated_at = datetime('now')
    WHERE id = ? AND deposit_ref IS NULL AND status NOT IN ('converted','archived')
  `).bind(amountCents, method, ref, id).run();
  if (claim.meta.changes === 0) {
    const again = await env.DB.prepare(
      'SELECT deposit_ref, converted_order_id, status FROM cake_quotes WHERE id = ?'
    ).bind(id).first();
    if (again && again.deposit_ref === ref) {
      return json({ ok: true, already: true, order_id: again.converted_order_id }, 200);
    }
    if (again && (again.status === 'converted' || again.status === 'archived')) {
      ctx.waitUntil(notifyDuplicateDeposit(env, id, ref, `quote already ${again.status}`));
      return json({ ok: true, duplicate: true, reason: 'already_converted' }, 200);
    }
    ctx.waitUntil(notifyDuplicateDeposit(env, id, ref, 'concurrent payment'));
    return json({ ok: true, duplicate: true }, 200);
  }

  const { orderId } = await convertQuoteToOrder(env, id, quote, {
    depositCents: amountCents, method, subMethod, actor: 'online-deposit',
  });

  ctx.waitUntil(notifyQuoteConverted(env, id, quote.customer_name, orderId, amountCents, quote.quoted_price, method));
  ctx.waitUntil(sendDepositConfirmationEmail(env, quote, orderId, amountCents));

  return json({ ok: true, order_id: orderId }, 200);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ─── Quote document helper moved to ./quote-doc-lib.js ─────────────────────

// Shared quote → order conversion. `quote` is a cake_quotes row (QUOTE_FIELDS).
// `subMethod` is an optional JSON string describing the instrument (e.g. card brand/last4).
async function convertQuoteToOrder(env, id, quote, { depositCents, method, subMethod = null, actor }) {
  const paymentStatus = deriveConversionStatus(depositCents, quote.quoted_price);

  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, [id]),
    getQuoteAccessories(env, [id]),
  ]);
  const quoteItems = itemsByQuote[id] || [];
  const quoteAccessories = accessoriesByQuote[id] || [];
  const hasItems = quoteItems.length > 0;
  const hasCake = quoteItems.some(i => i.product_type === 'cake');

  // Build flavor note: quote-level fields when a cake is involved (or legacy
  // item-less quotes), otherwise per-item detail summaries.
  let flavorNote;
  if (!hasItems || hasCake) {
    const flavorParts = [quote.cake_flavor];
    if (quote.filling) flavorParts.push(`Filling: ${quote.filling}`);
    if (quote.frosting) flavorParts.push(`Frosting: ${quote.frosting}`);
    if (quote.toppings) {
      try {
        const tp = typeof quote.toppings === 'string' ? JSON.parse(quote.toppings) : quote.toppings;
        if (Array.isArray(tp) && tp.length) flavorParts.push(`Toppings: ${tp.join(', ')}`);
      } catch {}
    }
    flavorNote = flavorParts.join(' | ');
  } else {
    flavorNote = quoteItems
      .map(i => quoteItemDetailsSummary(i.details))
      .filter(Boolean)
      .join(' | ');
  }

  // Build order notes — include quote reference + dietary + comments + image
  const orderNotesParts = [
    `From Quote #${id}`,
    quote.dietary ? `Dietary: ${JSON.parse(typeof quote.dietary === 'string' ? quote.dietary : '[]').join(', ')}` : '',
    quote.comments || '',
    quote.reference_image_url ? `Ref image: ${quote.reference_image_url}` : '',
  ].filter(Boolean);
  if (hasItems) {
    orderNotesParts.push('Items:');
    for (const item of quoteItems) {
      const detail = quoteItemDetailsSummary(item.details, ['name']);
      const priceNote = item.price_cents != null ? ` ($${(Number(item.price_cents) / 100).toFixed(2)})` : '';
      orderNotesParts.push(`- ${quoteItemDisplayName(item)} ×${quoteItemQty(item)}${priceNote}${detail ? ` — ${detail}` : ''}`);
    }
  }
  if (quoteAccessories.length > 0) {
    orderNotesParts.push('Accessories:');
    for (const acc of quoteAccessories) {
      const qty = Math.max(1, Number(acc.qty) || 1);
      const lineTotal = (qty * (Number(acc.unit_price_cents) || 0)) / 100;
      const reasonPart = acc.reason ? ` — ${acc.reason}` : '';
      orderNotesParts.push(`- ${acc.name}${qty > 1 ? ` ×${qty}` : ''} (+$${lineTotal.toFixed(2)})${reasonPart}`);
    }
  }
  const orderNotes = orderNotesParts.join('\n');

  // Create the order — single line so totals stay exact
  let orderLine;
  if (hasItems) {
    const lineName = quoteItems
      .map(i => {
        const name = quoteItemDisplayName(i);
        const qty = quoteItemQty(i);
        return qty > 1 ? `${name} ×${qty}` : name;
      })
      .join(' + ');
    const emoji = hasCake ? '🎂'
      : quoteItems.some(i => i.product_type === 'cakepops') ? '🍭'
      : quoteItems.some(i => i.product_type === 'cupcakes') ? '🧁'
      : '✨';
    orderLine = {
      productId: hasCake ? 'prod_custom_cake' : null,
      name: lineName,
      emoji,
      qty: 1,
      price: quote.quoted_price / 100,
      flavorNote,
      // Structured snapshot so regenerate-labels can emit one label per
      // quoted flavor instead of a single combined label.
      subItems: buildSubItems(quoteItems),
    };
  } else {
    // Legacy quotes (pre-items-table): keep the original Custom Cake line
    orderLine = {
      productId: 'prod_custom_cake',
      name: 'Custom Cake',
      emoji: '🎂',
      qty: 1,
      price: quote.quoted_price / 100,
      flavorNote,
    };
  }
  const itemsJson = JSON.stringify([orderLine]);

  // One batch, all-or-nothing. These were four separate awaits, so a crash after
  // the order insert but before the payment left an order with no payment and
  // the quote still 'new' — the exact partial state the crash-heal branch above
  // exists to repair. convertInvoiceToOrder has batched its statements since it
  // was written.
  const payId = `pay_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  try {
    // The dependent statements correlate on orders.quote_id, never on
    // last_insert_rowid(): the unique partial index idx_orders_quote_id makes
    // that lookup unambiguous. Rowid correlation inside a batch drifted and
    // silently linked rows to the wrong parent — see bf19876.
    const results = await env.DB.batch([
      env.DB.prepare(`
        INSERT INTO orders
          (customer_name, phone, email, pickup_date, items_json,
           total_cents, payment_method, payment_status, status, notes,
           created_by, source, language, quote_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, 'website', ?, ?)
      `).bind(
        quote.customer_name,
        quote.phone,
        quote.email,
        quote.desired_date || new Date().toISOString().slice(0, 10),
        itemsJson,
        quote.quoted_price,
        method,
        paymentStatus,
        orderNotes,
        actor,
        quote.language || 'es',
        id,
      ),
      env.DB.prepare(`
        INSERT INTO payments (id, order_id, customer_name, amount, method, method_details, date)
        SELECT ?, id, ?, ?, ?, ?, datetime('now') FROM orders WHERE quote_id = ?
      `).bind(payId, quote.customer_name, depositCents / 100, method, subMethod, id),
      env.DB.prepare(`
        INSERT INTO order_events (order_id, actor, event)
        SELECT id, ?, 'order:created' FROM orders WHERE quote_id = ?
      `).bind(actor, id),
      env.DB.prepare(`
        UPDATE cake_quotes SET status = 'converted',
          converted_order_id = (SELECT id FROM orders WHERE quote_id = ?),
          updated_at = datetime('now') WHERE id = ?
      `).bind(id, id),
    ]);

    return { orderId: results[0].meta.last_row_id, paymentStatus };
  } catch (e) {
    if (/UNIQUE constraint failed: orders\.quote_id/i.test(String(e))) {
      // Another caller won the conversion race; return their order id. The
      // winner has committed, so its order row and converted_order_id are
      // already visible to this read.
      //
      // Match only idx_orders_quote_id. A wider /UNIQUE constraint failed/
      // also catches payments.id (TEXT PRIMARY KEY) and would report a
      // lost race for a rolled-back batch that committed nothing: the
      // deposit is already claimed on the quote, so the caller would get
      // order_id: null with no order and no payment row, and a 2xx would
      // stop the provider from retrying. Here the winner is guaranteed
      // committed, so orderId is never null on this path.
      const winner = await env.DB.prepare(
        'SELECT converted_order_id FROM cake_quotes WHERE id = ?'
      ).bind(id).first();
      return {
        orderId: winner ? winner.converted_order_id : null,
        paymentStatus: null,
        already: true,
      };
    }
    throw e;
  }
}

async function convertQuote(id, request, env, ctx, actor) {
  try {
    const body = await request.json();
    const quote = await env.DB.prepare(
      `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
    ).bind(id).first();
    if (!quote) return json({ error: 'Quote not found' }, 404);

    if (quote.status === 'converted') {
      return json({ error: 'Quote already converted' }, 400);
    }
    // Status alone is not a guard: updateQuote pushes `status = ?`
    // unconditionally (its editability fence runs only when quoted_price is
    // present) and the Quotes tab unarchives by sending status:'new', which it
    // does whenever archivedFrom is empty — always true after a reload, since
    // that state is React-only. converted_order_id is the fact of the earlier
    // conversion and no edit path rewrites it, so it rejects on its own.
    if (quote.converted_order_id != null) {
      return json({ error: `Quote already converted to order ${quote.converted_order_id}` }, 400);
    }
    if (quote.quoted_price == null) {
      return json({ error: 'Set quoted_price before converting' }, 400);
    }

    const depositCents = Number(body.deposit_amount_cents) || 0;
    const requiredPercent = quoteDepositPercent(quote);
    const minDeposit = depositCentsFor(quote.quoted_price, requiredPercent);
    if (depositCents < minDeposit) {
      return json({
        error: requiredPercent >= 100
          ? `This quote requires payment in full ($${(minDeposit / 100).toFixed(2)})`
          : `Deposit must be at least ${requiredPercent}% of quoted price ($${(minDeposit / 100).toFixed(2)})`,
      }, 400);
    }

    if (!ALLOWED_PAYMENT.includes(body.payment_method)) {
      return json({
        error: `Invalid payment_method. Must be one of: ${ALLOWED_PAYMENT.join(', ')}`,
      }, 400);
    }

    const converted = await convertQuoteToOrder(env, id, quote, {
      depositCents, method: body.payment_method, actor,
    });

    // A lost conversion race is not a 201. The orders.quote_id index made
    // another caller the winner, so this one created nothing and knows no
    // payment status of its own — answering 201 { payment_status: null } let the
    // dashboard render "Partial payment of $X via Y" for an order this owner
    // did not just create, with the winner's order id handed to onDone. Same
    // shape convertInvoiceToOrder's callers use: 200, already: true, the
    // winner's id, no status.
    if (converted.already) {
      return json({ ok: true, already: true, order_id: converted.orderId }, 200);
    }

    ctx.waitUntil(notifyQuoteConverted(env, id, quote.customer_name, converted.orderId, depositCents, quote.quoted_price, body.payment_method));

    return json({ ok: true, order_id: converted.orderId, payment_status: converted.paymentStatus }, 201);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

// ─── Quote notifications ───────────────────────────────────────────────────

async function notifyQuoteCreated(env, body, id) {
  const itemsDetail = [
    body.occasion && `🎉 ${body.occasion}`,
    `🍰 ${body.cake_flavor}`,
    body.filling && `🥮 ${body.filling}`,
    body.frosting && `🍦 ${body.frosting}`,
  ].filter(Boolean).join(' · ');

  const inspirationTitles = (Array.isArray(body.inspiration) ? body.inspiration : [])
    .map((e) => (typeof e === 'string' ? e : e && e.title != null ? String(e.title) : ''))
    .filter(Boolean)
    .join(', ');

  const msg = [
    `💬 New Quote #${id}`,
    `👤 ${body.customer_name}`,
    `📧 ${body.email}` + (body.phone ? ` · ${body.phone}` : ''),
    `📋 ${itemsDetail}`,
    inspirationTitles ? `🎨 ${inspirationTitles.slice(0, 200)}` : '',
    body.desired_date ? `📅 Wants by: ${body.desired_date}` : '',
    body.comments ? `💭 "${body.comments.slice(0, 120)}"` : '',
  ].filter(Boolean).join('\n');

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
  if (env.EMAIL_RECIPIENT && env.RESEND_API_KEY) {
    const html = `<div style="font-family: sans-serif; max-width: 480px; padding: 16px;">
  <h2 style="color: #333;">💬 New Quote #${id}</h2>
  <table style="width: 100%; border-collapse: collapse;">
    <tr><td style="padding: 6px 0; color: #555;"><strong>Customer</strong></td><td style="padding: 6px 0;">${body.customer_name}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Email</strong></td><td style="padding: 6px 0;">${body.email}</td></tr>
    <tr><td style="padding: 6px 0; color: #555;"><strong>Cake</strong></td><td style="padding: 6px 0;">${body.cake_flavor}</td></tr>
    ${body.occasion ? `<tr><td style="padding: 6px 0; color: #555;"><strong>Occasion</strong></td><td style="padding: 6px 0;">${body.occasion}</td></tr>` : ''}
    ${inspirationTitles ? `<tr><td style="padding: 6px 0; color: #555;"><strong>Inspiración</strong></td><td style="padding: 6px 0;">${inspirationTitles.slice(0, 300)}</td></tr>` : ''}
    ${body.comments ? `<tr><td style="padding: 6px 0; color: #555;"><strong>Comments</strong></td><td style="padding: 6px 0;">${body.comments.slice(0, 200)}</td></tr>` : ''}
  </table>
  <p style="color: #999; font-size: 12px; margin-top: 16px;">Quote #${id} · Muy Rico Bakery</p>
</div>`;
    const emails = String(env.EMAIL_RECIPIENT).split(',').map(e => e.trim()).filter(Boolean);
    await Promise.all(emails.map(email =>
      fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + env.RESEND_API_KEY,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM || "orders@muy-rico.com",
          to: email,
          subject: `💬 New Cake Quote #${id} from ${body.customer_name}`,
          html,
        }),
      }).catch(e => console.error('Resend quote notify failed:', e))
    ));
  }
}

async function notifyQuoteReplied(env, id, customerName, priceCents) {
  const price = priceCents ? '$' + (priceCents / 100).toFixed(2) : '—';
  const msg = `📨 Quote #${id} replied — ${customerName} quoted at ${price}`;
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
}

async function notifyQuoteConverted(env, id, customerName, orderId, depositCents, quotedCents, method) {
  const deposit = '$' + (depositCents / 100).toFixed(2);
  const total = '$' + (quotedCents / 100).toFixed(2);
  const methodLabel = method.charAt(0).toUpperCase() + method.slice(1);
  const paidLabel = Number(depositCents) >= Number(quotedCents) ? 'Paid in full' : 'Deposit';
  const msg = `🔄 Quote #${id} converted → Order #${orderId} (${customerName})\n💰 ${paidLabel}: ${deposit} via ${methodLabel} of ${total}`;
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
}

async function sendQuoteAutoReply(env, quote, items, includePrice, accessories = []) {
  const email = quote.email;
  const lang = quote.language || 'es';
  if (!email || !env.RESEND_API_KEY) return;

  let subject;
  let bodyHtml;
  if (includePrice) {
    subject = lang === 'es' ? `Cotización #${quote.id} — Muy Rico Bakery` : `Quote #${quote.id} — Muy Rico Bakery`;
    bodyHtml = buildQuoteDocumentHtml(quote, items || [], lang, accessories || []);
  } else {
    const replyUrl = quote.public_token ? buildQuoteReplyUrl(quote.id, quote.public_token) : '';
    const replyBlock = replyUrl
      ? `<p style="margin:14px 0 0;"><a href="${escapeHtml(replyUrl)}" style="color:#1E4636;font-weight:600;text-decoration:underline;">${lang === 'es' ? 'Agregar más detalles o subir fotos de inspiración →' : 'Share more details or upload inspiration photos →'}</a></p>`
      : '';
    const phoneBlock = `<p style="margin:12px 0 0;font-size:13px;color:#4a423d;">
      ${lang === 'es'
        ? `¿Tienes preguntas sobre tu cotización? Llámanos o envíanos texto en cualquier momento:`
        : `Questions about your quote? Call or text us anytime:`}<br>
      <a href="tel:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${lang === 'es' ? `Llamar ${BAKERY_PHONE_DISPLAY}` : `Call ${BAKERY_PHONE_DISPLAY}`}</a>
      <span style="color:#8a8078;"> · </span>
      <a href="sms:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${lang === 'es' ? 'Enviar texto' : 'Text Us'}</a>
    </p>`;
    const ackText = lang === 'es'
      ? `¡Gracias por tu solicitud! Hemos recibido tu cotización personalizada de pastel #${quote.id}. Revisaremos los detalles y te enviaremos una cotización en 1-2 días hábiles. Si tienes preguntas, responde a este correo o llámanos/envíanos texto al ${BAKERY_PHONE_DISPLAY}.`
      : `Thank you for your request! We've received your custom cake quote request #${quote.id}. We'll review the details and send you a quote within 1-2 business days. If you have questions, reply to this email or call/text us anytime at ${BAKERY_PHONE_DISPLAY}.`;
    subject = lang === 'es' ? `Solicitud #${quote.id} recibida — Muy Rico Bakery` : `Request #${quote.id} received — Muy Rico Bakery`;
    bodyHtml = `<div style="font-family: sans-serif; max-width: 520px; padding: 24px; color: #2c2523; line-height: 1.6;">
  <div style="text-align: center; margin-bottom: 24px;">
    <img src="https://muy-rico.com/muy_rico_logo_email.png" alt="Muy Rico Bakery" style="max-width: 160px;">
  </div>
  <div>${ackText}</div>
  ${replyBlock}
  ${phoneBlock}
  <hr style="border: none; border-top: 1px solid #e8dbc4; margin: 24px 0;">
  <p style="color: #706561; font-size: 12px; text-align: center; margin: 0;">
    Muy Rico Bakery · Holland, MI · <a href="tel:${BAKERY_PHONE_E164}" style="color:#706561;text-decoration:underline;">${BAKERY_PHONE_DISPLAY}</a><br>
    ${lang === 'es' ? 'Familia · Tradición · Sabor' : 'Family · Tradition · Flavor'}
  </p>
</div>`;
  }

  try {
    await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + env.RESEND_API_KEY,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || "orders@muy-rico.com",
        reply_to: buildQuoteReplyAddress('orders', quote.id),
        to: email,
        subject,
        html: bodyHtml,
      }),
    });
  } catch (e) {
    console.error('sendQuoteAutoReply failed:', e);
  }
}

async function sendDepositConfirmationEmail(env, quote, orderId, depositCents) {
  const email = quote.email;
  const lang = quote.language || 'es';
  if (!email || !env.RESEND_API_KEY) return;

  const isEn = lang === 'en';
  const name = escapeHtml(quote.customer_name || '');
  const deposit = `$${(depositCents / 100).toFixed(2)}`;
  const balanceCents = quote.quoted_price != null ? Math.max(quote.quoted_price - depositCents, 0) : null;
  const paidInFull = balanceCents === 0;

  const subject = paidInFull
    ? (isEn
      ? `Payment received! Order #${orderId} confirmed — Muy Rico Bakery`
      : `¡Pago recibido! Pedido #${orderId} confirmado — Muy Rico Bakery`)
    : (isEn
      ? `Deposit received! Order #${orderId} confirmed — Muy Rico Bakery`
      : `¡Depósito recibido! Pedido #${orderId} confirmado — Muy Rico Bakery`);

  const rows = [
    [isEn ? (paidInFull ? 'Amount paid' : 'Deposit paid') : (paidInFull ? 'Monto pagado' : 'Depósito pagado'), `<strong>${deposit}</strong>`],
    balanceCents != null && balanceCents > 0
      ? [isEn ? 'Balance due at pickup' : 'Restante al recoger', `$${(balanceCents / 100).toFixed(2)}`]
      : [isEn ? 'Paid in full' : 'Pagado por completo', isEn ? 'Nothing due at pickup' : 'Nada pendiente al recoger'],
    quote.desired_date ? [isEn ? 'Date' : 'Fecha', escapeHtml(quote.desired_date)] : null,
  ].filter(Boolean).map(([k, v]) =>
    `<tr><td style="padding:10px 14px;color:#4a423d;font-size:14px;">${k}</td><td style="padding:10px 14px;text-align:right;color:#2c2523;font-size:14px;">${v}</td></tr>`
  ).join('');

  const bodyHtml = `<div style="font-family: sans-serif; max-width: 520px; margin: 0 auto; padding: 24px; color: #2c2523; line-height: 1.6;">
  <div style="text-align: center; margin-bottom: 24px;">
    <img src="https://muy-rico.com/muy_rico_logo_email.png" alt="Muy Rico Bakery" style="max-width: 160px;">
  </div>
  <h2 style="margin:0 0 8px;font-size:20px;">${isEn ? `Order #${orderId} confirmed` : `Pedido #${orderId} confirmado`}</h2>
  <p style="margin:0 0 4px;">${isEn ? `Hi ${name},` : `Hola ${name}:`}</p>
  <p style="margin:0 0 12px;">${paidInFull
    ? (isEn
      ? 'Your payment was received and your date is secured. We will reach out to confirm the final details.'
      : 'Recibimos tu pago y tu fecha quedó apartada. Te contactaremos para confirmar los detalles finales.')
    : (isEn
      ? 'Your deposit was received and your date is secured. We will reach out to confirm the final details.'
      : 'Recibimos tu depósito y tu fecha quedó apartada. Te contactaremos para confirmar los detalles finales.')}</p>
  <table style="width:100%;border-collapse:collapse;margin:12px 0;background:#faf7f2;border-radius:8px;">${rows}</table>
  <p style="font-size:13px;color:#4a423d;margin:12px 0 0;">
    ${isEn ? 'Questions? Call or text us anytime:' : '¿Preguntas? Llámanos o envíanos texto en cualquier momento:'}
    <a href="tel:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${isEn ? `Call ${BAKERY_PHONE_DISPLAY}` : `Llamar ${BAKERY_PHONE_DISPLAY}`}</a>
    <span style="color:#8a8078;"> · </span>
    <a href="sms:${BAKERY_PHONE_E164}" style="color:#1E4636;font-weight:700;text-decoration:underline;">${isEn ? 'Text Us' : 'Enviar texto'}</a>
  </p>
  <p style="color:#706561;font-size:11px;margin:16px 0 0;">${isEn
    ? 'Baked in a home kitchen not inspected by the health department (Michigan Cottage Law). May contain or come into contact with common allergens.'
    : 'Horneado en una cocina doméstica no inspeccionada por el departamento de salud (Ley Cottage de Michigan). Puede contener alérgenos o haber tenido contacto con ellos.'}</p>
  <hr style="border: none; border-top: 1px solid #e8dbc4; margin: 24px 0;">
  <p style="color: #706561; font-size: 12px; text-align: center; margin: 0;">
    Muy Rico Bakery · Holland, MI · <a href="tel:${BAKERY_PHONE_E164}" style="color:#706561;text-decoration:underline;">${BAKERY_PHONE_DISPLAY}</a><br>${isEn ? 'Family · Tradition · Flavor' : 'Familia · Tradición · Sabor'}
  </p>
</div>`;

  try {
    await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'orders@muy-rico.com',
        to: email,
        subject,
        html: bodyHtml,
      }),
    });
  } catch (e) {
    console.error('sendDepositConfirmationEmail failed:', e);
  }
}

// ─── Printable quote document ────────────────────────────────────────────────

async function getQuoteDocumentHtml(id, env, url) {
  const row = await env.DB.prepare('SELECT * FROM cake_quotes WHERE id = ?').bind(id).first();
  if (!row) return json({ error: 'Not found' }, 404);
  const [itemsByQuote, accessoriesByQuote] = await Promise.all([
    getQuoteItems(env, [row.id]),
    getQuoteAccessories(env, [row.id]),
  ]);
  const items = itemsByQuote[row.id] || [];
  const accessories = accessoriesByQuote[row.id] || [];

  // Stored language first, then ?lang= override
  let lang = row.language === 'en' ? 'en' : 'es';
  const langParam = url?.searchParams?.get('lang');
  if (langParam === 'en') lang = 'en';
  else if (langParam === 'es') lang = 'es';

  const html = buildQuoteDocumentHtml(row, items, lang, accessories);
  const togglePath = url?.pathname || `/api/quotes/${id}/html`;
  const autoPrint = !url?.searchParams?.has('lang');

  const toggleBar = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #faf7f2; padding: 8px 12px; text-align: center; border-bottom: 1px solid #e3dcd2;">
  <span style="color: #8a8078; font-size: 12px; margin-right: 8px;">Language / Idioma:</span>
  <a href="${togglePath}?lang=en" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${lang === 'en' ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">EN</a>
  <a href="${togglePath}?lang=es" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${lang !== 'en' ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">ES</a>
</div>`;

  const printable = toggleBar + html + (autoPrint ? '\n<script>window.print();</script>' : '');
  return new Response(printable, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
  });
}

// ─── Printable invoice document ─────────────────────────────────────────────

async function getInvoiceDocumentHtml(id, env, url) {
  const raw = await loadInvoiceOr404(id, env);
  if (!raw) return json({ error: 'Not found' }, 404);
  const invoice = rowToInvoice(raw);
  const items = await getInvoiceItems(env, id);

  let lang = raw.language === 'en' ? 'en' : 'es';
  const langParam = url?.searchParams?.get('lang');
  if (langParam === 'en') lang = 'en';
  else if (langParam === 'es') lang = 'es';

  const html = buildInvoiceDocumentHtml(invoice, items, lang === 'en');
  const togglePath = url?.pathname || `/api/invoices/${id}/html`;
  const autoPrint = !url?.searchParams?.has('lang');

  const toggleBar = `
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #faf7f2; padding: 8px 12px; text-align: center; border-bottom: 1px solid #e3dcd2;">
  <span style="color: #8a8078; font-size: 12px; margin-right: 8px;">Language / Idioma:</span>
  <a href="${togglePath}?lang=en" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${lang === 'en' ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">EN</a>
  <a href="${togglePath}?lang=es" style="display: inline-block; padding: 4px 12px; font-size: 12px; font-weight: 600; text-decoration: none; border-radius: 4px; ${lang !== 'en' ? 'background:#1e4636;color:#fff;' : 'background:#e3dcd2;color:#4a423d;'} margin: 0 2px;">ES</a>
</div>`;

  const printable = toggleBar + html + (autoPrint ? '\n<script>window.print();</script>' : '');
  return new Response(printable, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', ...CORS },
  });
}

// ─── Seed reset (resets business_profile to demo defaults) ───────────────────

async function resetSeed(env, actor) {
  const seedMethods = JSON.stringify({ stripe: false, paypal: false, cashapp: true, venmo: true, applepay: true, cash: true });
  try {
    await env.DB.prepare("DELETE FROM business_profile WHERE id = 'singleton'").run();
    await env.DB.prepare(
      `INSERT INTO business_profile
        (id, name, tagline, address, phone, email, registration_number,
         accepted_methods, cashtag, venmo_handle, apple_pay_enabled, stripe_connected, website, business_type)
       VALUES ('singleton','Muy Rico','Familia · Tradición · Sabor','Holland, MI','(616) 218-3582',
        'hello@muy-rico.com','',?,'$MuyRicoLLC','@MuyRicoVeryDelicious',1,0,'https://muy-rico.com','cottage')`
    ).bind(seedMethods).run();
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
  return json({ ok: true }, 200);
}

async function getPublicPaymentOptions(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT accepted_methods, cashtag, venmo_handle FROM business_profile WHERE id = 'singleton'"
    ).first();
    let acceptedMethods = null;
    try {
      if (row?.accepted_methods) acceptedMethods = JSON.parse(row.accepted_methods);
    } catch {}
    return json(
      { acceptedMethods, cashtag: row?.cashtag ?? null, venmoHandle: row?.venmo_handle ?? null },
      200,
      { "Access-Control-Allow-Origin": "*" }
    );
  } catch (err) {
    return json({ error: String(err) }, 500);
  }
}

// ─── Payment Failure Alerts, Recovery Links & Health Check ──────────────────

function summarizeOrderItems(itemsJson) {
  try {
    const arr = typeof itemsJson === 'string' ? JSON.parse(itemsJson) : itemsJson;
    if (!Array.isArray(arr)) return '';
    return arr.map((i) => `${i.qty || 1}× ${i.name || i.name_en || i.name_es || 'Item'}`).join(', ');
  } catch {
    return '';
  }
}

async function dispatchEntityPaymentFailure(env, body, { source, userAgent = '' }) {
  const rawType = String(body.entity_type || 'order').toLowerCase();
  const entityType = rawType === 'quote' || rawType === 'invoice' ? rawType : 'order';
  const entityId = Number(body.entity_id);
  if (!Number.isInteger(entityId) || entityId <= 0) {
    return json({ ok: true, ignored: 'invalid_entity_id' }, 200);
  }
  const provider = String(body.provider || 'stripe').toLowerCase() === 'paypal' ? 'paypal' : 'stripe';
  const stage = String(body.stage || 'checkout').trim().slice(0, 40);
  const errorCode = String(body.error_code || '').trim().slice(0, 80);
  const errorMessage = String(body.error_message || 'Payment failed').trim().slice(0, 300);
  const page = String(body.page || '').trim().slice(0, 80);
  const token = String(body.token || '').trim();
  const device = describeUserAgent(userAgent);

  let alertFields = null;

  if (entityType === 'order') {
    const order = await env.DB.prepare(
      "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
      "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
    ).bind(entityId).first();
    if (!order) return json({ ok: true, ignored: 'not_found' }, 200);
    if (order.payment_status === 'paid') return json({ ok: true, ignored: 'already_paid' }, 200);
    if (order.status === 'cancelled') return json({ ok: true, ignored: 'cancelled' }, 200);
    if (source === 'public' && order.created_at) {
      const createdMs = new Date(String(order.created_at).replace(' ', 'T') + (String(order.created_at).includes('Z') ? '' : 'Z')).getTime();
      if (Number.isFinite(createdMs) && Date.now() - createdMs > 48 * 3600 * 1000) {
        return json({ ok: true, ignored: 'expired' }, 200);
      }
    }
    const payToken = await ensurePayToken(env, order);
    const payUrl = statementPayUrl(order, payToken);
    const evTag = `payment:failed:${provider}:${normalizeAlertCode(errorCode || stage || 'error')}`.slice(0, 100);
    await env.DB.prepare(
      `INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)`
    ).bind(order.id, source === 'internal' ? 'system' : 'website', evTag).run();

    alertFields = {
      customerName: order.customer_name || '',
      customerEmail: order.email || '',
      customerPhone: order.phone || '',
      amountCents: order.total_cents,
      itemsSummary: summarizeOrderItems(order.items_json),
      pickupLabel: [order.pickup_date, order.pickup_time].filter(Boolean).join(' '),
      payUrl,
    };
  } else if (entityType === 'quote') {
    const quote = await env.DB.prepare('SELECT * FROM quotes WHERE id = ?').bind(entityId).first();
    if (!quote) return json({ ok: true, ignored: 'not_found' }, 200);
    if (source === 'public' && (!quote.deposit_token || !token || !timingSafeEqualStr(token, quote.deposit_token))) {
      return json({ ok: true, ignored: 'invalid_token' }, 200);
    }
    if (quote.deposit_paid || quote.status === 'converted' || quote.status === 'archived') {
      return json({ ok: true, ignored: 'already_settled' }, 200);
    }
    const qtToken = quote.deposit_token || '';
    alertFields = {
      customerName: quote.customer_name || '',
      customerEmail: quote.email || '',
      customerPhone: quote.phone || '',
      amountCents: quote.deposit_cents || quote.total_cents,
      payUrl: qtToken ? `https://muy-rico.com/pay-quote.html?q=${quote.id}&t=${qtToken}` : '',
    };
  } else {
    const invoice = await env.DB.prepare('SELECT * FROM invoices WHERE id = ?').bind(entityId).first();
    if (!invoice) return json({ ok: true, ignored: 'not_found' }, 200);
    if (source === 'public' && (!invoice.pay_token || !token || !timingSafeEqualStr(token, invoice.pay_token))) {
      return json({ ok: true, ignored: 'invalid_token' }, 200);
    }
    if (invoice.status === 'paid' || invoice.status === 'void' || invoice.status === 'converted') {
      return json({ ok: true, ignored: 'already_settled' }, 200);
    }
    const invToken = invoice.pay_token || '';
    alertFields = {
      customerName: invoice.customer_name || '',
      customerEmail: invoice.email || '',
      customerPhone: invoice.phone || '',
      amountCents: invoice.deposit_cents || invoice.total_cents,
      payUrl: invToken ? `https://muy-rico.com/pay-invoice.html?inv=${invoice.id}&t=${invToken}` : '',
    };
  }

  const dedupeKey = `fail:${entityType}:${entityId}:${provider}:${normalizeAlertCode(errorCode || stage || 'unknown')}`;
  try {
    const result = await recordAndDispatchPaymentAlert(
      env,
      {
        kind: 'payment_failed',
        dedupeKey,
        entityType,
        entityId,
        provider,
        stage,
        errorCode,
        errorMessage,
        page,
        device,
        ...alertFields,
      },
      { dedupeWindowMinutes: 10 }
    );
    return json(result, 200);
  } catch (err) {
    console.error('dispatchEntityPaymentFailure failed:', err);
    return json({ ok: true, alerted: false, error: 'alert_error' }, 200);
  }
}

async function handlePublicPaymentFailed(request, env, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  return dispatchEntityPaymentFailure(env, body || {}, {
    source: 'public',
    userAgent: request.headers.get('User-Agent') || '',
  });
}

async function handleInternalPaymentFailed(request, env, ctx) {
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden' }, 401);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  return dispatchEntityPaymentFailure(env, body || {}, {
    source: 'internal',
    userAgent: 'Stripe/PayPal server event',
  });
}

async function handleAdminCreateOrderPayLink(id, env) {
  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
  if (!order) return json({ error: 'Order not found' }, 404);
  if (order.status === 'cancelled') return json({ error: 'Order is cancelled' }, 409);
  if (order.payment_status === 'paid') return json({ error: 'Order is already paid' }, 409);
  const token = await ensurePayToken(env, order);
  return json({ ok: true, url: statementPayUrl(order, token) }, 200);
}

async function handleAdminPaymentHealth(env) {
  const checkedAt = new Date().toISOString();
  let checkoutHealth = null;
  try {
    const res = await checkoutApiFetch(env, '/health/payments');
    if (res) {
      checkoutHealth = await res.json().catch(() => ({ ok: false, issues: [`Invalid JSON from checkout worker (HTTP ${res.status})`] }));
    } else {
      checkoutHealth = { ok: false, issues: ['CHECKOUT_API service binding is unavailable'] };
    }
  } catch (err) {
    checkoutHealth = { ok: false, issues: [`Checkout health check failed: ${err?.message || err}`] };
  }

  let stuckCount = 0;
  let recentAlerts = [];
  try {
    const stuckRow = await env.DB.prepare(
      "SELECT COUNT(*) AS count FROM orders WHERE status = 'awaiting_payment' AND payment_status != 'paid' AND created_at <= datetime('now', '-15 minutes')"
    ).first();
    stuckCount = Number(stuckRow?.count || 0);
  } catch (err) {
    console.error('stuckCount query failed:', err);
  }

  try {
    const { results } = await env.DB.prepare(
      "SELECT id, kind, entity_type, entity_id, provider, stage, error_code, error_message, customer_name, amount_cents, page, alerted, created_at FROM payment_alert_log WHERE created_at >= datetime('now', '-7 days') ORDER BY id DESC LIMIT 15"
    ).all();
    recentAlerts = results || [];
  } catch (err) {
    console.error('recentAlerts query failed:', err);
  }

  return json({
    ok: Boolean(checkoutHealth?.ok),
    checked_at: checkedAt,
    checkout: checkoutHealth,
    stuck_orders_count: stuckCount,
    recent_alerts: recentAlerts,
  }, 200);
}

// ─── Order Refunds (Stripe & PayPal, Full & Partial) ────────────────────────

async function sendCustomerRefundEmail(env, order, { refundCents, isFullRefund, provider, refundId, reason }) {
  if (!order?.email || !env?.RESEND_API_KEY) return;
  const isEn = order.language === 'en';
  const amountStr = '$' + (refundCents / 100).toFixed(2);
  const providerLabel = provider === 'paypal' ? 'PayPal / Venmo' : 'Card / Apple Pay (Stripe)';
  const reasonLabel = reason ? String(reason).replace(/_/g, ' ') : '';
  const subject = isEn
    ? `Refund issued for Muy Rico Order #${order.id} (${amountStr})`
    : `Reembolso emitido para Pedido Muy Rico #${order.id} (${amountStr})`;
  const html = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 520px; padding: 20px; border: 1px solid #e4d5bc; border-radius: 14px; background: #fffdf7; color: #243b30;">
  <h2 style="margin: 0 0 8px; color: #1e4636;">${isEn ? 'Refund Issued' : 'Reembolso Emitido'}</h2>
  <p style="margin: 0 0 12px; font-size: 14px;">${isEn
    ? `Hi ${escapeHtml(order.customer_name || '')}, we have issued a ${isFullRefund ? 'full' : 'partial'} refund for your Order #${order.id}.`
    : `Hola ${escapeHtml(order.customer_name || '')}, hemos emitido un reembolso ${isFullRefund ? 'completo' : 'parcial'} para tu Pedido #${order.id}.`}</p>
  <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
    <tr><td style="padding: 6px 0; color: #5a7066; width: 120px;"><strong>${isEn ? 'Amount' : 'Monto'}</strong></td><td style="padding: 6px 0;"><strong>${escapeHtml(amountStr)}</strong></td></tr>
    <tr><td style="padding: 6px 0; color: #5a7066;"><strong>${isEn ? 'Method' : 'Método'}</strong></td><td style="padding: 6px 0;">${escapeHtml(providerLabel)}</td></tr>
    <tr><td style="padding: 6px 0; color: #5a7066;"><strong>${isEn ? 'Refund ID' : 'ID Reembolso'}</strong></td><td style="padding: 6px 0; font-family: monospace; font-size: 12px;">${escapeHtml(refundId)}</td></tr>
    ${reasonLabel ? `<tr><td style="padding: 6px 0; color: #5a7066;"><strong>${isEn ? 'Reason' : 'Motivo'}</strong></td><td style="padding: 6px 0;">${escapeHtml(reasonLabel)}</td></tr>` : ''}
  </table>
  <p style="margin: 14px 0 0; font-size: 13px; color: #5a7066;">${isEn
    ? 'Refunds typically appear on your statement within 5–10 business days depending on your bank. Questions? Call or text (616) 218-3582.'
    : 'Los reembolsos suelen reflejarse en 5–10 días hábiles según tu banco. ¿Preguntas? Llámanos o envíanos texto al (616) 218-3582.'}</p>
</div>`;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + env.RESEND_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: env.EMAIL_FROM || 'orders@muy-rico.com',
        to: [order.email],
        subject,
        html,
      }),
    });
    if (!res.ok) console.error('Refund email failed:', res.status, await res.text().catch(() => ''));
  } catch (err) {
    console.error('Refund email error:', err);
  }
}

async function handleAdminRefundOrder(id, request, env, ctx, actor) {
  let body;
  try { body = await request.json(); } catch { body = {}; }

  const order = await env.DB.prepare(
    "SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email " +
    "FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.id = ?"
  ).bind(id).first();
  if (!order) return json({ error: 'Order not found' }, 404);

  const payments = await loadActivePayments(env, id);
  let existingRefunds = [];
  try {
    const r = await env.DB.prepare('SELECT * FROM order_refunds WHERE order_id = ?').bind(id).all();
    existingRefunds = r?.results || [];
  } catch { existingRefunds = []; }

  const positiveRows = (payments || []).filter((p) => Number(p.amount) > 0);
  const negativeCents = (payments || [])
    .filter((p) => Number(p.amount) < 0)
    .reduce((sum, p) => sum + Math.round(Math.abs(Number(p.amount)) * 100), 0);

  const grossFromRows = positiveRows.reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0);
  const grossCollectedCents = grossFromRows > 0
    ? grossFromRows
    : (order.payment_status === 'paid' ? Math.max(0, Number(order.total_cents) || 0) : 0);

  const refundTableCents = existingRefunds.reduce((sum, r) => sum + (Number(r.amount_cents) || 0), 0);
  const alreadyRefundedCents = Math.max(refundTableCents, negativeCents);
  const refundableCents = Math.max(0, grossCollectedCents - alreadyRefundedCents);

  if (refundableCents <= 0) {
    return json({ error: 'Nothing remaining to refund on this order' }, 409);
  }

  const refundCents = body.amount_cents == null
    ? refundableCents
    : Math.round(Number(body.amount_cents));
  if (!Number.isFinite(refundCents) || refundCents <= 0) {
    return json({ error: 'Refund amount must be greater than $0.00' }, 400);
  }
  if (refundCents > refundableCents) {
    return json({
      error: `Refund amount exceeds remaining refundable balance ($${(refundableCents / 100).toFixed(2)})`,
    }, 400);
  }

  // Prefer an online payment row with a gateway ref; otherwise fall back to order.payment_method
  const onlineRows = positiveRows.filter((p) => p.method === 'stripe' || p.method === 'paypal');
  const preferredRow = onlineRows.find((p) => p.ref && String(p.ref).trim()) || onlineRows[0] || null;
  const provider = preferredRow ? preferredRow.method : order.payment_method;
  if (provider !== 'stripe' && provider !== 'paypal') {
    return json({
      error: 'Only Stripe and PayPal payments can be refunded online. For cash/Venmo/Cash App, refund manually and use Undo payment.',
    }, 400);
  }
  const chargeRef = preferredRow && preferredRow.ref ? String(preferredRow.ref).trim() : null;
  const reason = String(body.reason || 'requested_by_customer').trim().slice(0, 40);
  const note = String(body.note || '').trim().slice(0, 200);
  const idempotencyKey = `ord-${id}-${alreadyRefundedCents}-${refundCents}`;

  const checkoutRes = await checkoutApiFetch(env, '/refund', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      orderId: id,
      provider,
      chargeRef,
      amountCents: refundCents,
      reason,
      note,
      idempotencyKey,
    }),
  });
  if (!checkoutRes) {
    return json({ error: 'Checkout service unavailable — refund not processed' }, 502);
  }
  const checkoutData = await checkoutRes.json().catch(() => ({}));
  if (!checkoutRes.ok || !checkoutData.ok) {
    return json({ error: checkoutData.error || 'Refund failed at payment provider' }, checkoutRes.status || 400);
  }

  const isFullRefund = (alreadyRefundedCents + refundCents) >= grossCollectedCents;
  const shouldCancel = body.cancel_order === undefined ? isFullRefund : Boolean(body.cancel_order);
  const ts = Date.now().toString(36);
  const refundRowId = `ref_${id}_${ts}`;
  const payAdjId = `pay_ref_${id}_${ts}`;
  const refundRef = String(checkoutData.refundId || refundRowId);
  const resolvedChargeRef = checkoutData.chargeRef ? String(checkoutData.chargeRef) : chargeRef;
  const refundStatus = String(checkoutData.status || 'succeeded');

  await env.DB.prepare(`
    INSERT INTO order_refunds (
      id, order_id, provider, provider_refund_id, provider_charge_ref,
      amount_cents, reason, note, cancelled_order, actor, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).bind(
    refundRowId, id, provider, refundRef, resolvedChargeRef,
    refundCents, reason, note || null, shouldCancel ? 1 : 0, actor || 'admin', refundStatus
  ).run();

  await env.DB.prepare(`
    INSERT INTO payments (id, order_id, order_number, customer_name, amount, method, method_details, ref, date, created_at, active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'), 1)
  `).bind(
    payAdjId, id, `MR-${id}`, order.customer_name || '',
    -(refundCents / 100), provider,
    JSON.stringify({ type: 'refund', reason, note }),
    refundRef
  ).run();

  if (isFullRefund) {
    await env.DB.prepare(`UPDATE orders SET payment_status = 'unpaid' WHERE id = ?`).bind(id).run();
  }

  if (shouldCancel && order.status !== 'cancelled') {
    await env.DB.prepare(`UPDATE orders SET status = 'cancelled' WHERE id = ?`).bind(id).run();
    await env.DB.prepare(`
      INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:cancelled')
    `).bind(id, actor || 'admin').run();
    if (order.weekly_drop_id) {
      await env.DB.prepare(
        "UPDATE weekly_drop_reservations SET status = 'expired' WHERE order_id = ?"
      ).bind(id).run();
    }
  }

  const refundEventLabel = `order:refunded:${provider}:$${(refundCents / 100).toFixed(2)}:${refundRef}`.slice(0, 120);
  await env.DB.prepare(`
    INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, ?)
  `).bind(id, actor || 'admin', refundEventLabel).run();

  const tgMsg = [
    `💸 Refund issued (${isFullRefund ? 'Full' : 'Partial'}) — MR-${id}`,
    `👤 ${order.customer_name || 'Customer'}`,
    `💰 -$${(refundCents / 100).toFixed(2)} via ${provider}`,
    `🔖 ${refundRef}`,
    shouldCancel ? `🚫 Order cancelled & stock released` : `📦 Order stays active`,
  ].join('\n');

  const notifyJob = Promise.allSettled([
    env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID ? notifyTelegram(env, tgMsg) : Promise.resolve(),
    body.send_email !== false ? sendCustomerRefundEmail(env, order, {
      refundCents, isFullRefund, provider, refundId: refundRef, reason,
    }) : Promise.resolve(),
  ]);
  if (ctx?.waitUntil) ctx.waitUntil(notifyJob);
  else await notifyJob;

  return json({
    ok: true,
    refund: {
      id: refundRowId,
      order_id: id,
      provider,
      provider_refund_id: refundRef,
      provider_charge_ref: resolvedChargeRef,
      amount_cents: refundCents,
      reason,
      note: note || null,
      is_full_refund: isFullRefund,
      cancelled_order: shouldCancel,
      actor: actor || 'admin',
      status: refundStatus,
    },
    remaining_refundable_cents: Math.max(0, refundableCents - refundCents),
  }, 200);
}

// ─── Market Day POS & WisePOS E Terminal ─────────────────────────────────────

function checkoutApiFetch(env, path, init = {}) {
  const headers = {
    ...(init.headers || {}),
    'X-Webhook-Secret': env.PAYMENT_WEBHOOK_SECRET || '',
  };
  if (env.CHECKOUT_API) {
    return env.CHECKOUT_API.fetch('https://checkout-internal' + path, { ...init, headers });
  }
  if (env.CHECKOUT_API_BASE) {
    return fetch(env.CHECKOUT_API_BASE.replace(/\/$/, '') + path, { ...init, headers });
  }
  return Promise.resolve(null);
}

function normalizeMarketItemRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    department: row.department === '3d_prints' ? '3d_prints' : 'bakery',
    price_cents: Number(row.price_cents) || 0,
    taxable: Boolean(Number(row.taxable)),
    emoji: row.emoji || (row.department === '3d_prints' ? '🖨️' : '🧁'),
    image_url: row.image_url || null,
    stock_qty: row.stock_qty === null || row.stock_qty === undefined ? null : Number(row.stock_qty),
    source_product_id: row.source_product_id || null,
    display_order: Number(row.display_order) || 0,
    active: Boolean(Number(row.active)),
    material_cost_cents: Number(row.material_cost_cents) || 0,
    packaging_cost_cents: Number(row.packaging_cost_cents) || 0,
    label_cost_cents: Number(row.label_cost_cents) || 0,
    labor_minutes: Number(row.labor_minutes) || 0,
    batch_yield: Math.max(1, Number(row.batch_yield) || 1),
    filament_grams: Number(row.filament_grams) || 0,
    filament_cost_per_kg_cents: row.filament_cost_per_kg_cents != null ? Number(row.filament_cost_per_kg_cents) : null,
    hardware_cost_cents: Number(row.hardware_cost_cents) || 0,
    print_time_minutes: Number(row.print_time_minutes) || 0,
    parts_per_plate: Math.max(1, Number(row.parts_per_plate) || 1),
    failure_rate_pct: row.failure_rate_pct != null ? Number(row.failure_rate_pct) : 5,
    bundle_items: normalizeBundleItems(row.bundle_items_json, row.id),
    show_online: Boolean(Number(row.show_online)),
    print_category: row.print_category || null,
    public_description: row.public_description || null,
    public_description_es: row.public_description_es || null,
    created_at: row.created_at,
    updated_at: row.updated_at || null,
  };
}

function normalizeMarketSaleRow(row) {
  if (!row) return null;
  let items = [];
  try {
    const parsed = JSON.parse(row.items_json || '[]');
    if (Array.isArray(parsed)) items = parsed;
  } catch { /* empty */ }
  return {
    ...row,
    id: Number(row.id),
    bakery_subtotal_cents: Number(row.bakery_subtotal_cents) || 0,
    prints_subtotal_cents: Number(row.prints_subtotal_cents) || 0,
    subtotal_cents: Number(row.subtotal_cents) || 0,
    tax_rate_bps: Number(row.tax_rate_bps) || 0,
    tax_cents: Number(row.tax_cents) || 0,
    tip_cents: Number(row.tip_cents) || 0,
    total_cents: Number(row.total_cents) || 0,
    cash_tendered_cents: row.cash_tendered_cents != null ? Number(row.cash_tendered_cents) : null,
    cash_change_cents: row.cash_change_cents != null ? Number(row.cash_change_cents) : null,
    items,
  };
}

async function getMarketSettingsRow(env) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO market_settings (id, terminal_mode) VALUES ('singleton', 'demo')"
  ).run();
  const row = await env.DB.prepare("SELECT * FROM market_settings WHERE id = 'singleton'").first();
  let rawPercentages = [10, 15, 20];
  try {
    const parsed = JSON.parse(row?.tip_percentages_json || '[10,15,20]');
    if (Array.isArray(parsed) && parsed.length) rawPercentages = parsed;
  } catch { /* keep default */ }
  let rawFixed = [100, 200, 300];
  try {
    const parsed = JSON.parse(row?.tip_fixed_amounts_json || '[100,200,300]');
    if (Array.isArray(parsed) && parsed.length) rawFixed = parsed;
  } catch { /* keep default */ }
  const normalizedTips = normalizeTipConfig({
    tipPercentages: rawPercentages,
    tipFixedAmounts: rawFixed,
    smartTipThresholdCents: row?.smart_tip_threshold_cents ?? 1000,
  });
  return {
    tax_rate_bps: Number(row?.tax_rate_bps ?? 600),
    tax_enabled: row?.tax_enabled !== undefined ? Boolean(Number(row.tax_enabled)) : true,
    tipping_enabled: row?.tipping_enabled !== undefined ? Boolean(Number(row.tipping_enabled)) : true,
    tip_percentages: normalizedTips.tipPercentages,
    tip_fixed_amounts: normalizedTips.tipFixedAmounts,
    smart_tip_threshold_cents: normalizedTips.smartTipThresholdCents,
    terminal_mode: ['demo', 'test', 'live'].includes(row?.terminal_mode) ? row.terminal_mode : 'demo',
    default_reader_id: row?.default_reader_id || null,
    stripe_location_id: row?.stripe_location_id || null,
    stripe_terminal_config_id: row?.stripe_terminal_config_id || null,
    updated_at: row?.updated_at || null,
  };
}

async function insertMarketStockLog(env, {
  marketItemId,
  itemName,
  previousQty = null,
  newQty = null,
  delta = 0,
  source,
  refId = null,
  note = null,
  actor = null,
}) {
  await env.DB.prepare(
    `INSERT INTO market_stock_logs
      (market_item_id, item_name, previous_qty, new_qty, delta, source, ref_id, note, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    marketItemId,
    itemName,
    previousQty === null || previousQty === undefined ? null : Number(previousQty),
    newQty === null || newQty === undefined ? null : Number(newQty),
    Math.round(Number(delta) || 0),
    source,
    refId || null,
    note || null,
    actor || null,
  ).run();
}

async function listMarketStockLogs(url, env) {
  const itemId = url.searchParams.get('item_id');
  const source = url.searchParams.get('source');
  const limit = Math.max(1, Math.min(300, Math.round(Number(url.searchParams.get('limit')) || 100)));

  const clauses = [];
  const binds = [];
  if (itemId) {
    clauses.push('market_item_id = ?');
    binds.push(itemId);
  }
  if (source) {
    clauses.push('source = ?');
    binds.push(source);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const { results } = await env.DB.prepare(
    `SELECT * FROM market_stock_logs ${where} ORDER BY created_at DESC, id DESC LIMIT ?`
  ).bind(...binds, limit).all();

  return json({
    logs: (results || []).map((row) => ({
      ...row,
      id: Number(row.id),
      previous_qty: row.previous_qty != null ? Number(row.previous_qty) : null,
      new_qty: row.new_qty != null ? Number(row.new_qty) : null,
      delta: Number(row.delta) || 0,
    })),
  });
}

async function listMarketItems(env, url) {
  const includeInactive = url.searchParams.get('include_inactive') === '1';
  const where = includeInactive ? '' : 'WHERE mi.active = 1';
  const sql = `
    SELECT mi.*, COALESCE(NULLIF(TRIM(mi.image_url), ''), p.image_url) AS resolved_image_url
    FROM market_items mi
    LEFT JOIN products p ON p.id = mi.source_product_id
    ${where}
    ORDER BY mi.display_order ASC, mi.created_at ASC
  `;
  const { results } = await env.DB.prepare(sql).all();
  return json({
    items: (results || []).map((row) =>
      normalizeMarketItemRow({ ...row, image_url: row.resolved_image_url })
    ),
  });
}

async function validateMarketBundleItems(env, rawBundleItems, selfId = null) {
  const clean = normalizeBundleItems(rawBundleItems, selfId);
  if (clean.length === 0) {
    return { ok: true, bundleItems: [] };
  }

  if (selfId) {
    const { results: parentBundles } = await env.DB.prepare(
      'SELECT id, bundle_items_json FROM market_items WHERE bundle_items_json IS NOT NULL AND id != ?'
    ).bind(selfId).all();
    for (const parent of parentBundles || []) {
      const comps = normalizeBundleItems(parent.bundle_items_json, parent.id);
      if (comps.some((c) => c.item_id === selfId)) {
        return {
          ok: false,
          error: 'This item is already included in another set and cannot also be a set itself',
        };
      }
    }
  }

  const ids = clean.map((c) => c.item_id);
  const placeholders = ids.map(() => '?').join(', ');
  const { results: rows } = await env.DB.prepare(
    `SELECT id, name, bundle_items_json FROM market_items WHERE id IN (${placeholders})`
  ).bind(...ids).all();

  const foundById = new Map((rows || []).map((r) => [r.id, r]));
  for (const comp of clean) {
    const row = foundById.get(comp.item_id);
    if (!row) {
      return { ok: false, error: 'One or more included items do not exist' };
    }
    if (normalizeBundleItems(row.bundle_items_json, row.id).length > 0) {
      return { ok: false, error: 'Sets cannot include other sets (nested bundles are not allowed)' };
    }
  }

  return { ok: true, bundleItems: clean };
}

async function createMarketItem(request, env) {
  const body = await request.json().catch(() => ({}));
  const name = String(body.name || '').trim();
  const department = body.department;
  const priceCents = Number(body.price_cents);
  if (!name) return json({ error: 'Item name is required' }, 400);
  if (!ALLOWED_MARKET_DEPARTMENTS.includes(department)) {
    return json({ error: 'Invalid department' }, 400);
  }
  if (!Number.isInteger(priceCents) || priceCents < 0) {
    return json({ error: 'price_cents must be a non-negative integer' }, 400);
  }

  const id = body.id ? String(body.id).trim() : `mkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;

  let bundleItemsJson = null;
  if (body.bundle_items !== undefined) {
    const validation = await validateMarketBundleItems(env, body.bundle_items, id);
    if (!validation.ok) return json({ error: validation.error }, 400);
    bundleItemsJson = validation.bundleItems.length > 0 ? JSON.stringify(validation.bundleItems) : null;
  }

  const taxable = body.taxable !== undefined ? (body.taxable ? 1 : 0) : (department === '3d_prints' ? 1 : 0);
  const emoji = String(body.emoji || (department === '3d_prints' ? '🖨️' : '🧁')).trim() || '🧁';
  const imageUrl = body.image_url ? String(body.image_url).trim() || null : null;
  const stockQty = bundleItemsJson !== null
    ? null
    : (body.stock_qty === '' || body.stock_qty == null ? null : Math.max(0, Math.round(Number(body.stock_qty))));
  const sourceProductId = body.source_product_id ? String(body.source_product_id).trim() : null;
  const displayOrder = Number.isFinite(Number(body.display_order)) ? Math.round(Number(body.display_order)) : 0;

  const materialCostCents = Math.max(0, Math.round(Number(body.material_cost_cents) || 0));
  const packagingCostCents = Math.max(0, Math.round(Number(body.packaging_cost_cents) || 0));
  const labelCostCents = Math.max(0, Math.round(Number(body.label_cost_cents) || 0));
  const laborMinutes = Math.max(0, Number(body.labor_minutes) || 0);
  const batchYield = Math.max(1, Math.round(Number(body.batch_yield) || 1));
  const filamentGrams = Math.max(0, Number(body.filament_grams) || 0);
  const filamentCostPerKgCents = body.filament_cost_per_kg_cents === '' || body.filament_cost_per_kg_cents == null
    ? null
    : Math.max(0, Math.round(Number(body.filament_cost_per_kg_cents) || 0));
  const hardwareCostCents = Math.max(0, Math.round(Number(body.hardware_cost_cents) || 0));
  const printTimeMinutes = Math.max(0, Number(body.print_time_minutes) || 0);
  const partsPerPlate = Math.max(1, Math.round(Number(body.parts_per_plate) || 1));
  const failureRatePct = body.failure_rate_pct === '' || body.failure_rate_pct == null
    ? 5
    : Math.max(0, Math.min(95, Number(body.failure_rate_pct) || 0));
  const showOnline = department === '3d_prints' && body.show_online ? 1 : 0;
  const printCategory = body.print_category ? String(body.print_category).trim().slice(0, 60) || null : null;
  const publicDescription = body.public_description ? String(body.public_description).trim().slice(0, 600) || null : null;
  const publicDescriptionEs = body.public_description_es ? String(body.public_description_es).trim().slice(0, 600) || null : null;

  await env.DB.prepare(
    `INSERT INTO market_items
      (id, name, department, price_cents, taxable, emoji, image_url, stock_qty, source_product_id, display_order, active,
       material_cost_cents, packaging_cost_cents, label_cost_cents, labor_minutes, batch_yield,
       filament_grams, filament_cost_per_kg_cents, hardware_cost_cents, print_time_minutes, parts_per_plate, failure_rate_pct,
       bundle_items_json, show_online, print_category, public_description, public_description_es, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))`
  ).bind(
    id, name, department, priceCents, taxable, emoji, imageUrl, stockQty, sourceProductId, displayOrder,
    materialCostCents, packagingCostCents, labelCostCents, laborMinutes, batchYield,
    filamentGrams, filamentCostPerKgCents, hardwareCostCents, printTimeMinutes, partsPerPlate, failureRatePct,
    bundleItemsJson, showOnline, printCategory, publicDescription, publicDescriptionEs,
  ).run();

  const created = await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first();
  return json({ item: normalizeMarketItemRow(created) }, 201);
}

async function updateMarketItem(id, request, env, actorName = null) {
  const existing = await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Market item not found' }, 404);

  const body = await request.json().catch(() => ({}));
  const name = body.name !== undefined ? String(body.name || '').trim() : existing.name;
  if (!name) return json({ error: 'Item name cannot be empty' }, 400);

  const department = body.department !== undefined ? body.department : existing.department;
  if (!ALLOWED_MARKET_DEPARTMENTS.includes(department)) {
    return json({ error: 'Invalid department' }, 400);
  }

  const priceCents = body.price_cents !== undefined ? Number(body.price_cents) : Number(existing.price_cents);
  if (!Number.isInteger(priceCents) || priceCents < 0) {
    return json({ error: 'price_cents must be a non-negative integer' }, 400);
  }

  let bundleItemsJson = existing.bundle_items_json ?? null;
  if (body.bundle_items !== undefined) {
    const validation = await validateMarketBundleItems(env, body.bundle_items, id);
    if (!validation.ok) return json({ error: validation.error }, 400);
    bundleItemsJson = validation.bundleItems.length > 0 ? JSON.stringify(validation.bundleItems) : null;
  }

  const taxable = body.taxable !== undefined ? (body.taxable ? 1 : 0) : Number(existing.taxable);
  const emoji = body.emoji !== undefined ? (String(body.emoji || '').trim() || existing.emoji) : existing.emoji;
  const imageUrl = body.image_url !== undefined
    ? (body.image_url ? String(body.image_url).trim() || null : null)
    : (existing.image_url || null);
  const stockQty = bundleItemsJson !== null
    ? null
    : (body.stock_qty === undefined
      ? existing.stock_qty
      : (body.stock_qty === null || body.stock_qty === '' ? null : Math.max(0, Math.round(Number(body.stock_qty)))));
  const displayOrder = body.display_order !== undefined ? Math.round(Number(body.display_order) || 0) : Number(existing.display_order);
  const active = body.active !== undefined ? (body.active ? 1 : 0) : Number(existing.active);

  const materialCostCents = body.material_cost_cents !== undefined
    ? Math.max(0, Math.round(Number(body.material_cost_cents) || 0))
    : Number(existing.material_cost_cents || 0);
  const packagingCostCents = body.packaging_cost_cents !== undefined
    ? Math.max(0, Math.round(Number(body.packaging_cost_cents) || 0))
    : Number(existing.packaging_cost_cents || 0);
  const labelCostCents = body.label_cost_cents !== undefined
    ? Math.max(0, Math.round(Number(body.label_cost_cents) || 0))
    : Number(existing.label_cost_cents || 0);
  const laborMinutes = body.labor_minutes !== undefined
    ? Math.max(0, Number(body.labor_minutes) || 0)
    : Number(existing.labor_minutes || 0);
  const batchYield = body.batch_yield !== undefined
    ? Math.max(1, Math.round(Number(body.batch_yield) || 1))
    : Math.max(1, Number(existing.batch_yield || 1));
  const filamentGrams = body.filament_grams !== undefined
    ? Math.max(0, Number(body.filament_grams) || 0)
    : Number(existing.filament_grams || 0);
  const filamentCostPerKgCents = body.filament_cost_per_kg_cents === undefined
    ? (existing.filament_cost_per_kg_cents ?? null)
    : (body.filament_cost_per_kg_cents === null || body.filament_cost_per_kg_cents === ''
      ? null
      : Math.max(0, Math.round(Number(body.filament_cost_per_kg_cents) || 0)));
  const hardwareCostCents = body.hardware_cost_cents !== undefined
    ? Math.max(0, Math.round(Number(body.hardware_cost_cents) || 0))
    : Number(existing.hardware_cost_cents || 0);
  const printTimeMinutes = body.print_time_minutes !== undefined
    ? Math.max(0, Number(body.print_time_minutes) || 0)
    : Number(existing.print_time_minutes || 0);
  const partsPerPlate = body.parts_per_plate !== undefined
    ? Math.max(1, Math.round(Number(body.parts_per_plate) || 1))
    : Math.max(1, Number(existing.parts_per_plate || 1));
  const failureRatePct = body.failure_rate_pct !== undefined
    ? Math.max(0, Math.min(95, Number(body.failure_rate_pct) || 0))
    : Number(existing.failure_rate_pct ?? 5);
  const showOnline = department === '3d_prints'
    ? (body.show_online !== undefined ? (body.show_online ? 1 : 0) : Number(existing.show_online || 0))
    : 0;
  const printCategory = body.print_category !== undefined
    ? (body.print_category ? String(body.print_category).trim().slice(0, 60) || null : null)
    : (existing.print_category || null);
  const publicDescription = body.public_description !== undefined
    ? (body.public_description ? String(body.public_description).trim().slice(0, 600) || null : null)
    : (existing.public_description || null);
  const publicDescriptionEs = body.public_description_es !== undefined
    ? (body.public_description_es ? String(body.public_description_es).trim().slice(0, 600) || null : null)
    : (existing.public_description_es || null);

  await env.DB.prepare(
    `UPDATE market_items
     SET name = ?, department = ?, price_cents = ?, taxable = ?, emoji = ?, image_url = ?, stock_qty = ?, display_order = ?, active = ?,
         material_cost_cents = ?, packaging_cost_cents = ?, label_cost_cents = ?, labor_minutes = ?, batch_yield = ?,
         filament_grams = ?, filament_cost_per_kg_cents = ?, hardware_cost_cents = ?, print_time_minutes = ?, parts_per_plate = ?, failure_rate_pct = ?,
         bundle_items_json = ?, show_online = ?, print_category = ?, public_description = ?, public_description_es = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).bind(
    name, department, priceCents, taxable, emoji, imageUrl, stockQty, displayOrder, active,
    materialCostCents, packagingCostCents, labelCostCents, laborMinutes, batchYield,
    filamentGrams, filamentCostPerKgCents, hardwareCostCents, printTimeMinutes, partsPerPlate, failureRatePct,
    bundleItemsJson, showOnline, printCategory, publicDescription, publicDescriptionEs, id,
  ).run();

  const prevStockQty = existing.stock_qty == null ? null : Number(existing.stock_qty);
  const nextStockQtyNorm = stockQty == null ? null : Number(stockQty);
  if (prevStockQty !== nextStockQtyNorm) {
    const delta = (nextStockQtyNorm ?? 0) - (prevStockQty ?? 0);
    await insertMarketStockLog(env, {
      marketItemId: id,
      itemName: name,
      previousQty: prevStockQty,
      newQty: nextStockQtyNorm,
      delta,
      source: 'manual_adjust',
      refId: null,
      note: typeof body.stock_note === 'string' && body.stock_note.trim() ? body.stock_note.trim().slice(0, 200) : null,
      actor: actorName || null,
    });
  }

  const updated = await env.DB.prepare(
    `SELECT mi.*, COALESCE(NULLIF(TRIM(mi.image_url), ''), p.image_url) AS resolved_image_url
     FROM market_items mi
     LEFT JOIN products p ON p.id = mi.source_product_id
     WHERE mi.id = ?`
  ).bind(id).first();
  return json({ item: normalizeMarketItemRow({ ...updated, image_url: updated?.resolved_image_url }) });
}

async function deleteMarketItem(id, env) {
  const existing = await env.DB.prepare('SELECT id FROM market_items WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Market item not found' }, 404);
  await env.DB.prepare("UPDATE market_items SET active = 0, updated_at = datetime('now') WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

async function importMarketItemsFromMenu(request, env) {
  const body = await request.json().catch(() => ({}));
  const requested = Array.isArray(body.items) ? body.items : [];
  if (!requested.length) return json({ error: 'items array is required' }, 400);

  const imported = [];
  for (const entry of requested) {
    const productId = String(entry?.product_id || '').trim();
    if (!productId) continue;
    const prod = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(productId).first();
    if (!prod) continue;

    const id = `mkt_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const name = String(entry.name || prod.name).trim();
    const priceCents = Number.isInteger(Number(entry.price_cents)) && Number(entry.price_cents) >= 0
      ? Number(entry.price_cents)
      : Math.round(Number(prod.price || 0) * 100);
    const stockQty = entry.stock_qty === '' || entry.stock_qty == null
      ? null
      : Math.max(0, Math.round(Number(entry.stock_qty)));
    const emoji = prod.emoji || '🧁';
    const imageUrl = prod.image_url || null;

    await env.DB.prepare(
      `INSERT INTO market_items
        (id, name, department, price_cents, taxable, emoji, image_url, stock_qty, source_product_id, display_order, active,
         packaging_cost_cents, label_cost_cents, labor_minutes, batch_yield, updated_at)
       VALUES (?, ?, 'bakery', ?, 0, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, datetime('now'))`
    ).bind(
      id, name, priceCents, emoji, imageUrl, stockQty, prod.id, Number(prod.display_order) || 0,
      Math.max(0, Number(prod.packaging_cost_cents) || 0),
      Math.max(0, Number(prod.label_cost_cents) || 0),
      Math.max(0, Number(prod.labor_minutes) || 0),
      Math.max(1, Number(prod.batch_yield) || 1),
    ).run();

    const row = await env.DB.prepare('SELECT * FROM market_items WHERE id = ?').bind(id).first();
    if (row) imported.push(normalizeMarketItemRow(row));
  }

  return json({ items: imported }, 201);
}

async function getMarketSettings(env) {
  const settings = await getMarketSettingsRow(env);
  let terminalKeys = { hasLiveKey: false, hasTestKey: false, checkoutReachable: false };
  try {
    const res = await checkoutApiFetch(env, '/terminal/config');
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      if (data) {
        terminalKeys = {
          hasLiveKey: Boolean(data.hasLiveKey),
          hasTestKey: Boolean(data.hasTestKey),
          checkoutReachable: true,
        };
      }
    }
  } catch { /* fallback to unreachable */ }
  return json({ settings, terminalKeys });
}

async function updateMarketSettings(request, env) {
  const current = await getMarketSettingsRow(env);
  const body = await request.json().catch(() => ({}));

  const taxRateBps = body.tax_rate_bps !== undefined
    ? Math.max(0, Math.min(2500, Math.round(Number(body.tax_rate_bps) || 0)))
    : current.tax_rate_bps;
  const taxEnabled = body.tax_enabled !== undefined ? (body.tax_enabled ? 1 : 0) : (current.tax_enabled ? 1 : 0);
  const tippingEnabled = body.tipping_enabled !== undefined ? (body.tipping_enabled ? 1 : 0) : (current.tipping_enabled ? 1 : 0);
  const normalizedTips = normalizeTipConfig({
    tipPercentages: Array.isArray(body.tip_percentages) && body.tip_percentages.length
      ? body.tip_percentages
      : current.tip_percentages,
    tipFixedAmounts: Array.isArray(body.tip_fixed_amounts) && body.tip_fixed_amounts.length
      ? body.tip_fixed_amounts
      : current.tip_fixed_amounts,
    smartTipThresholdCents: body.smart_tip_threshold_cents !== undefined
      ? body.smart_tip_threshold_cents
      : current.smart_tip_threshold_cents,
  });
  const tipPercentagesJson = JSON.stringify(normalizedTips.tipPercentages);
  const tipFixedAmountsJson = JSON.stringify(normalizedTips.tipFixedAmounts);
  const smartTipThresholdCents = normalizedTips.smartTipThresholdCents;
  const terminalMode = ['demo', 'test', 'live'].includes(body.terminal_mode)
    ? body.terminal_mode
    : current.terminal_mode;
  const defaultReaderId = body.default_reader_id !== undefined
    ? (body.default_reader_id ? String(body.default_reader_id).trim() : null)
    : current.default_reader_id;
  const stripeLocationId = body.stripe_location_id !== undefined
    ? (body.stripe_location_id ? String(body.stripe_location_id).trim() : null)
    : current.stripe_location_id;
  const stripeTerminalConfigId = body.stripe_terminal_config_id !== undefined
    ? (body.stripe_terminal_config_id ? String(body.stripe_terminal_config_id).trim() : null)
    : current.stripe_terminal_config_id;

  await env.DB.prepare(
    `UPDATE market_settings
     SET tax_rate_bps = ?, tax_enabled = ?, tipping_enabled = ?, tip_percentages_json = ?,
         tip_fixed_amounts_json = ?, smart_tip_threshold_cents = ?, stripe_terminal_config_id = ?,
         terminal_mode = ?, default_reader_id = ?, stripe_location_id = ?, updated_at = datetime('now')
     WHERE id = 'singleton'`
  ).bind(
    taxRateBps,
    taxEnabled,
    tippingEnabled,
    tipPercentagesJson,
    tipFixedAmountsJson,
    smartTipThresholdCents,
    stripeTerminalConfigId,
    terminalMode,
    defaultReaderId,
    stripeLocationId
  ).run();

  return await getMarketSettings(env);
}

async function listMarketTerminalReaders(url, env) {
  const settings = await getMarketSettingsRow(env);
  const mode = ['demo', 'test', 'live'].includes(url.searchParams.get('mode'))
    ? url.searchParams.get('mode')
    : settings.terminal_mode;

  if (mode === 'demo') {
    return json({
      mode: 'demo',
      readers: [
        {
          id: 'tmr_demo_wisepos_e',
          label: 'Demo WisePOS E (Local Simulator)',
          device_type: 'simulated_wisepos_e',
          status: 'online',
          ip_address: 'Simulated',
        },
      ],
      locations: [],
    });
  }

  try {
    const res = await checkoutApiFetch(env, `/terminal/readers?mode=${encodeURIComponent(mode)}`);
    if (!res) {
      return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return json(data, res.status);
    return json({ mode, readers: data.readers || [], locations: data.locations || [] });
  } catch (e) {
    return json({ error: String(e?.message || e) }, 502);
  }
}

async function registerMarketTerminalReader(request, env) {
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === 'test' ? 'test' : 'live';
  const res = await checkoutApiFetch(env, '/terminal/readers', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode,
      registration_code: body.registration_code,
      label: body.label,
      location_id: body.location_id,
    }),
  });
  if (!res) {
    return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return json(data, res.status);

  if (body.set_as_default !== false && data.reader?.id) {
    await getMarketSettingsRow(env);
    await env.DB.prepare(
      `UPDATE market_settings
       SET terminal_mode = ?, default_reader_id = ?, stripe_location_id = COALESCE(?, stripe_location_id), updated_at = datetime('now')
       WHERE id = 'singleton'`
    ).bind(mode, data.reader.id, data.location_id || null).run();
  }
  return json(data, 201);
}

async function getMarketTerminalTippingStatus(url, env) {
  const settings = await getMarketSettingsRow(env);
  const mode = ['demo', 'test', 'live'].includes(url.searchParams.get('mode'))
    ? url.searchParams.get('mode')
    : settings.terminal_mode;

  if (mode === 'demo') {
    return json({
      ok: true,
      mode: 'demo',
      demo: true,
      configured: settings.tipping_enabled,
      configuration_id: null,
      location_id: settings.stripe_location_id || null,
      is_location_override: false,
      has_splashscreen: false,
      tipping_usd: settings.tipping_enabled
        ? {
            percentages: settings.tip_percentages,
            fixed_amounts: settings.tip_fixed_amounts,
            smart_tip_threshold: settings.smart_tip_threshold_cents,
          }
        : null,
    });
  }

  try {
    const qs = new URLSearchParams({ mode });
    if (settings.stripe_location_id) qs.set('location_id', settings.stripe_location_id);
    const res = await checkoutApiFetch(env, `/terminal/tipping-config?${qs.toString()}`);
    if (!res) {
      return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return json(data, res.status);
    return json(data);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 502);
  }
}

async function syncMarketTerminalTipping(request, env) {
  const settings = await getMarketSettingsRow(env);
  const body = await request.json().catch(() => ({}));
  const mode = ['demo', 'test', 'live'].includes(body.mode) ? body.mode : settings.terminal_mode;

  const tippingEnabled = body.tipping_enabled !== undefined ? Boolean(body.tipping_enabled) : settings.tipping_enabled;
  const normalizedTips = normalizeTipConfig({
    tipPercentages: body.tip_percentages ?? settings.tip_percentages,
    tipFixedAmounts: body.tip_fixed_amounts ?? settings.tip_fixed_amounts,
    smartTipThresholdCents: body.smart_tip_threshold_cents ?? settings.smart_tip_threshold_cents,
  });

  if (mode === 'demo') {
    return json({
      ok: true,
      mode: 'demo',
      synced: false,
      configured: tippingEnabled,
      note: 'Demo simulator uses local tipping setting directly.',
    });
  }

  try {
    const res = await checkoutApiFetch(env, '/terminal/tipping-config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        location_id: body.location_id || settings.stripe_location_id || undefined,
        tipping_enabled: tippingEnabled,
        tip_percentages: normalizedTips.tipPercentages,
        tip_fixed_amounts: normalizedTips.tipFixedAmounts,
        smart_tip_threshold_cents: normalizedTips.smartTipThresholdCents,
      }),
    });
    if (!res) {
      return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return json(data, res.status);

    await env.DB.prepare(
      `UPDATE market_settings
       SET stripe_terminal_config_id = COALESCE(?, stripe_terminal_config_id),
           stripe_location_id = COALESCE(?, stripe_location_id),
           updated_at = datetime('now')
       WHERE id = 'singleton'`
    ).bind(data.configuration_id || null, data.location_id || null).run();

    return json(data);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 502);
  }
}

async function decrementMarketStockForSale(env, items, { saleNumber = null, actorName = null } = {}) {
  const itemIds = Array.from(
    new Set(
      (items || [])
        .filter((item) => item && item.itemId && !item.isCustom)
        .map((item) => String(item.itemId))
    )
  );
  if (itemIds.length === 0) return;

  const placeholders = itemIds.map(() => '?').join(', ');
  const { results } = await env.DB.prepare(
    `SELECT id, bundle_items_json FROM market_items WHERE id IN (${placeholders})`
  ).bind(...itemIds).all();

  const byId = new Map((results || []).map((row) => [row.id, row]));
  const deductions = expandMarketStockDeductions(items, byId);

  for (const { itemId, qty } of deductions) {
    if (qty <= 0) continue;
    const row = await env.DB.prepare(
      'SELECT id, name, stock_qty FROM market_items WHERE id = ? AND stock_qty IS NOT NULL'
    ).bind(itemId).first();
    if (!row) continue;
    const prevQty = Number(row.stock_qty);
    const nextQty = Math.max(0, prevQty - qty);
    await env.DB.prepare(
      `UPDATE market_items
       SET stock_qty = ?, updated_at = datetime('now')
       WHERE id = ? AND stock_qty IS NOT NULL`
    ).bind(nextQty, itemId).run();

    await insertMarketStockLog(env, {
      marketItemId: itemId,
      itemName: row.name,
      previousQty: prevQty,
      newQty: nextQty,
      delta: nextQty - prevQty,
      source: 'sale',
      refId: saleNumber || null,
      note: saleNumber ? `POS sale ${saleNumber}` : 'POS sale',
      actor: actorName || null,
    });
  }
}

async function restoreMarketStockForSale(env, items, { saleNumber = null, actorName = null } = {}) {
  const itemIds = Array.from(
    new Set(
      (items || [])
        .filter((item) => item && item.itemId && !item.isCustom)
        .map((item) => String(item.itemId))
    )
  );
  if (itemIds.length === 0) return;

  const placeholders = itemIds.map(() => '?').join(', ');
  const { results } = await env.DB.prepare(
    `SELECT id, bundle_items_json FROM market_items WHERE id IN (${placeholders})`
  ).bind(...itemIds).all();

  const byId = new Map((results || []).map((row) => [row.id, row]));
  const additions = expandMarketStockDeductions(items, byId);

  for (const { itemId, qty } of additions) {
    if (qty <= 0) continue;
    const row = await env.DB.prepare(
      'SELECT id, name, stock_qty FROM market_items WHERE id = ? AND stock_qty IS NOT NULL'
    ).bind(itemId).first();
    if (!row) continue;
    const prevQty = Number(row.stock_qty);
    const nextQty = prevQty + qty;
    await env.DB.prepare(
      `UPDATE market_items
       SET stock_qty = ?, updated_at = datetime('now')
       WHERE id = ? AND stock_qty IS NOT NULL`
    ).bind(nextQty, itemId).run();

    await insertMarketStockLog(env, {
      marketItemId: itemId,
      itemName: row.name,
      previousQty: prevQty,
      newQty: nextQty,
      delta: qty,
      source: 'void_restore',
      refId: saleNumber || null,
      note: saleNumber ? `Voided sale ${saleNumber}` : 'Voided sale',
      actor: actorName || null,
    });
  }
}

async function sendMarketSaleReceiptEmail(sale, email, env, isLocal = false) {
  const cleanEmail = String(email || '').trim();
  if (!cleanEmail) return { ok: false, error: 'Email address is required' };
  if (!env.RESEND_API_KEY) {
    if (isLocal) {
      return { ok: true, simulated: true };
    }
    return { ok: false, error: 'Email service (RESEND_API_KEY) is not configured' };
  }

  const normalized = normalizeMarketSaleRow(sale);
  const html = buildMarketReceiptHtml(normalized);
  const text = buildMarketReceiptText(normalized);
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM || 'orders@muy-rico.com',
      to: [cleanEmail],
      subject: `Muy Rico Market Receipt — ${normalized.sale_number}`,
      text,
      html,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error('Resend market receipt failed:', res.status, errText);
    return { ok: false, error: 'Failed to send email receipt' };
  }
  const data = await res.json().catch(() => ({}));
  return { ok: true, messageId: data.id || null };
}

async function finalizeMarketSalePaid(
  env,
  ctx,
  saleId,
  { tipCents, settledCents, subMethod, paymentIntentId } = {},
  isLocal = false
) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return { notFound: true };

  const basePreTip = Number(sale.subtotal_cents) + Number(sale.tax_cents);
  const finalTip = tipCents != null && Number.isFinite(Number(tipCents))
    ? Math.max(0, Math.round(Number(tipCents)))
    : Number(sale.tip_cents || 0);
  const finalTotal = settledCents != null && Number.isFinite(Number(settledCents)) && Number(settledCents) > 0
    ? Math.round(Number(settledCents))
    : basePreTip + finalTip;

  // Atomic pending -> paid guard ensures stock decrement and receipt emails run at most once.
  const upd = await env.DB.prepare(
    `UPDATE market_sales
     SET payment_status = 'paid',
         tip_cents = ?,
         total_cents = ?,
         payment_sub_method = COALESCE(?, payment_sub_method),
         stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id)
     WHERE id = ? AND payment_status = 'pending'`
  ).bind(finalTip, finalTotal, subMethod || null, paymentIntentId || null, saleId).run();

  const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if ((upd.meta?.changes || 0) === 1 && updated) {
    const normalized = normalizeMarketSaleRow(updated);
    await decrementMarketStockForSale(env, normalized.items, {
      saleNumber: normalized.sale_number,
      actorName: normalized.actor || null,
    });
    if (normalized.customer_email) {
      const emailWork = (async () => {
        const sent = await sendMarketSaleReceiptEmail(normalized, normalized.customer_email, env, isLocal);
        if (sent.ok) {
          await env.DB.prepare("UPDATE market_sales SET receipt_sent_at = datetime('now') WHERE id = ?")
            .bind(saleId).run();
        }
      })();
      if (ctx) ctx.waitUntil(emailWork);
      else await emailWork;
    }
  }
  const finalRow = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  return { sale: normalizeMarketSaleRow(finalRow) };
}

async function createMarketSale(request, env, ctx, actorName, isLocal) {
  const body = await request.json().catch(() => ({}));
  const method = body.payment_method;
  if (!ALLOWED_MARKET_METHODS.includes(method)) {
    return json({ error: `Invalid payment_method. Must be one of: ${ALLOWED_MARKET_METHODS.join(', ')}` }, 400);
  }

  const settings = await getMarketSettingsRow(env);
  let totals;
  try {
    totals = computeMarketTotals(body.items, settings, body.tip_cents || 0);
  } catch (err) {
    return json({ error: String(err?.message || err) }, 400);
  }

  const saleDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.sale_date || ''))
    ? String(body.sale_date)
    : new Date().toISOString().slice(0, 10);

  const countRow = await env.DB.prepare('SELECT COUNT(*) AS cnt FROM market_sales WHERE sale_date = ?')
    .bind(saleDate).first();
  const seq = Number(countRow?.cnt || 0) + 1;
  const saleNumber = `MKT-${saleDate.replace(/-/g, '')}-${String(seq).padStart(3, '0')}`;

  const cashTenderedCents = method === 'cash' && body.cash_tendered_cents != null
    ? Math.max(0, Math.round(Number(body.cash_tendered_cents)))
    : null;
  const cashChangeCents = method === 'cash' && cashTenderedCents != null
    ? Math.max(0, cashTenderedCents - totals.totalCents)
    : null;

  const customerEmail = body.customer_email ? String(body.customer_email).trim() : null;
  const notes = body.notes ? String(body.notes).trim() : null;

  if (method !== 'stripe_terminal') {
    const ins = await env.DB.prepare(
      `INSERT INTO market_sales
        (sale_number, sale_date, items_json, bakery_subtotal_cents, prints_subtotal_cents,
         subtotal_cents, tax_rate_bps, tax_cents, tip_cents, total_cents,
         payment_method, cash_tendered_cents, cash_change_cents, payment_status,
         terminal_mode, customer_email, notes, actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', 'live', ?, ?, ?)`
    ).bind(
      saleNumber,
      saleDate,
      JSON.stringify(totals.items),
      totals.bakerySubtotalCents,
      totals.printsSubtotalCents,
      totals.subtotalCents,
      totals.taxRateBps,
      totals.taxCents,
      totals.tipCents,
      totals.totalCents,
      method,
      cashTenderedCents,
      cashChangeCents,
      customerEmail,
      notes,
      actorName
    ).run();

    const saleId = ins.meta?.last_row_id;
    await decrementMarketStockForSale(env, totals.items, { saleNumber, actorName });
    let sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
    if (customerEmail && sale) {
      const emailWork = (async () => {
        const sent = await sendMarketSaleReceiptEmail(sale, customerEmail, env, isLocal);
        if (sent.ok) {
          await env.DB.prepare("UPDATE market_sales SET receipt_sent_at = datetime('now') WHERE id = ?")
            .bind(saleId).run();
        }
      })();
      if (ctx) ctx.waitUntil(emailWork);
      else await emailWork;
      sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
    }
    return json({ sale: normalizeMarketSaleRow(sale) }, 201);
  }

  // WisePOS E / PocketVendor Tap to Pay checkout
  const terminalMode = settings.terminal_mode;
  const isPocketVendor = body.terminal_provider === 'pocketvendor';
  if (totals.preTipTotalCents < 50) {
    return json({ error: 'Stripe card payments require a total of at least $0.50' }, 400);
  }

  if (isPocketVendor) {
    const pvMode = terminalMode === 'demo' ? 'demo' : 'live';
    const ins = await env.DB.prepare(
      `INSERT INTO market_sales
        (sale_number, sale_date, items_json, bakery_subtotal_cents, prints_subtotal_cents,
         subtotal_cents, tax_rate_bps, tax_cents, tip_cents, total_cents,
         payment_method, payment_status, stripe_reader_id, terminal_mode, customer_email, notes, actor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'stripe_terminal', 'pending', 'pocketvendor_iphone', ?, ?, ?, ?)`
    ).bind(
      saleNumber,
      saleDate,
      JSON.stringify(totals.items),
      totals.bakerySubtotalCents,
      totals.printsSubtotalCents,
      totals.subtotalCents,
      totals.taxRateBps,
      totals.taxCents,
      totals.preTipTotalCents,
      pvMode,
      customerEmail,
      notes,
      actorName
    ).run();

    const saleId = ins.meta?.last_row_id;
    if (pvMode === 'demo') {
      const demoPi = `pi_demo_pv_${saleId}_${Date.now().toString(36)}`;
      await env.DB.prepare('UPDATE market_sales SET stripe_payment_intent_id = ? WHERE id = ?')
        .bind(demoPi, saleId).run();
    }
    const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
    return json({ sale: normalizeMarketSaleRow(sale), status: 'awaiting_pocketvendor' }, 201);
  }

  const readerId = terminalMode === 'demo'
    ? (body.reader_id || 'tmr_demo_wisepos_e')
    : String(body.reader_id || settings.default_reader_id || '').trim();

  if (terminalMode !== 'demo' && !readerId) {
    return json({ error: 'No WisePOS E reader selected. Register or select a reader in Settings.' }, 400);
  }

  const ins = await env.DB.prepare(
    `INSERT INTO market_sales
      (sale_number, sale_date, items_json, bakery_subtotal_cents, prints_subtotal_cents,
       subtotal_cents, tax_rate_bps, tax_cents, tip_cents, total_cents,
       payment_method, payment_status, stripe_reader_id, terminal_mode, customer_email, notes, actor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'stripe_terminal', 'pending', ?, ?, ?, ?, ?)`
  ).bind(
    saleNumber,
    saleDate,
    JSON.stringify(totals.items),
    totals.bakerySubtotalCents,
    totals.printsSubtotalCents,
    totals.subtotalCents,
    totals.taxRateBps,
    totals.taxCents,
    totals.preTipTotalCents,
    readerId,
    terminalMode,
    customerEmail,
    notes,
    actorName
  ).run();

  const saleId = ins.meta?.last_row_id;

  if (terminalMode === 'demo') {
    const demoPi = `pi_demo_${saleId}_${Date.now().toString(36)}`;
    await env.DB.prepare('UPDATE market_sales SET stripe_payment_intent_id = ? WHERE id = ?')
      .bind(demoPi, saleId).run();
    const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
    return json({ sale: normalizeMarketSaleRow(sale), status: 'in_progress' }, 201);
  }

  const procRes = await checkoutApiFetch(env, '/terminal/process-payment', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: terminalMode,
      reader_id: readerId,
      amount_cents: totals.preTipTotalCents,
      sale_id: saleId,
      sale_number: saleNumber,
      tipping_enabled: settings.tipping_enabled,
    }),
  });
  if (!procRes) {
    await env.DB.prepare("UPDATE market_sales SET payment_status = 'failed' WHERE id = ?").bind(saleId).run();
    return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
  }
  const procData = await procRes.json().catch(() => ({}));
  if (!procRes.ok) {
    await env.DB.prepare("UPDATE market_sales SET payment_status = 'failed' WHERE id = ?").bind(saleId).run();
    return json({ error: procData.error || 'Failed to send payment to WisePOS E' }, procRes.status);
  }

  await env.DB.prepare('UPDATE market_sales SET stripe_payment_intent_id = ? WHERE id = ?')
    .bind(procData.payment_intent_id, saleId).run();
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  return json({ sale: normalizeMarketSaleRow(sale), status: procData.reader_status || 'in_progress' }, 201);
}

async function getMarketTerminalStatus(saleId, url, env, ctx, isLocal) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return json({ error: 'Market sale not found' }, 404);

  if (sale.payment_status !== 'pending') {
    return json({ status: sale.payment_status, sale: normalizeMarketSaleRow(sale) });
  }
  if (sale.terminal_mode === 'demo') {
    return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
  }

  const isPocketVendor = sale.stripe_reader_id === 'pocketvendor_iphone';
  const lookupPiId = (url?.searchParams?.get('payment_intent_id') || sale.stripe_payment_intent_id || '').trim();
  const lookupChargeId = (url?.searchParams?.get('charge_id') || '').trim();

  if (isPocketVendor) {
    if (!lookupPiId && !lookupChargeId) {
      // Waiting on PocketVendor app callback or Stripe webhook to report completion.
      return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
    }
    const qs = new URLSearchParams({ mode: 'live' });
    if (lookupPiId) qs.set('payment_intent_id', lookupPiId);
    if (lookupChargeId) qs.set('charge_id', lookupChargeId);
    const res = await checkoutApiFetch(env, `/terminal/payment-status?${qs.toString()}`);
    if (!res || !res.ok) {
      return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
    }
    const data = await res.json().catch(() => ({}));
    if (data.pi_status === 'succeeded') {
      const finalized = await finalizeMarketSalePaid(
        env,
        ctx,
        saleId,
        {
          tipCents: data.tip_cents,
          settledCents: data.settled_cents,
          subMethod: data.sub_method,
          paymentIntentId: data.payment_intent_id || lookupPiId || lookupChargeId || null,
        },
        isLocal
      );
      return json({ status: 'paid', sale: finalized.sale });
    }
    if (data.pi_status === 'canceled') {
      await env.DB.prepare("UPDATE market_sales SET payment_status = 'cancelled' WHERE id = ? AND payment_status = 'pending'")
        .bind(saleId).run();
      const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
      return json({ status: 'cancelled', sale: normalizeMarketSaleRow(updated) });
    }
    return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
  }

  if (!sale.stripe_payment_intent_id) {
    return json({ status: 'failed', reader_failure_message: 'Missing PaymentIntent', sale: normalizeMarketSaleRow(sale) });
  }

  const qs = new URLSearchParams({
    mode: sale.terminal_mode === 'test' ? 'test' : 'live',
    payment_intent_id: sale.stripe_payment_intent_id,
    reader_id: sale.stripe_reader_id || '',
  });
  const res = await checkoutApiFetch(env, `/terminal/payment-status?${qs.toString()}`);
  if (!res || !res.ok) {
    return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
  }
  const data = await res.json().catch(() => ({}));

  if (data.pi_status === 'succeeded') {
    const finalized = await finalizeMarketSalePaid(
      env,
      ctx,
      saleId,
      { tipCents: data.tip_cents, settledCents: data.settled_cents, subMethod: data.sub_method },
      isLocal
    );
    return json({ status: 'paid', sale: finalized.sale });
  }

  if (data.reader_action_status === 'failed' || data.pi_status === 'canceled') {
    const nextStatus = data.pi_status === 'canceled' ? 'cancelled' : 'failed';
    await env.DB.prepare('UPDATE market_sales SET payment_status = ? WHERE id = ? AND payment_status = ?')
      .bind(nextStatus, saleId, 'pending').run();
    const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
    return json({
      status: nextStatus,
      reader_failure_message: data.reader_failure_message || 'Card payment was not completed',
      sale: normalizeMarketSaleRow(updated),
    });
  }

  return json({ status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
}

async function simulateMarketTap(saleId, request, env, ctx, isLocal) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return json({ error: 'Market sale not found' }, 404);
  if (sale.payment_status !== 'pending') {
    return json({ error: `Sale is already ${sale.payment_status}` }, 409);
  }
  if (sale.terminal_mode === 'live') {
    return json({ error: 'Cannot simulate card taps in live mode' }, 400);
  }

  const body = await request.json().catch(() => ({}));
  const tipCents = Math.max(0, Math.round(Number(body.tip_cents) || 0));
  const decline = Boolean(body.decline);

  if (sale.terminal_mode === 'demo') {
    if (decline) {
      await env.DB.prepare("UPDATE market_sales SET payment_status = 'failed' WHERE id = ? AND payment_status = 'pending'")
        .bind(saleId).run();
      const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
      return json({ status: 'failed', reader_failure_message: 'Card declined (Demo Simulator)', sale: normalizeMarketSaleRow(updated) });
    }
    const basePreTip = Number(sale.subtotal_cents) + Number(sale.tax_cents);
    const subMethod = JSON.stringify({
      type: 'card_present',
      brand: 'visa',
      funding: 'credit',
      last4: '4242',
      read_method: 'contactless_emv',
    });
    const finalized = await finalizeMarketSalePaid(
      env,
      ctx,
      saleId,
      { tipCents, settledCents: basePreTip + tipCents, subMethod },
      isLocal
    );
    return json({ status: 'paid', sale: finalized.sale });
  }

  // Test mode: ask Stripe test_helpers endpoint to tap on the simulated WisePOS E
  const res = await checkoutApiFetch(env, '/terminal/simulate-present', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      mode: 'test',
      reader_id: sale.stripe_reader_id,
      amount_tip: tipCents,
      decline,
    }),
  });
  if (!res) {
    return json({ error: 'Checkout worker service is not reachable in this environment' }, 503);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) return json(data, res.status);
  return json({ ok: true, status: 'in_progress', sale: normalizeMarketSaleRow(sale) });
}

async function cancelMarketTerminalSale(saleId, env) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return json({ error: 'Market sale not found' }, 404);

  if (
    sale.terminal_mode !== 'demo' &&
    sale.stripe_reader_id &&
    sale.stripe_reader_id !== 'pocketvendor_iphone'
  ) {
    await checkoutApiFetch(env, '/terminal/cancel-action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode: sale.terminal_mode === 'test' ? 'test' : 'live',
        reader_id: sale.stripe_reader_id,
        payment_intent_id: sale.stripe_payment_intent_id,
      }),
    }).catch(() => {});
  }

  await env.DB.prepare("UPDATE market_sales SET payment_status = 'cancelled' WHERE id = ? AND payment_status = 'pending'")
    .bind(saleId).run();
  const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  return json({ ok: true, sale: normalizeMarketSaleRow(updated) });
}

async function voidMarketSale(saleId, request, env, actorName) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return json({ error: 'Market sale not found' }, 404);
  if (sale.payment_status !== 'paid') {
    return json({ error: 'Only paid sales can be voided.' }, 409);
  }

  const body = await request.json().catch(() => ({}));
  const cleanReason = typeof body?.reason === 'string' ? body.reason.trim().slice(0, 120) : '';
  const voidTag = `Voided${actorName ? ` by ${actorName}` : ''}${cleanReason ? `: ${cleanReason}` : ''}`;

  const res = await env.DB.prepare(
    `UPDATE market_sales
     SET payment_status = 'voided',
         notes = CASE WHEN notes IS NULL OR notes = '' THEN ? ELSE notes || ' · ' || ? END
     WHERE id = ? AND payment_status = 'paid'`
  ).bind(voidTag, voidTag, saleId).run();

  if ((res.meta?.changes || 0) !== 1) {
    return json({ error: 'Sale was already voided or updated.' }, 409);
  }

  const normalized = normalizeMarketSaleRow(sale);
  await restoreMarketStockForSale(env, normalized.items, {
    saleNumber: normalized.sale_number,
    actorName: actorName || null,
  });

  const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  return json({ ok: true, stock_restored: true, sale: normalizeMarketSaleRow(updated) });
}

async function handleMarketStripePaidWebhook(saleId, request, env, ctx, isLocal) {
  if (!hasValidWebhookSecret(request, env)) {
    return json({ error: 'Forbidden — invalid webhook secret' }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const result = await finalizeMarketSalePaid(
    env,
    ctx,
    saleId,
    {
      tipCents: body.tip_cents,
      settledCents: body.settled_cents,
      subMethod: body.sub_method,
      paymentIntentId: body.payment_intent_id || null,
    },
    isLocal
  );
  if (result.notFound) return json({ error: 'Not found' }, 404);
  return json({ ok: true, sale: result.sale });
}

async function sendMarketReceiptEndpoint(saleId, request, env, isLocal) {
  const sale = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  if (!sale) return json({ error: 'Market sale not found' }, 404);

  const body = await request.json().catch(() => ({}));
  const email = String(body.email || sale.customer_email || '').trim();
  if (!email || !email.includes('@')) {
    return json({ error: 'Valid customer email is required' }, 400);
  }

  const sent = await sendMarketSaleReceiptEmail(sale, email, env, isLocal);
  if (!sent.ok) {
    return json({ error: sent.error || 'Failed to send email receipt' }, 500);
  }

  await env.DB.prepare(
    "UPDATE market_sales SET customer_email = ?, receipt_sent_at = datetime('now') WHERE id = ?"
  ).bind(email, saleId).run();

  const updated = await env.DB.prepare('SELECT * FROM market_sales WHERE id = ?').bind(saleId).first();
  return json({ ok: true, simulated: Boolean(sent.simulated), sale: normalizeMarketSaleRow(updated) });
}

async function listMarketSales(url, env) {
  const dateParam = url.searchParams.get('date');
  const includeTest = url.searchParams.get('include_test') === '1';
  const fetchAll = url.searchParams.get('all') === '1';

  let rows;
  if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
    const res = await env.DB.prepare(
      'SELECT * FROM market_sales WHERE sale_date = ? ORDER BY created_at DESC, id DESC LIMIT 500'
    ).bind(dateParam).all();
    rows = res.results || [];
  } else if (fetchAll) {
    const res = await env.DB.prepare(
      'SELECT * FROM market_sales ORDER BY created_at DESC, id DESC LIMIT 1000'
    ).all();
    rows = res.results || [];
  } else {
    const res = await env.DB.prepare(
      'SELECT * FROM market_sales ORDER BY created_at DESC, id DESC LIMIT 200'
    ).all();
    rows = res.results || [];
  }

  const normalized = rows.map(normalizeMarketSaleRow);
  const summary = summarizeMarketDay(rows, { includeTest });
  return json({ sales: normalized, summary });
}

async function clearMarketTestSales(env) {
  const res = await env.DB.prepare("DELETE FROM market_sales WHERE terminal_mode IN ('demo', 'test')").run();
  return json({ ok: true, deleted: res.meta?.changes || 0 });
}

// ─── Costing Settings & Market Day Expenses ──────────────────────────────────

async function getCostingSettingsRow(env) {
  await env.DB.prepare(
    "INSERT OR IGNORE INTO costing_settings (id) VALUES ('singleton')"
  ).run();
  const row = await env.DB.prepare("SELECT * FROM costing_settings WHERE id = 'singleton'").first();
  return {
    bakery_labor_rate_cents: Number(row?.bakery_labor_rate_cents ?? 2000),
    print_labor_rate_cents: Number(row?.print_labor_rate_cents ?? 2000),
    printer_hourly_rate_cents: Number(row?.printer_hourly_rate_cents ?? 150),
    filament_cost_per_kg_cents: Number(row?.filament_cost_per_kg_cents ?? 2000),
    card_fee_bps: Number(row?.card_fee_bps ?? 290),
    card_fee_fixed_cents: Number(row?.card_fee_fixed_cents ?? 30),
    target_margin_keep_pct: Number(row?.target_margin_keep_pct ?? 50),
    target_margin_review_pct: Number(row?.target_margin_review_pct ?? 30),
    updated_at: row?.updated_at || null,
  };
}

async function getCostingSettings(env) {
  const settings = await getCostingSettingsRow(env);
  return json({ settings }, 200);
}

async function updateCostingSettings(request, env) {
  const current = await getCostingSettingsRow(env);
  const body = await request.json().catch(() => ({}));

  const clampInt = (v, fallback, min = 0, max = 1000000) => {
    if (v === undefined) return fallback;
    const n = Math.round(Number(v));
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  };

  const next = {
    bakery_labor_rate_cents: clampInt(body.bakery_labor_rate_cents, current.bakery_labor_rate_cents),
    print_labor_rate_cents: clampInt(body.print_labor_rate_cents, current.print_labor_rate_cents),
    printer_hourly_rate_cents: clampInt(body.printer_hourly_rate_cents, current.printer_hourly_rate_cents),
    filament_cost_per_kg_cents: clampInt(body.filament_cost_per_kg_cents, current.filament_cost_per_kg_cents),
    card_fee_bps: clampInt(body.card_fee_bps, current.card_fee_bps, 0, 2500),
    card_fee_fixed_cents: clampInt(body.card_fee_fixed_cents, current.card_fee_fixed_cents, 0, 5000),
    target_margin_keep_pct: clampInt(body.target_margin_keep_pct, current.target_margin_keep_pct, 1, 95),
    target_margin_review_pct: clampInt(body.target_margin_review_pct, current.target_margin_review_pct, 0, 90),
  };

  await env.DB.prepare(
    `UPDATE costing_settings
     SET bakery_labor_rate_cents = ?, print_labor_rate_cents = ?, printer_hourly_rate_cents = ?,
         filament_cost_per_kg_cents = ?, card_fee_bps = ?, card_fee_fixed_cents = ?,
         target_margin_keep_pct = ?, target_margin_review_pct = ?, updated_at = datetime('now')
     WHERE id = 'singleton'`
  ).bind(
    next.bakery_labor_rate_cents,
    next.print_labor_rate_cents,
    next.printer_hourly_rate_cents,
    next.filament_cost_per_kg_cents,
    next.card_fee_bps,
    next.card_fee_fixed_cents,
    next.target_margin_keep_pct,
    next.target_margin_review_pct,
  ).run();

  const updated = await getCostingSettingsRow(env);
  return json({ ok: true, settings: updated }, 200);
}

async function listMarketExpenses(url, env) {
  const dateParam = url.searchParams.get('date');
  if (dateParam) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      return json({ error: 'Invalid date format (YYYY-MM-DD expected)' }, 400);
    }
    const row = await env.DB.prepare('SELECT * FROM market_day_expenses WHERE sale_date = ?').bind(dateParam).first();
    return json({ expense: row || null }, 200);
  }
  const { results } = await env.DB.prepare(
    'SELECT * FROM market_day_expenses ORDER BY sale_date DESC LIMIT 200'
  ).all();
  return json({ expenses: results || [] }, 200);
}

async function upsertMarketExpense(saleDate, request, env) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(saleDate)) {
    return json({ error: 'Invalid date format (YYYY-MM-DD expected)' }, 400);
  }
  const body = await request.json().catch(() => ({}));
  const cleanCents = (v) => Math.max(0, Math.round(Number(v) || 0));
  const boothFeeCents = cleanCents(body.booth_fee_cents);
  const travelCostCents = cleanCents(body.travel_cost_cents);
  const bakeryWasteCents = cleanCents(body.bakery_waste_cents);
  const otherExpenseCents = cleanCents(body.other_expense_cents);
  const notes = body.notes != null && String(body.notes).trim() ? String(body.notes).trim() : null;

  await env.DB.prepare(
    `INSERT INTO market_day_expenses
      (sale_date, booth_fee_cents, travel_cost_cents, bakery_waste_cents, other_expense_cents, notes, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(sale_date) DO UPDATE SET
       booth_fee_cents = excluded.booth_fee_cents,
       travel_cost_cents = excluded.travel_cost_cents,
       bakery_waste_cents = excluded.bakery_waste_cents,
       other_expense_cents = excluded.other_expense_cents,
       notes = excluded.notes,
       updated_at = datetime('now')`
  ).bind(saleDate, boothFeeCents, travelCostCents, bakeryWasteCents, otherExpenseCents, notes).run();

  const saved = await env.DB.prepare('SELECT * FROM market_day_expenses WHERE sale_date = ?').bind(saleDate).first();
  return json({ ok: true, expense: saved }, 200);
}

// ─── Coqui Prints Storefront & Custom Print Requests ─────────────────────────
async function listPublicPrints(env) {
  const { results } = await env.DB.prepare(
    `SELECT id, name, department, price_cents, emoji, image_url, stock_qty, display_order,
            bundle_items_json, show_online, print_category, public_description, public_description_es
     FROM market_items
     WHERE active = 1 AND department = '3d_prints'
     ORDER BY display_order ASC, created_at ASC`
  ).all();

  const rows = results || [];
  const allById = new Map(rows.map((r) => [r.id, r]));
  const items = rows
    .filter((r) => Boolean(Number(r.show_online)))
    .map((r) => normalizePublicPrintItem(r, allById))
    .filter(Boolean);

  const categories = Array.from(new Set(items.map((i) => i.category).filter(Boolean)));
  return json({ items, categories }, 200);
}

async function uploadPrintRequestImage(request, env) {
  try {
    const form = await request.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') {
      return json({ error: 'No file provided' }, 400);
    }
    if (!ALLOWED_IMG.includes(file.type)) {
      return json({ error: 'Only JPG, PNG, or WEBP images allowed' }, 400);
    }
    if (file.size > MAX_IMG_BYTES) {
      return json({ error: 'Image must be 5MB or smaller' }, 400);
    }
    const ext = (file.type.split('/')[1] || 'bin').replace('jpeg', 'jpg');
    const key = `prints-requests/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    await env.IMAGES_BUCKET.put(key, file.stream(), {
      httpMetadata: { contentType: file.type },
    });
    const url = `https://pub-${env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af'}.r2.dev/${key}`;
    return json({ url }, 200);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
}

async function createPrintRequest(request, env, ctx) {
  const body = await request.json().catch(() => null);
  const parsed = validatePrintRequestPayload(body);
  if (!parsed.ok) {
    return json({ error: parsed.error }, 400);
  }
  const d = parsed.data;
  const selectedJson = d.selected_items.length ? JSON.stringify(d.selected_items) : null;

  const result = await env.DB.prepare(
    `INSERT INTO print_requests
      (request_type, customer_name, email, phone, language, selected_items_json,
       custom_description, color_preferences, quantity, fulfillment, desired_date,
       budget, reference_image_url, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new')`
  ).bind(
    d.request_type,
    d.customer_name,
    d.email,
    d.phone,
    d.language,
    selectedJson,
    d.custom_description,
    d.color_preferences,
    d.quantity,
    d.fulfillment,
    d.desired_date,
    d.budget,
    d.reference_image_url,
  ).run();

  const requestId = result.meta.last_row_id;
  ctx.waitUntil(notifyPrintRequestCreated(env, d, requestId));
  ctx.waitUntil(sendPrintRequestAckEmail(env, d, requestId));

  return json({ ok: true, id: requestId }, 201);
}

async function listPrintRequests(env, url) {
  const statusFilter = url.searchParams.get('status');
  const hasFilter = statusFilter && ALLOWED_PRINT_REQUEST_STATUSES.includes(statusFilter);
  const sql = hasFilter
    ? 'SELECT * FROM print_requests WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT 250'
    : 'SELECT * FROM print_requests ORDER BY created_at DESC, id DESC LIMIT 250';
  const stmt = hasFilter ? env.DB.prepare(sql).bind(statusFilter) : env.DB.prepare(sql);
  const [{ results }, countRow] = await Promise.all([
    stmt.all(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM print_requests WHERE status = 'new'").first(),
  ]);
  return json({
    requests: (results || []).map(normalizePrintRequestRow),
    new_count: Number(countRow?.cnt) || 0,
  }, 200);
}

async function updatePrintRequest(id, request, env) {
  const existing = await env.DB.prepare('SELECT * FROM print_requests WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Print request not found' }, 404);

  const body = await request.json().catch(() => ({}));
  const status = body.status !== undefined ? String(body.status).trim() : existing.status;
  if (!ALLOWED_PRINT_REQUEST_STATUSES.includes(status)) {
    return json({ error: 'Invalid status' }, 400);
  }

  let quotedPriceCents = existing.quoted_price_cents ?? null;
  if (body.quoted_price_cents !== undefined) {
    if (body.quoted_price_cents === null || body.quoted_price_cents === '') {
      quotedPriceCents = null;
    } else {
      const n = Number(body.quoted_price_cents);
      if (!Number.isInteger(n) || n < 0) {
        return json({ error: 'quoted_price_cents must be a non-negative integer or null' }, 400);
      }
      quotedPriceCents = n;
    }
  }

  const adminNotes = body.admin_notes !== undefined
    ? (body.admin_notes ? String(body.admin_notes).trim().slice(0, 2000) || null : null)
    : (existing.admin_notes || null);

  await env.DB.prepare(
    `UPDATE print_requests
     SET status = ?, quoted_price_cents = ?, admin_notes = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).bind(status, quotedPriceCents, adminNotes, id).run();

  const updated = await env.DB.prepare('SELECT * FROM print_requests WHERE id = ?').bind(id).first();
  return json({ request: normalizePrintRequestRow(updated) }, 200);
}

async function deletePrintRequest(id, env) {
  const r = await env.DB.prepare('DELETE FROM print_requests WHERE id = ?').bind(id).run();
  if (!r.meta?.changes) return json({ error: 'Print request not found' }, 404);
  return json({ ok: true }, 200);
}

async function notifyPrintRequestCreated(env, data, id) {
  const typeLabel = data.request_type === 'cake_topper'
    ? 'Cake Topper'
    : data.request_type === 'catalog'
      ? 'Catalog Inquiry'
      : 'Custom 3D Print';
  const itemsText = (data.selected_items || [])
    .map((it) => `${it.qty}× ${it.name}`)
    .join(', ');

  const msg = [
    `🐸 Coqui Prints Request #${id} (${typeLabel})`,
    `👤 ${data.customer_name}`,
    `📧 ${data.email}` + (data.phone ? ` · ${data.phone}` : ''),
    itemsText ? `🛒 ${itemsText}` : '',
    data.color_preferences ? `🎨 Colors: ${data.color_preferences}` : '',
    `📦 ${data.fulfillment} · Qty ${data.quantity}`,
    data.desired_date ? `📅 Needed by: ${data.desired_date}` : '',
    data.custom_description ? `💬 "${data.custom_description.slice(0, 140)}"` : '',
  ].filter(Boolean).join('\n');

  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    notifyTelegram(env, msg);
  }
  if (env.EMAIL_RECIPIENT && env.RESEND_API_KEY) {
    const html = `<div style="font-family: sans-serif; max-width: 520px; padding: 16px; color: #243B30;">
  <h2 style="color: #1E4636; margin: 0 0 12px;">🐸 New Coqui Prints Request #${id}</h2>
  <table style="width: 100%; border-collapse: collapse;">
    <tr><td style="padding: 6px 0; color: #4D635A;"><strong>Type</strong></td><td style="padding: 6px 0;">${escapeHtml(typeLabel)}</td></tr>
    <tr><td style="padding: 6px 0; color: #4D635A;"><strong>Customer</strong></td><td style="padding: 6px 0;">${escapeHtml(data.customer_name)}</td></tr>
    <tr><td style="padding: 6px 0; color: #4D635A;"><strong>Email</strong></td><td style="padding: 6px 0;">${escapeHtml(data.email)}</td></tr>
    ${data.phone ? `<tr><td style="padding: 6px 0; color: #4D635A;"><strong>Phone</strong></td><td style="padding: 6px 0;">${escapeHtml(data.phone)}</td></tr>` : ''}
    ${itemsText ? `<tr><td style="padding: 6px 0; color: #4D635A;"><strong>Catalog Items</strong></td><td style="padding: 6px 0;">${escapeHtml(itemsText)}</td></tr>` : ''}
    ${data.color_preferences ? `<tr><td style="padding: 6px 0; color: #4D635A;"><strong>Colors</strong></td><td style="padding: 6px 0;">${escapeHtml(data.color_preferences)}</td></tr>` : ''}
    <tr><td style="padding: 6px 0; color: #4D635A;"><strong>Quantity / Fulfillment</strong></td><td style="padding: 6px 0;">${escapeHtml(String(data.quantity))} · ${escapeHtml(data.fulfillment)}</td></tr>
    ${data.desired_date ? `<tr><td style="padding: 6px 0; color: #4D635A;"><strong>Desired Date</strong></td><td style="padding: 6px 0;">${escapeHtml(data.desired_date)}</td></tr>` : ''}
    ${data.budget ? `<tr><td style="padding: 6px 0; color: #4D635A;"><strong>Budget</strong></td><td style="padding: 6px 0;">${escapeHtml(data.budget)}</td></tr>` : ''}
    ${data.custom_description ? `<tr><td style="padding: 6px 0; color: #4D635A; vertical-align: top;"><strong>Notes</strong></td><td style="padding: 6px 0;">${escapeHtml(data.custom_description)}</td></tr>` : ''}
  </table>
  ${data.reference_image_url ? `<p style="margin-top: 12px;"><a href="${escapeHtml(data.reference_image_url)}" style="color: #1E4636;">View Reference Image →</a></p>` : ''}
  <p style="color: #8a8078; font-size: 12px; margin-top: 16px;">Coqui Prints · Part of the Muy Rico Family</p>
</div>`;
    const emails = String(env.EMAIL_RECIPIENT).split(',').map((e) => e.trim()).filter(Boolean);
    await Promise.all(emails.map((email) =>
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.RESEND_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM || 'orders@muy-rico.com',
          to: email,
          subject: `🐸 New Coqui Prints Request #${id} from ${data.customer_name}`,
          html,
        }),
      }).catch((e) => console.error('Resend print request notify failed:', e))
    ));
  }
}

async function sendPrintRequestAckEmail(env, data, id) {
  if (!env.RESEND_API_KEY || !data.email) return;
  const isEs = data.language === 'es';
  const subject = isEs
    ? `🐸 Recibimos tu solicitud de Coqui Prints #${id}`
    : `🐸 We received your Coqui Prints request #${id}`;
  const itemsList = (data.selected_items || [])
    .map((it) => `<li>${escapeHtml(String(it.qty))}× ${escapeHtml(it.name)}</li>`)
    .join('');

  const html = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 520px; margin: 0 auto; background: #FAF6EC; padding: 24px; border-radius: 16px; color: #243B30;">
  <p style="font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; color: #43685A; margin: 0 0 8px;">Coqui Prints · ${isEs ? 'Parte de la Familia Muy Rico' : 'Part of the Muy Rico Family'}</p>
  <h2 style="color: #1E4636; margin: 0 0 12px;">${isEs ? `¡Gracias, ${escapeHtml(data.customer_name)}!` : `Thanks, ${escapeHtml(data.customer_name)}!`}</h2>
  <p style="line-height: 1.6; margin: 0 0 14px;">
    ${isEs
      ? `Recibimos tu solicitud <strong>#${id}</strong>. Revisaremos los colores, el tiempo de impresión y te confirmaremos tu cotización final (más 6% de impuesto de ventas de Michigan) antes de empezar a imprimir.`
      : `We received your request <strong>#${id}</strong>. We'll review your colors, print time, and send your final quote (plus 6% Michigan sales tax) before we start printing.`}
  </p>
  ${itemsList ? `<p style="margin: 0 0 6px; font-weight: 600;">${isEs ? 'Artículos seleccionados:' : 'Selected items:'}</p><ul style="margin: 0 0 12px; padding-left: 18px;">${itemsList}</ul>` : ''}
  ${data.color_preferences ? `<p style="margin: 0 0 6px;"><strong>${isEs ? 'Colores:' : 'Colors:'}</strong> ${escapeHtml(data.color_preferences)}</p>` : ''}
  ${data.custom_description ? `<p style="margin: 0 0 12px;"><strong>${isEs ? 'Detalles:' : 'Details:'}</strong> ${escapeHtml(data.custom_description)}</p>` : ''}
  <p style="font-size: 12px; color: #4D635A; border-top: 1px solid rgba(30,70,54,0.16); padding-top: 12px; margin-top: 16px;">
    Coqui Prints &amp; Muy Rico · Holland, MI · <a href="https://muy-rico.com/coqui-prints.html" style="color: #1E4636;">muy-rico.com/coqui-prints.html</a>
  </p>
</div>`;

  await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.EMAIL_FROM || 'orders@muy-rico.com',
      to: data.email,
      subject,
      html,
    }),
  }).catch((e) => console.error('Resend print request ack failed:', e));
}

// ─── Weekly Sale & Rotating Drop Handlers ────────────────────────────────────

async function expireWeeklyDropHolds(env, nowIso = new Date().toISOString()) {
  await env.DB.prepare(
    "UPDATE weekly_drop_reservations SET status = 'expired' WHERE status = 'held' AND expires_at <= ?"
  ).bind(nowIso).run();
}

async function getStorefrontOrderingMode(env) {
  const row = await env.DB.prepare(
    "SELECT value_en FROM site_content WHERE key = 'storefront_ordering_mode'"
  ).first();
  const val = String(row?.value_en || 'weekly_only').trim();
  return ALLOWED_STOREFRONT_MODES.includes(val) ? val : 'weekly_only';
}

async function loadWeeklyDropDetails(env, dropRow, nowIso) {
  if (!dropRow) return null;
  const [{ results: items }, { results: reservations }] = await Promise.all([
    env.DB.prepare(
      'SELECT * FROM weekly_drop_items WHERE drop_id = ? ORDER BY sort_order ASC, id ASC'
    ).bind(dropRow.id).all(),
    env.DB.prepare(
      "SELECT * FROM weekly_drop_reservations WHERE drop_id = ? AND status IN ('paid', 'held')"
    ).bind(dropRow.id).all(),
  ]);
  const availability = computeDropAvailability(dropRow, items || [], reservations || [], nowIso);
  return { items: items || [], availability };
}

function getWeeklyPreviewSecret(env) {
  return String(env?.PREVIEW_TOKEN_SECRET || env?.PAYMENT_WEBHOOK_SECRET || '').trim();
}

async function getWeeklyDropPreviewToken(id, env) {
  const dropRow = await env.DB.prepare('SELECT id, status FROM weekly_drops WHERE id = ?').bind(id).first();
  if (!dropRow) return json({ error: 'Weekly drop not found' }, 404);
  const secret = getWeeklyPreviewSecret(env);
  if (!secret) {
    return json({ error: 'Preview signing secret is not configured' }, 503);
  }
  const { token, expires_at } = await createWeeklyDropPreviewToken(id, secret);
  return json({
    drop_id: id,
    status: dropRow.status,
    token,
    expires_at,
    preview_path: `/weekly?drop=${encodeURIComponent(id)}&preview=${encodeURIComponent(token)}`,
  }, 200);
}

async function getCurrentWeeklyDrop(env, url = null) {
  const nowIso = new Date().toISOString();
  await expireWeeklyDropHolds(env, nowIso);
  const storefrontMode = await getStorefrontOrderingMode(env);
  const requestedId = (url?.searchParams?.get('drop') || url?.searchParams?.get('sale') || '').trim();
  const previewToken = (url?.searchParams?.get('preview') || '').trim();
  const previewState = (url?.searchParams?.get('preview_state') || '').trim().toLowerCase();

  // Signed admin preview link: renders any draft/closed/archived drop safely without leaking it publicly.
  if (requestedId && previewToken) {
    const secret = getWeeklyPreviewSecret(env);
    const valid = await verifyWeeklyDropPreviewToken(previewToken, requestedId, secret);
    if (!valid) {
      return json({ error: 'Preview link is invalid or expired' }, 403);
    }
    const prevRow = await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(requestedId).first();
    if (!prevRow) {
      return json({ error: 'Weekly drop not found' }, 404);
    }
    const details = await loadWeeklyDropDetails(env, prevRow, nowIso);
    const previewDrop = serializePublicDrop(prevRow, details.availability, nowIso, {
      preview: true,
      previewState,
    });
    return json({
      storefront_mode: storefrontMode,
      is_preview: true,
      drop: previewDrop,
      active_drops: [previewDrop],
    }, 200);
  }

  const { results: activeRows } = await env.DB.prepare(
    "SELECT * FROM weekly_drops WHERE status = 'active' ORDER BY pickup_date ASC, closes_at ASC, created_at DESC"
  ).all();

  const activePublicDrops = await Promise.all(
    (activeRows || []).map(async (row) => {
      const details = await loadWeeklyDropDetails(env, row, nowIso);
      return serializePublicDrop(row, details.availability, nowIso);
    })
  );

  let requestedPublicDrop = requestedId
    ? activePublicDrops.find((d) => d.id === requestedId) || null
    : null;

  if (requestedId && !requestedPublicDrop) {
    const reqRow = await env.DB.prepare(
      "SELECT * FROM weekly_drops WHERE id = ? AND status IN ('active', 'closed')"
    ).bind(requestedId).first();
    if (reqRow) {
      const details = await loadWeeklyDropDetails(env, reqRow, nowIso);
      requestedPublicDrop = serializePublicDrop(reqRow, details.availability, nowIso);
    }
  }

  let fallbackClosedDrop = null;
  if (activePublicDrops.length === 0 && !requestedPublicDrop) {
    const closedRow = await env.DB.prepare(
      "SELECT * FROM weekly_drops WHERE status = 'closed' ORDER BY pickup_date DESC, updated_at DESC LIMIT 1"
    ).first();
    if (closedRow) {
      const details = await loadWeeklyDropDetails(env, closedRow, nowIso);
      fallbackClosedDrop = serializePublicDrop(closedRow, details.availability, nowIso);
    }
  }

  const { drop, active_drops } = selectPublicWeeklyDrops(
    activePublicDrops,
    requestedPublicDrop,
    fallbackClosedDrop
  );

  return json({ storefront_mode: storefrontMode, drop, active_drops }, 200);
}

async function createWeeklyDropOrder(request, env, actor) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const nowIso = new Date().toISOString();
  await expireWeeklyDropHolds(env, nowIso);

  const dropRow = body.drop_id
    ? await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(String(body.drop_id).trim()).first()
    : await env.DB.prepare("SELECT * FROM weekly_drops WHERE status = 'active' ORDER BY updated_at DESC LIMIT 1").first();

  if (!dropRow) {
    return json({ error: 'No active weekly drop found' }, 404);
  }

  const details = await loadWeeklyDropDetails(env, dropRow, nowIso);
  const check = validateAndPriceWeeklyOrder(body, dropRow, details.items, details.availability, nowIso);
  if (!check.ok) {
    return json({ error: check.error }, check.status || 400);
  }

  const orderData = check.order;
  const emailNorm = normalizeEmail(orderData.email);
  let effectiveCustomerId = null;

  if (emailNorm) {
    const { results: existingCustomers } = await env.DB.prepare(
      'SELECT id FROM customers WHERE active = 1 AND email_normalized = ?'
    ).bind(emailNorm).all();
    if (existingCustomers.length > 0) {
      effectiveCustomerId = existingCustomers[0].id;
    } else {
      const custId = 'cust_web_' + Math.random().toString(36).slice(2, 9);
      const phoneNorm = normalizePhone(orderData.phone);
      await env.DB.prepare(`
        INSERT INTO customers (id, name, phone, email, email_normalized, phone_normalized, created_at, active)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'), 1)
      `).bind(
        custId,
        orderData.customer_name,
        orderData.phone,
        orderData.email,
        emailNorm,
        phoneNorm,
      ).run();
      effectiveCustomerId = custId;
    }
  }

  const insertResult = await env.DB.prepare(`
    INSERT INTO orders
      (customer_name, customer_id, phone, email, pickup_date, pickup_time,
       items_json, total_cents, subtotal_cents, discount_cents,
       payment_method, payment_status, status, notes, created_by, source, language,
       weekly_drop_id, fulfillment_type, fulfillment_slot_id, fulfillment_label,
       delivery_address, delivery_zip, delivery_zone_name, delivery_fee_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'unpaid', 'awaiting_payment', ?, ?, 'website', ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).bind(
    orderData.customer_name,
    effectiveCustomerId,
    orderData.phone,
    orderData.email,
    orderData.pickup_date,
    orderData.pickup_time,
    orderData.items_json,
    orderData.total_cents,
    orderData.subtotal_cents,
    orderData.payment_method,
    orderData.notes,
    actor || 'website',
    orderData.language,
    orderData.weekly_drop_id,
    orderData.fulfillment_type,
    orderData.fulfillment_slot_id,
    orderData.fulfillment_label,
    orderData.delivery_address,
    orderData.delivery_zip,
    orderData.delivery_zone_name,
    orderData.delivery_fee_cents,
  ).run();

  const orderId = insertResult.meta.last_row_id;
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000).toISOString();

  const stmts = [
    env.DB.prepare("INSERT INTO order_events (order_id, actor, event) VALUES (?, ?, 'order:created')")
      .bind(orderId, actor || 'website'),
    ...check.reservations.map((res) =>
      env.DB.prepare(`
        INSERT INTO weekly_drop_reservations
          (drop_id, order_id, item_id, qty, fulfillment_type, fulfillment_slot_id, status, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, 'held', ?)
      `).bind(
        orderData.weekly_drop_id,
        orderId,
        res.item_id,
        res.qty,
        orderData.fulfillment_type,
        orderData.fulfillment_slot_id,
        expiresAt,
      )
    ),
  ];
  await env.DB.batch(stmts);

  if (body.marketing_opt_in === true) {
    try {
      await upsertWeeklyDropSubscriber(env, {
        email: orderData.email,
        name: orderData.customer_name,
        phone: null,
        voteItem: null,
        dropId: orderData.weekly_drop_id,
        language: orderData.language,
      });
    } catch {}
  }

  return json({
    ok: true,
    id: orderId,
    subtotal_cents: orderData.subtotal_cents,
    delivery_fee_cents: orderData.delivery_fee_cents,
    total_cents: orderData.total_cents,
    fulfillment_label: orderData.fulfillment_label,
    expires_at: expiresAt,
  }, 201);
}

async function upsertWeeklyDropSubscriber(env, { email, name = null, phone = null, voteItem = null, dropId = null, language = 'en' }) {
  const cleanEmail = String(email || '').trim();
  const emailNorm = normalizeEmail(cleanEmail);
  if (!emailNorm || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return { ok: false, error: 'Please enter a valid email address' };
  }
  const cleanName = name ? String(name).trim().slice(0, 120) : null;
  const cleanPhone = phone ? String(phone).trim().slice(0, 40) : null;
  const cleanVote = voteItem ? String(voteItem).trim().slice(0, 140) : null;
  const cleanDropId = dropId ? String(dropId).trim().slice(0, 80) : null;
  const cleanLang = ['en', 'es'].includes(String(language)) ? String(language) : 'en';

  const existing = await env.DB.prepare(
    'SELECT id FROM weekly_drop_subscribers WHERE email_normalized = ? ORDER BY id DESC LIMIT 1'
  ).bind(emailNorm).first();

  if (existing?.id) {
    await env.DB.prepare(`
      UPDATE weekly_drop_subscribers
      SET email = ?,
          name = COALESCE(?, name),
          phone = COALESCE(?, phone),
          vote_item = COALESCE(?, vote_item),
          drop_id = COALESCE(?, drop_id),
          language = ?
      WHERE id = ?
    `).bind(cleanEmail, cleanName, cleanPhone, cleanVote, cleanDropId, cleanLang, existing.id).run();
  } else {
    await env.DB.prepare(`
      INSERT INTO weekly_drop_subscribers (email, email_normalized, name, phone, vote_item, drop_id, language)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(cleanEmail, emailNorm, cleanName, cleanPhone, cleanVote, cleanDropId, cleanLang).run();
  }
  return { ok: true };
}

async function subscribeWeeklyDrop(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const result = await upsertWeeklyDropSubscriber(env, {
    email: body.email,
    name: body.name,
    phone: body.phone,
    voteItem: body.vote_item,
    dropId: body.drop_id,
    language: body.language,
  });
  if (!result.ok) return json({ error: result.error }, 400);
  return json({ ok: true }, 201);
}

async function listWeeklyDrops(env) {
  const nowIso = new Date().toISOString();
  await expireWeeklyDropHolds(env, nowIso);

  const [storefrontMode, { results: dropRows }, { results: itemRows }, { results: resRows }, subRow] = await Promise.all([
    getStorefrontOrderingMode(env),
    env.DB.prepare(`
      SELECT * FROM weekly_drops
      ORDER BY
        CASE status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 WHEN 'closed' THEN 2 ELSE 3 END ASC,
        pickup_date ASC,
        created_at DESC
      LIMIT 30
    `).all(),
    env.DB.prepare('SELECT * FROM weekly_drop_items ORDER BY sort_order ASC, id ASC').all(),
    env.DB.prepare("SELECT * FROM weekly_drop_reservations WHERE status IN ('paid', 'held')").all(),
    env.DB.prepare('SELECT COUNT(*) AS count FROM weekly_drop_subscribers').first(),
  ]);

  const itemsByDrop = new Map();
  for (const it of itemRows || []) {
    if (!itemsByDrop.has(it.drop_id)) itemsByDrop.set(it.drop_id, []);
    itemsByDrop.get(it.drop_id).push(it);
  }

  const resByDrop = new Map();
  for (const r of resRows || []) {
    if (!resByDrop.has(r.drop_id)) resByDrop.set(r.drop_id, []);
    resByDrop.get(r.drop_id).push(r);
  }

  const drops = (dropRows || []).map((row) => {
    const availability = computeDropAvailability(
      row,
      itemsByDrop.get(row.id) || [],
      resByDrop.get(row.id) || [],
      nowIso
    );
    return serializeAdminDrop(row, availability, nowIso);
  });

  return json({
    storefront_mode: storefrontMode,
    subscriber_count: Number(subRow?.count) || 0,
    drops,
  }, 200);
}

async function saveWeeklyDropItems(env, dropId, items) {
  if (!Array.isArray(items)) return;
  const stmts = [
    env.DB.prepare('DELETE FROM weekly_drop_items WHERE drop_id = ?').bind(dropId),
    ...items.map((it) =>
      env.DB.prepare(`
        INSERT INTO weekly_drop_items
          (id, drop_id, product_id, name_en, name_es, description_en, description_es,
           price_cents, unit_label_en, unit_label_es, image_url, max_qty, max_per_order, sort_order,
           material_cost_cents, packaging_cost_cents, label_cost_cents, overhead_cost_cents,
           labor_minutes, batch_yield, item_type, box_size, flavors_json, packs_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).bind(
        it.id,
        dropId,
        it.product_id,
        it.name_en,
        it.name_es,
        it.description_en,
        it.description_es,
        it.price_cents,
        it.unit_label_en,
        it.unit_label_es,
        it.image_url,
        it.max_qty,
        it.max_per_order,
        it.sort_order,
        it.material_cost_cents,
        it.packaging_cost_cents,
        it.label_cost_cents,
        it.overhead_cost_cents,
        it.labor_minutes,
        it.batch_yield,
        it.item_type,
        it.box_size,
        it.flavors_json,
        it.packs_json,
      )
    ),
  ];
  await env.DB.batch(stmts);
}

async function createWeeklyDrop(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const norm = normalizeDropPayload(body, null);
  if (!norm.ok) return json({ error: norm.error }, 400);
  const { drop, items } = norm;

  await env.DB.prepare(`
    INSERT INTO weekly_drops
      (id, title_en, title_es, subtitle_en, subtitle_es, status, theme, opens_at, closes_at, pickup_date,
       pickup_address_hint, pickup_address_full, hero_image_url, pickup_slots_json,
       delivery_enabled, delivery_window, delivery_max_orders, delivery_zones_json,
       meetup_enabled, meetup_label, meetup_location, meetup_window,
       meetup_fee_cents, meetup_min_order_cents, meetup_max_orders, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
  `).bind(
    drop.id,
    drop.title_en,
    drop.title_es,
    drop.subtitle_en,
    drop.subtitle_es,
    drop.status,
    drop.theme,
    drop.opens_at,
    drop.closes_at,
    drop.pickup_date,
    drop.pickup_address_hint,
    drop.pickup_address_full,
    drop.hero_image_url,
    drop.pickup_slots_json,
    drop.delivery_enabled ? 1 : 0,
    drop.delivery_window,
    drop.delivery_max_orders,
    drop.delivery_zones_json,
    drop.meetup_enabled ? 1 : 0,
    drop.meetup_label,
    drop.meetup_location,
    drop.meetup_window,
    drop.meetup_fee_cents,
    drop.meetup_min_order_cents,
    drop.meetup_max_orders,
  ).run();

  if (items) await saveWeeklyDropItems(env, drop.id, items);

  const nowIso = new Date().toISOString();
  const createdRow = await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(drop.id).first();
  const details = await loadWeeklyDropDetails(env, createdRow, nowIso);
  return json({ drop: serializeAdminDrop(createdRow, details.availability, nowIso) }, 201);
}

async function updateWeeklyDrop(id, request, env) {
  const existing = await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Weekly drop not found' }, 404);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const conflictCheck = checkDropVersionConflict(existing.updated_at, body?.expected_updated_at);
  if (conflictCheck.conflict) {
    return json({
      error: 'This drop was updated somewhere else. Reload the latest version before saving.',
      code: 'STALE_DROP',
      server_updated_at: conflictCheck.server_updated_at,
    }, 409);
  }

  const norm = normalizeDropPayload(body, existing);
  if (!norm.ok) return json({ error: norm.error }, 400);
  const { drop, items } = norm;

  await env.DB.prepare(`
    UPDATE weekly_drops SET
      title_en = ?, title_es = ?, subtitle_en = ?, subtitle_es = ?,
      status = ?, theme = ?, opens_at = ?, closes_at = ?, pickup_date = ?,
      pickup_address_hint = ?, pickup_address_full = ?, hero_image_url = ?, pickup_slots_json = ?,
      delivery_enabled = ?, delivery_window = ?, delivery_max_orders = ?, delivery_zones_json = ?,
      meetup_enabled = ?, meetup_label = ?, meetup_location = ?, meetup_window = ?,
      meetup_fee_cents = ?, meetup_min_order_cents = ?, meetup_max_orders = ?,
      updated_at = datetime('now')
    WHERE id = ?
  `).bind(
    drop.title_en,
    drop.title_es,
    drop.subtitle_en,
    drop.subtitle_es,
    drop.status,
    drop.theme,
    drop.opens_at,
    drop.closes_at,
    drop.pickup_date,
    drop.pickup_address_hint,
    drop.pickup_address_full,
    drop.hero_image_url,
    drop.pickup_slots_json,
    drop.delivery_enabled ? 1 : 0,
    drop.delivery_window,
    drop.delivery_max_orders,
    drop.delivery_zones_json,
    drop.meetup_enabled ? 1 : 0,
    drop.meetup_label,
    drop.meetup_location,
    drop.meetup_window,
    drop.meetup_fee_cents,
    drop.meetup_min_order_cents,
    drop.meetup_max_orders,
    id,
  ).run();

  if (items !== null) await saveWeeklyDropItems(env, id, items);

  const nowIso = new Date().toISOString();
  const updatedRow = await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(id).first();
  const details = await loadWeeklyDropDetails(env, updatedRow, nowIso);
  return json({ drop: serializeAdminDrop(updatedRow, details.availability, nowIso) }, 200);
}

async function deleteWeeklyDrop(id, env) {
  const existing = await env.DB.prepare('SELECT * FROM weekly_drops WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Weekly drop not found' }, 404);

  const orderCount = await env.DB.prepare(
    "SELECT COUNT(*) AS count FROM orders WHERE weekly_drop_id = ? AND status != 'awaiting_payment'"
  ).bind(id).first();

  if ((Number(orderCount?.count) || 0) > 0) {
    await env.DB.prepare("UPDATE weekly_drops SET status = 'archived', updated_at = datetime('now') WHERE id = ?").bind(id).run();
    return json({ ok: true, archived: true }, 200);
  }

  await env.DB.batch([
    env.DB.prepare('DELETE FROM weekly_drop_events WHERE drop_id = ?').bind(id),
    env.DB.prepare('DELETE FROM weekly_drop_reservations WHERE drop_id = ?').bind(id),
    env.DB.prepare('DELETE FROM weekly_drop_items WHERE drop_id = ?').bind(id),
    env.DB.prepare('DELETE FROM weekly_drops WHERE id = ?').bind(id),
  ]);
  return json({ ok: true }, 200);
}

async function listWeeklyDropOrders(dropId, env) {
  const { results } = await env.DB.prepare(`
    SELECT o.*, COALESCE(NULLIF(TRIM(o.email), ''), NULLIF(TRIM(c.email), '')) AS email
    FROM orders o
    LEFT JOIN customers c ON c.id = o.customer_id
    WHERE o.weekly_drop_id = ? AND o.status != 'awaiting_payment'
    ORDER BY
      CASE o.fulfillment_type WHEN 'pickup' THEN 1 WHEN 'meetup' THEN 2 WHEN 'delivery' THEN 3 ELSE 4 END ASC,
      o.fulfillment_slot_id ASC,
      o.delivery_zip ASC,
      o.created_at ASC
  `).bind(dropId).all();
  return json({ orders: results || [] }, 200);
}

async function trackWeeklyDropEvent(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const userAgent = request.headers.get('User-Agent') || '';
  const check = sanitizeWeeklyAnalyticsEvent(body, userAgent);
  if (check.bot) {
    return json({ ok: true, ignored: true }, 200);
  }
  if (!check.ok) {
    return json({ error: check.error }, 400);
  }

  const ev = check.event;
  await env.DB.prepare(`
    INSERT INTO weekly_drop_events
      (drop_id, visitor_id, event_type, source, device, language, item_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).bind(
    ev.drop_id,
    ev.visitor_id,
    ev.event_type,
    ev.source,
    ev.device,
    ev.language,
    ev.item_id,
  ).run();

  return json({ ok: true }, 200);
}

async function getWeeklyDropAnalytics(dropId, env) {
  const [{ results: events }, { results: paidOrders }] = await Promise.all([
    env.DB.prepare(
      'SELECT visitor_id, event_type, source, device, language, item_id, created_at FROM weekly_drop_events WHERE drop_id = ? ORDER BY id DESC LIMIT 10000'
    ).bind(dropId).all(),
    env.DB.prepare(
      "SELECT id, notes, total_cents, payment_status, status, created_at FROM orders WHERE weekly_drop_id = ? AND payment_status = 'paid' AND status != 'cancelled'"
    ).bind(dropId).all(),
  ]);

  return json({ analytics: summarizeWeeklyDropAnalytics(events || [], paidOrders || []) }, 200);
}

async function listWeeklyDropSubscribers(env) {
  const { results } = await env.DB.prepare(
    'SELECT * FROM weekly_drop_subscribers ORDER BY created_at DESC, id DESC LIMIT 200'
  ).all();
  return json({ subscribers: results || [] }, 200);
}

async function updateStorefrontMode(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const mode = String(body.mode || '').trim();
  if (!ALLOWED_STOREFRONT_MODES.includes(mode)) {
    return json({ error: `Invalid mode. Must be one of: ${ALLOWED_STOREFRONT_MODES.join(', ')}` }, 400);
  }
  await env.DB.prepare(`
    INSERT INTO site_content (key, value_en, value_es, updated_at)
    VALUES ('storefront_ordering_mode', ?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET
      value_en = excluded.value_en,
      value_es = excluded.value_es,
      updated_at = datetime('now')
  `).bind(mode, mode).run();
  return json({ ok: true, mode }, 200);
}

// ─── AI Chat Concierge & Customer Support Messages (@muy-rico.com) ──────────

function mapSupportMessageRow(row) {
  let messages = [];
  try {
    const parsed = JSON.parse(row.messages_json || '[]');
    if (Array.isArray(parsed)) messages = parsed;
  } catch {
    messages = [];
  }
  return {
    id: Number(row.id),
    quote_id: row.quote_id != null ? Number(row.quote_id) : null,
    customer_name: row.customer_name,
    customer_email: row.customer_email,
    customer_phone: row.customer_phone || null,
    topic: row.topic || 'general',
    page_path: row.page_path || '/',
    language: row.language === 'es' ? 'es' : 'en',
    status: row.status || 'new',
    messages,
    last_reply_from: row.last_reply_from || null,
    last_replied_at: row.last_replied_at || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function checkChatRateLimit(request, env) {
  const ip =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim() ||
    'local';
  const ipKey = String(ip).slice(0, 64);
  const nowSec = Math.floor(Date.now() / 1000);
  const windowSec = 600; // 10 minutes
  const maxPerWindow = 18;
  try {
    const existing = await env.DB.prepare(
      'SELECT window_start, count FROM chat_rate_limits WHERE ip_key = ?'
    ).bind(ipKey).first();
    if (!existing || nowSec - Number(existing.window_start) >= windowSec) {
      await env.DB.prepare(`
        INSERT INTO chat_rate_limits (ip_key, window_start, count)
        VALUES (?, ?, 1)
        ON CONFLICT(ip_key) DO UPDATE SET window_start = excluded.window_start, count = 1
      `).bind(ipKey, nowSec).run();
      return { allowed: true };
    }
    const nextCount = Number(existing.count) + 1;
    if (nextCount > maxPerWindow) {
      return { allowed: false };
    }
    await env.DB.prepare(
      'UPDATE chat_rate_limits SET count = ? WHERE ip_key = ?'
    ).bind(nextCount, ipKey).run();
    return { allowed: true };
  } catch {
    // Never block chat if rate-limit table is temporarily unavailable
    return { allowed: true };
  }
}

async function loadChatLiveContext(env) {
  const nowIso = new Date().toISOString();
  await expireWeeklyDropHolds(env, nowIso).catch(() => {});
  const [storefrontMode, { results: activeRows }, { results: printRows }, { results: productRows }] = await Promise.all([
    getStorefrontOrderingMode(env).catch(() => 'weekly_only'),
    env.DB.prepare(
      "SELECT * FROM weekly_drops WHERE status = 'active' ORDER BY pickup_date ASC, closes_at ASC LIMIT 4"
    ).all(),
    env.DB.prepare(
      "SELECT name, price_cents, print_category, stock_qty FROM market_items WHERE active = 1 AND department = '3d_prints' AND show_online = 1 ORDER BY display_order ASC LIMIT 24"
    ).all(),
    env.DB.prepare(
      "SELECT name, category, price, pack_sizes, allergens FROM products WHERE active = 1 ORDER BY display_order ASC LIMIT 25"
    ).all().catch(() => ({ results: [] })),
  ]);

  const liveDrops = (
    await Promise.all(
      (activeRows || []).map(async (row) => {
        const details = await loadWeeklyDropDetails(env, row, nowIso);
        return serializePublicDrop(row, details.availability, nowIso);
      })
    )
  ).filter((d) => d && d.state !== 'closed');

  return {
    storefrontMode: storefrontMode || 'weekly_only',
    liveDrops,
    activePrints: printRows || [],
    regularProducts: productRows || [],
  };
}

async function handlePublicChat(request, env) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const turn = sanitizeChatTurn(body);
  if (!turn.ok) return json({ error: turn.error }, 400);

  const rl = await checkChatRateLimit(request, env);
  if (!rl.allowed) {
    return json({
      reply:
        turn.language === 'es'
          ? 'Has enviado varios mensajes seguidos. Toca "Escribir a Jeff y Bex" para dejarnos tu pregunta directamente y te responderemos por correo.'
          : 'You have sent several messages in a row — tap "Message Jeff & Bex" below so we can reply directly to your email!',
      suggest_handoff: true,
      rate_limited: true,
    }, 200);
  }

  const { liveDrops, activePrints, regularProducts, storefrontMode } = await loadChatLiveContext(env);
  const flags = detectSensitiveOrHandoffIntent(turn.message);
  let reply = '';
  let modelUsed = 'fallback';

  if (env.AI && typeof env.AI.run === 'function') {
    try {
      const systemPrompt = buildBakerySystemPrompt({
        liveDrops,
        activePrints,
        regularProducts,
        storefrontMode,
        language: turn.language,
        pagePath: turn.pagePath,
      });
      const aiRes = await env.AI.run(CHAT_MODEL, {
        messages: [
          { role: 'system', content: systemPrompt },
          ...turn.history,
          { role: 'user', content: turn.message },
        ],
        max_tokens: 260,
        temperature: 0.35,
      });
      const candidate = String(
        aiRes?.response ||
        aiRes?.choices?.[0]?.message?.content ||
        ''
      ).trim();
      if (candidate) {
        reply = candidate;
        modelUsed = CHAT_MODEL;
      }
    } catch (err) {
      console.error('Workers AI chat failed, using fallback:', err);
    }
  }

  if (!reply) {
    reply = buildFallbackChatReply({
      message: turn.message,
      liveDrops,
      activePrints,
      language: turn.language,
    });
  }

  const guarded = guardChatReplyHallucination({
    reply,
    message: turn.message,
    history: turn.history,
    language: turn.language,
  });

  return json({
    reply: guarded.reply,
    suggest_handoff: flags.suggestHandoff || guarded.suggestHandoff,
    open_handoff: guarded.openHandoff,
    model_used: guarded.intercepted ? 'guard' : modelUsed,
  }, 200);
}

async function createSupportMessage(request, env, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const parsed = sanitizeSupportMessageInput(body);
  if (!parsed.ok) return json({ error: parsed.error }, 400);
  const d = parsed.data;

  const insert = await env.DB.prepare(`
    INSERT INTO support_messages
      (customer_name, customer_email, customer_phone, topic, page_path, language, status, messages_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'new', ?, datetime('now'), datetime('now'))
  `).bind(
    d.customer_name,
    d.customer_email,
    d.customer_phone,
    d.topic,
    d.page_path,
    d.language,
    JSON.stringify(d.messages),
  ).run();

  const id = Number(insert.meta.last_row_id);

  // Notify Jeff & Bex immediately on Telegram + send polite customer acknowledgment email
  const notifyWork = async () => {
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
      const tgMsg = [
        `💬 *New Customer Message #${id}*`,
        `👤 ${escapeTgMarkdown(d.customer_name)}`,
        `📧 ${escapeTgMarkdown(d.customer_email)}${d.customer_phone ? ` · 📱 ${escapeTgMarkdown(d.customer_phone)}` : ''}`,
        `📍 Page: ${escapeTgMarkdown(d.page_path)}`,
        `📝 ${escapeTgMarkdown(d.latest_message.slice(0, 350))}`,
        `Reply from @muy-rico.com in Admin → Messages`,
      ].join('\n');
      await notifyTelegram(env, tgMsg);
    }

    if (env.RESEND_API_KEY) {
      // 1. Notify Jeff & Bex directly by email (ninjass10101010@gmail.com + Bexgarcia0208@gmail.com)
      const ownerRecipients = resolvePaymentAlertEmails(env);
      if (ownerRecipients.length > 0) {
        const ownerEmail = buildSupportOwnerEmail({ id, ...d });
        try {
          await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + env.RESEND_API_KEY,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: env.EMAIL_FROM || 'Muy Rico Bakery <orders@muy-rico.com>',
              to: ownerRecipients,
              reply_to: ownerEmail.reply_to,
              subject: ownerEmail.subject,
              text: ownerEmail.text,
              html: ownerEmail.html,
            }),
          });
        } catch (err) {
          console.error('Support owner email notify failed:', err);
        }
      }

      // 2. Send polite customer acknowledgment email
      const isEs = d.language === 'es';
      const firstName = d.customer_name.split(/\s+/)[0] || (isEs ? 'hola' : 'there');
      const subject = isEs
        ? `Recibimos tu mensaje — Muy Rico (#${id})`
        : `We got your message — Muy Rico (#${id})`;
      const text = isEs
        ? `Hola ${firstName},\n\n¡Gracias por escribir a Muy Rico! Recibimos tu mensaje y Jeff o Bex te responderán muy pronto desde @muy-rico.com.\n\nTu mensaje:\n${d.latest_message}\n\n— Familia Muy Rico · Holland, MI`
        : `Hi ${firstName},\n\nThanks for reaching out to Muy Rico! We received your message and Jeff or Bex will reply soon from @muy-rico.com.\n\nYour message:\n${d.latest_message}\n\n— Muy Rico Family · Holland, MI`;
      const html = `<div style="font-family:Figtree,-apple-system,sans-serif;max-width:540px;margin:0 auto;padding:24px;background:#FAF6EC;color:#243B30;border-radius:16px;border:1px solid #e5dccb;">
        <strong style="font-family:Georgia,serif;font-size:20px;color:#1E4636;">Muy Rico</strong>
        <p style="margin:14px 0 10px;font-size:15px;">${isEs ? `Hola ${firstName.replace(/</g, '&lt;')},` : `Hi ${firstName.replace(/</g, '&lt;')},`}</p>
        <p style="margin:0 0 14px;font-size:15px;line-height:1.55;">${isEs
          ? '¡Gracias por escribirnos! Recibimos tu mensaje y Jeff o Bex te responderán pronto desde <strong>@muy-rico.com</strong>.'
          : 'Thanks for reaching out! We received your message and Jeff or Bex will reply personally soon from <strong>@muy-rico.com</strong>.'}</p>
        <div style="background:#FFFDF7;border:1px solid #e5dccb;border-radius:12px;padding:12px 14px;font-size:14px;color:#4D635A;">${d.latest_message.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])).replace(/\n/g, '<br/>')}</div>
      </div>`;
      try {
        await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            Authorization: 'Bearer ' + env.RESEND_API_KEY,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            from: env.EMAIL_FROM || 'Muy Rico Bakery <orders@muy-rico.com>',
            reply_to: 'jeff@muy-rico.com',
            to: [d.customer_email],
            subject,
            text,
            html,
          }),
        });
      } catch (err) {
        console.error('Support ack email failed:', err);
      }
    }
  };

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(notifyWork());
  } else {
    await notifyWork();
  }

  return json({ ok: true, id }, 201);
}

async function listSupportMessages(env, url) {
  const statusFilter = (url?.searchParams?.get('status') || '').trim().toLowerCase();
  const useFilter = ALLOWED_SUPPORT_STATUSES.includes(statusFilter);
  const query = useFilter
    ? 'SELECT * FROM support_messages WHERE status = ? ORDER BY updated_at DESC, id DESC LIMIT 150'
    : `SELECT * FROM support_messages
       ORDER BY
         CASE status WHEN 'new' THEN 0 WHEN 'replied' THEN 1 WHEN 'resolved' THEN 2 ELSE 3 END ASC,
         updated_at DESC,
         id DESC
       LIMIT 150`;
  const [{ results }, countRow] = await Promise.all([
    useFilter ? env.DB.prepare(query).bind(statusFilter).all() : env.DB.prepare(query).all(),
    env.DB.prepare("SELECT COUNT(*) AS cnt FROM support_messages WHERE status = 'new'").first(),
  ]);
  return json({
    messages: (results || []).map(mapSupportMessageRow),
    new_count: Number(countRow?.cnt) || 0,
  }, 200);
}

async function replySupportMessage(id, request, env) {
  const existing = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Message thread not found' }, 404);

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const replyText = String(body.reply_text || '').trim().slice(0, 4000);
  if (!replyText) return json({ error: 'Please write a reply before sending.' }, 400);

  const sender = resolveSenderIdentity(body.sender_id || body.from);
  const mapped = mapSupportMessageRow(existing);
  const lastCustomerMsg = [...mapped.messages].reverse().find((m) => m.role === 'customer')?.text || '';

  const mail = buildSupportReplyEmail({
    customerName: mapped.customer_name,
    originalQuestion: lastCustomerMsg,
    replyText,
    sender,
    language: mapped.language,
    threadId: id,
  });

  if (!env.RESEND_API_KEY) {
    return json({ error: 'Email sending is not configured (missing RESEND_API_KEY)' }, 500);
  }

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: mail.from,
      reply_to: mail.reply_to,
      to: [mapped.customer_email],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error('Resend support reply failed:', res.status, errText);
    return json({ error: `Email delivery failed (${res.status})` }, 502);
  }

  const nowIso = new Date().toISOString();
  const nextMessages = [
    ...mapped.messages,
    {
      role: 'staff',
      text: replyText,
      sender_label: sender.name,
      sender_email: sender.email,
      at: nowIso,
    },
  ];

  await env.DB.prepare(`
    UPDATE support_messages
    SET messages_json = ?,
        status = 'replied',
        last_reply_from = ?,
        last_replied_at = datetime('now'),
        updated_at = datetime('now')
    WHERE id = ?
  `).bind(JSON.stringify(nextMessages), sender.email, id).run();

  const updated = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(id).first();
  return json({ ok: true, message: mapSupportMessageRow(updated), sent_from: sender.email }, 200);
}

async function updateSupportMessage(id, request, env) {
  const existing = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(id).first();
  if (!existing) return json({ error: 'Message thread not found' }, 404);
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const status = String(body.status || '').trim().toLowerCase();
  if (!ALLOWED_SUPPORT_STATUSES.includes(status)) {
    return json({ error: `Invalid status. Must be one of: ${ALLOWED_SUPPORT_STATUSES.join(', ')}` }, 400);
  }
  await env.DB.prepare(
    "UPDATE support_messages SET status = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(status, id).run();
  const updated = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(id).first();
  return json({ ok: true, message: mapSupportMessageRow(updated) }, 200);
}

async function deleteSupportMessage(id, env) {
  const r = await env.DB.prepare('DELETE FROM support_messages WHERE id = ?').bind(id).run();
  if (!r.meta.changes) return json({ error: 'Message thread not found' }, 404);
  return json({ ok: true }, 200);
}

// ─── Quote Clarification Messaging & Inbound Email Sync ──────────────────────

async function ensureQuotePublicToken(quote, env) {
  if (quote.public_token) return quote.public_token;
  const tok = generateQuoteToken();
  await env.DB.prepare(
    "UPDATE cake_quotes SET public_token = ?, updated_at = datetime('now') WHERE id = ?"
  ).bind(tok, quote.id).run();
  return tok;
}

async function getOrCreateQuoteSupportThread(quote, env, initialStatus = 'new') {
  const existing = await env.DB.prepare(
    'SELECT * FROM support_messages WHERE quote_id = ? ORDER BY id DESC LIMIT 1'
  ).bind(quote.id).first();
  if (existing) return existing;

  const lang = (quote.language || 'en').toLowerCase() === 'es' ? 'es' : 'en';
  const ins = await env.DB.prepare(`
    INSERT INTO support_messages
      (quote_id, customer_name, customer_email, customer_phone, topic, page_path, language, status, messages_json)
    VALUES (?, ?, ?, ?, 'custom_cake', '/quote-reply.html', ?, ?, '[]')
  `).bind(
    quote.id,
    quote.customer_name || 'Customer',
    (quote.email || '').trim().toLowerCase(),
    quote.phone || null,
    lang,
    initialStatus,
  ).run();
  const threadId = Number(ins.meta.last_row_id);
  return await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(threadId).first();
}

function sanitizeQuoteImageUrls(rawUrls, env) {
  if (!Array.isArray(rawUrls)) return [];
  const r2PublicId = env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af';
  const prefix = `https://pub-${r2PublicId}.r2.dev/quotes/`;
  const clean = [];
  for (const u of rawUrls) {
    const s = String(u || '').trim();
    if (s.startsWith(prefix) && !clean.includes(s)) {
      clean.push(s);
    }
    if (clean.length >= 5) break;
  }
  return clean;
}

async function appendImagesToQuoteInspiration(quote, imageUrls, env) {
  if (!imageUrls.length) return parseQuoteInspiration(quote.inspiration);
  const current = parseQuoteInspiration(quote.inspiration);
  const existingUrls = new Set(current.map((e) => String(e?.image_url || '').trim()).filter(Boolean));
  const next = [...current];
  for (const url of imageUrls) {
    if (!existingUrls.has(url)) {
      next.push({ title: 'Customer reply photo', image_url: url });
      existingUrls.add(url);
    }
  }
  const refImg = quote.reference_image_url || imageUrls[0] || null;
  await env.DB.prepare(
    "UPDATE cake_quotes SET inspiration = ?, reference_image_url = COALESCE(reference_image_url, ?), updated_at = datetime('now') WHERE id = ?"
  ).bind(JSON.stringify(next), refImg, quote.id).run();
  return next;
}

async function getAdminQuoteMessages(quoteId, env) {
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(quoteId).first();
  if (!quote) return json({ error: 'Quote not found' }, 404);

  const threadRow = await env.DB.prepare(
    'SELECT * FROM support_messages WHERE quote_id = ? ORDER BY id DESC LIMIT 1'
  ).bind(quoteId).first();

  return json({
    quote_id: quoteId,
    thread: threadRow ? mapSupportMessageRow(threadRow) : null,
    reply_url: quote.public_token ? buildQuoteReplyUrl(quoteId, quote.public_token) : null,
  }, 200);
}

async function sendAdminQuoteMessage(quoteId, request, env) {
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(quoteId).first();
  if (!quote) return json({ error: 'Quote not found' }, 404);
  if (quote.status === 'archived') {
    return json({ error: 'Quote is archived; unarchive before messaging.' }, 400);
  }
  if (!quote.email) {
    return json({ error: 'Customer email is missing on this quote.' }, 400);
  }

  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }
  const messageText = String(body.message_text || body.reply_text || '').trim().slice(0, 4000);
  if (!messageText) return json({ error: 'Please write a message before sending.' }, 400);

  if (!env.RESEND_API_KEY) {
    return json({ error: 'Email sending is not configured (missing RESEND_API_KEY)' }, 500);
  }

  const token = await ensureQuotePublicToken(quote, env);
  const replyUrl = buildQuoteReplyUrl(quoteId, token);
  const sender = resolveSenderIdentity(body.sender_id || body.from);
  const lang = (body.language || quote.language || 'en').toLowerCase() === 'es' ? 'es' : 'en';

  const mail = buildQuoteClarificationEmail({
    quote: { ...quote, public_token: token },
    messageText,
    sender,
    language: lang,
    replyUrl,
  });

  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + env.RESEND_API_KEY,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: mail.from,
      reply_to: mail.reply_to,
      to: [quote.email],
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    console.error('Resend quote clarification failed:', res.status, errText);
    return json({ error: `Email delivery failed (${res.status})` }, 502);
  }

  const threadRow = await getOrCreateQuoteSupportThread(quote, env, 'replied');
  const mapped = mapSupportMessageRow(threadRow);
  const nowIso = new Date().toISOString();
  const nextMessages = [
    ...mapped.messages,
    {
      role: 'staff',
      text: messageText,
      sender_label: sender.name,
      sender_email: sender.email,
      channel: 'email',
      at: nowIso,
    },
  ];

  await env.DB.prepare(`
    UPDATE support_messages
    SET messages_json = ?,
        status = 'replied',
        last_reply_from = ?,
        last_replied_at = datetime('now'),
        updated_at = datetime('now')
    WHERE id = ?
  `).bind(JSON.stringify(nextMessages), sender.email, threadRow.id).run();

  const updated = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(threadRow.id).first();
  return json({
    ok: true,
    thread: mapSupportMessageRow(updated),
    reply_url: replyUrl,
    sent_from: sender.email,
  }, 200);
}

async function getQuotePublicThread(quoteId, request, env) {
  const url = new URL(request.url);
  const token = url.searchParams.get('t') || '';
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(quoteId).first();
  if (!quote) return json({ error: 'Not found' }, 404);
  if (!quote.public_token || token !== quote.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }

  const [itemsByQuote, threadRow] = await Promise.all([
    getQuoteItems(env, [quoteId]),
    env.DB.prepare('SELECT * FROM support_messages WHERE quote_id = ? ORDER BY id DESC LIMIT 1').bind(quoteId).first(),
  ]);
  const rawItems = itemsByQuote[quoteId] || [];
  const mappedItems = rawItems.map((i) => ({
    name: quoteItemDisplayName(i),
    qty: quoteItemQty(i),
  }));
  const thread = threadRow ? mapSupportMessageRow(threadRow) : null;
  const canPay = quote.quoted_price != null && quote.status !== 'archived' && quote.status !== 'converted' && !quote.deposit_paid_at;

  return json({
    id: Number(quote.id),
    customer_name: quote.customer_name,
    occasion: quote.occasion || null,
    desired_date: quote.desired_date || null,
    language: (quote.language || 'en').toLowerCase() === 'es' ? 'es' : 'en',
    status: quote.status,
    has_price: quote.quoted_price != null,
    quoted_price: quote.quoted_price != null ? Number(quote.quoted_price) : null,
    pay_url: canPay ? buildPayUrl(quoteId, quote.public_token) : null,
    items: mappedItems,
    inspiration: parseQuoteInspiration(quote.inspiration),
    reference_image_url: quote.reference_image_url || null,
    messages: thread ? thread.messages : [],
  }, 200);
}

async function postQuotePublicReply(quoteId, request, env, ctx) {
  let body;
  try { body = await request.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const token = String(body.token || new URL(request.url).searchParams.get('t') || '').trim();
  const quote = await env.DB.prepare(
    `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
  ).bind(quoteId).first();
  if (!quote) return json({ error: 'Not found' }, 404);
  if (!quote.public_token || token !== quote.public_token) {
    return json({ error: 'Invalid token' }, 403);
  }
  if (quote.status === 'archived') {
    return json({ error: 'This quote is no longer active.' }, 400);
  }

  const cleanMsg = String(body.message || '').trim().slice(0, 2000);
  const validUrls = sanitizeQuoteImageUrls(body.image_urls, env);
  if (!cleanMsg && validUrls.length === 0) {
    return json({ error: 'Please write a reply or attach a photo.' }, 400);
  }

  const threadRow = await getOrCreateQuoteSupportThread(quote, env, 'new');
  const mapped = mapSupportMessageRow(threadRow);
  const nowIso = new Date().toISOString();
  const entry = {
    role: 'customer',
    text: cleanMsg || (quote.language === 'es' ? '(Subió foto de inspiración)' : '(Uploaded inspiration photo)'),
    channel: 'web',
    at: nowIso,
    ...(validUrls.length ? { images: validUrls } : {}),
  };
  const nextMessages = [...mapped.messages, entry];

  await env.DB.prepare(`
    UPDATE support_messages
    SET messages_json = ?,
        status = 'new',
        updated_at = datetime('now')
    WHERE id = ?
  `).bind(JSON.stringify(nextMessages), threadRow.id).run();

  const nextInspiration = await appendImagesToQuoteInspiration(quote, validUrls, env);

  const preview = entry.text.length > 180 ? entry.text.slice(0, 177) + '…' : entry.text;
  const tgMsg = [
    `💬 <b>Quote #${quoteId} Reply</b> (${quote.customer_name})`,
    preview,
    validUrls.length ? `📸 ${validUrls.length} new photo(s) attached to Quote #${quoteId}` : '',
    `🔗 https://muy-rico.com/admin/`,
  ].filter(Boolean).join('\n');

  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(notifyTelegram(env, tgMsg));
  } else {
    await notifyTelegram(env, tgMsg);
  }

  return json({ ok: true, messages: nextMessages, inspiration: nextInspiration }, 200);
}

async function handleInboundEmail(message, env, ctx) {
  let rawBuffer;
  try {
    rawBuffer = await new Response(message.raw).arrayBuffer();
  } catch (err) {
    console.error('Failed to buffer inbound email:', err);
    return;
  }

  let parsed;
  try {
    parsed = await PostalMime.parse(rawBuffer);
  } catch (err) {
    console.error('PostalMime parse failed:', err);
    parsed = { subject: message.headers?.get('subject') || '', text: '', html: '', attachments: [] };
  }

  const subject = parsed.subject || message.headers?.get('subject') || '';
  const target = parseInboundRoutingTarget({ to: message.to, subject });
  const forwardTo = resolveForwardDestination(target.baseRecipient);

  const skipIngest = isAutoResponderEmail({ from: message.from, headers: message.headers });
  if (!skipIngest) {
    try {
      const rawText = parsed.text || stripHtmlToText(parsed.html || '');
      const cleanText = stripQuotedEmailReply(rawText);

      // Upload up to 5 image attachments to R2
      const uploadedUrls = [];
      const r2Id = env.R2_PUBLIC_ID || '71c703c51efd43de8dde4439bd02a8af';
      const atts = Array.isArray(parsed.attachments) ? parsed.attachments : [];
      for (const att of atts) {
        if (uploadedUrls.length >= 5) break;
        const mime = String(att.mimeType || '').toLowerCase();
        if (!mime.startsWith('image/')) continue;
        const content = att.content;
        const byteLength = content?.byteLength ?? content?.length ?? 0;
        if (!byteLength || byteLength > MAX_IMG_BYTES) continue;
        const ext = (mime.split('/')[1] || 'jpg').split(';')[0].replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '') || 'jpg';
        const key = `quotes/email-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
        await env.IMAGES_BUCKET.put(key, content, { httpMetadata: { contentType: mime } });
        uploadedUrls.push(`https://pub-${r2Id}.r2.dev/${key}`);
      }

      if (cleanText || uploadedUrls.length > 0) {
        const senderEmail = String(parsed.from?.address || message.from || '').trim().toLowerCase();
        const senderName = String(parsed.from?.name || senderEmail.split('@')[0] || 'Customer').trim().slice(0, 120);

        let linkedQuote = null;
        let threadRow = null;

        if (target.quoteId) {
          linkedQuote = await env.DB.prepare(
            `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
          ).bind(target.quoteId).first();
          if (linkedQuote) {
            threadRow = await getOrCreateQuoteSupportThread(linkedQuote, env, 'new');
          }
        }

        if (!threadRow && target.threadId) {
          threadRow = await env.DB.prepare(
            'SELECT * FROM support_messages WHERE id = ?'
          ).bind(target.threadId).first();
          if (threadRow?.quote_id) {
            linkedQuote = await env.DB.prepare(
              `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
            ).bind(threadRow.quote_id).first();
          }
        }

        if (!threadRow && senderEmail) {
          threadRow = await env.DB.prepare(
            "SELECT * FROM support_messages WHERE LOWER(customer_email) = ? AND status != 'archived' ORDER BY updated_at DESC, id DESC LIMIT 1"
          ).bind(senderEmail).first();
          if (threadRow?.quote_id) {
            linkedQuote = await env.DB.prepare(
              `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE id = ?`
            ).bind(threadRow.quote_id).first();
          }
        }

        if (!threadRow && senderEmail) {
          linkedQuote = await env.DB.prepare(
            `SELECT ${QUOTE_FIELDS.join(', ')} FROM cake_quotes WHERE LOWER(email) = ? AND status != 'archived' ORDER BY updated_at DESC, id DESC LIMIT 1`
          ).bind(senderEmail).first();
          if (linkedQuote) {
            threadRow = await getOrCreateQuoteSupportThread(linkedQuote, env, 'new');
          }
        }

        if (!threadRow) {
          const ins = await env.DB.prepare(`
            INSERT INTO support_messages
              (customer_name, customer_email, topic, page_path, language, status, messages_json)
            VALUES (?, ?, 'general', '/email', 'en', 'new', '[]')
          `).bind(senderName, senderEmail || 'unknown@example.com').run();
          threadRow = await env.DB.prepare('SELECT * FROM support_messages WHERE id = ?').bind(Number(ins.meta.last_row_id)).first();
        }

        const mapped = mapSupportMessageRow(threadRow);
        const nowIso = new Date().toISOString();
        const entry = {
          role: 'customer',
          text: cleanText || '(Sent photo attachment)',
          channel: 'email',
          at: nowIso,
          ...(uploadedUrls.length ? { images: uploadedUrls } : {}),
        };
        const nextMessages = [...mapped.messages, entry];

        await env.DB.prepare(`
          UPDATE support_messages
          SET messages_json = ?,
              status = 'new',
              updated_at = datetime('now')
          WHERE id = ?
        `).bind(JSON.stringify(nextMessages), threadRow.id).run();

        if (linkedQuote && uploadedUrls.length > 0) {
          await appendImagesToQuoteInspiration(linkedQuote, uploadedUrls, env);
        }

        const tag = linkedQuote ? `Quote #${linkedQuote.id}` : `Thread #${threadRow.id}`;
        const snippet = entry.text.length > 180 ? entry.text.slice(0, 177) + '…' : entry.text;
        const tgMsg = [
          `📧 <b>Email Reply Synced — ${tag}</b> (${mapped.customer_name})`,
          snippet,
          uploadedUrls.length ? `📸 ${uploadedUrls.length} photo(s) attached` : '',
          `🔗 https://muy-rico.com/admin/`,
        ].filter(Boolean).join('\n');

        if (ctx && typeof ctx.waitUntil === 'function') {
          ctx.waitUntil(notifyTelegram(env, tgMsg));
        } else {
          await notifyTelegram(env, tgMsg);
        }
      }
    } catch (err) {
      console.error('Inbound email ingest error:', err);
    }
  }

  try {
    await message.forward(forwardTo);
  } catch (fwdErr) {
    console.error('Email forward failed:', fwdErr);
  }
}

// Exported for unit tests — see tests/row-to-quote.test.js
export { rowToQuote, handleInboundEmail };
