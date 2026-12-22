export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === "OPTIONS") {
      return new Response(null, {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Stripe-Signature, X-Webhook-Secret",
        },
      });
    }

    try {
      const qpay = path.match(/^\/quote\/(\d+)\/payable$/);
      if (qpay && request.method === "GET") {
        return await handleQuoteDepositPayable(Number(qpay[1]), request, env);
      }
      if (path === "/quote-deposit/checkout" && request.method === "POST") {
        return await handleQuoteDepositCheckout(request, env);
      }
      if (path === "/quote-deposit/paypal-capture" && request.method === "POST") {
        return await handleQuoteDepositPayPalCapture(request, env);
      }
      const ipay = path.match(/^\/invoice\/(\d+)\/payable$/);
      if (ipay && request.method === "GET") {
        return await handleInvoicePayable(Number(ipay[1]), request, env);
      }
      if (path === "/invoice/checkout" && request.method === "POST") {
        return await handleInvoiceCheckout(request, env);
      }
      if (path === "/invoice/paypal-capture" && request.method === "POST") {
        return await handleInvoicePayPalCapture(request, env);
      }
      const opay = path.match(/^\/order\/(\d+)\/payable$/);
      if (opay && request.method === "GET") {
        return await handleOrderPayable(Number(opay[1]), request, env);
      }
      if (path === "/order/checkout" && request.method === "POST") {
        return await handleOrderCheckout(request, env);
      }
      if (path === "/order/paypal-capture" && request.method === "POST") {
        return await handleOrderPayPalCapture(request, env);
      }
      if (path === "/paypal-client-id" && request.method === "GET") {
        const enabled = String(env.PAYPAL_ENABLED ?? "1").trim() !== "0";
        return json({ clientId: enabled ? (env.PAYPAL_CLIENT_ID || "") : "", enabled });
      }
      if (path === "/webhook/stripe" && request.method === "POST") {
        return await handleStripeWebhook(request, env);
      }
      if (path === "/webhook/paypal" && request.method === "POST") {
        return await handlePayPalWebhook(request, env);
      }
      if (path === "/success" && request.method === "GET") {
        return successPage(url);
      }
      if (path === "/cancel" && request.method === "GET") {
        return cancelPage();
      }
      if (path === "/stripe-config" && request.method === "GET") {
        return json({ publishableKey: env.STRIPE_PUBLISHABLE_KEY || "" });
      }
      if (path === "/create-payment-intent" && request.method === "POST") {
        return await handleCreatePaymentIntent(request, env);
      }
      if (path === "/paypal/capture" && request.method === "POST") {
        return await handlePayPalCapture(request, env);
      }
      if (path === "/terminal/config" && request.method === "GET") {
        return handleTerminalConfig(request, env);
      }
      if (path === "/terminal/readers" && request.method === "GET") {
        return await handleTerminalListReaders(request, url, env);
      }
      if (path === "/terminal/readers" && request.method === "POST") {
        return await handleTerminalRegisterReader(request, env);
      }
      if (path === "/terminal/process-payment" && request.method === "POST") {
        return await handleTerminalProcessPayment(request, env);
      }
      if (path === "/terminal/payment-status" && request.method === "GET") {
        return await handleTerminalPaymentStatus(request, url, env);
      }
      if (path === "/terminal/cancel-action" && request.method === "POST") {
        return await handleTerminalCancelAction(request, env);
      }
      if (path === "/terminal/simulate-present" && request.method === "POST") {
        return await handleTerminalSimulatePresent(request, env);
      }
      if (path === "/terminal/tipping-config" && request.method === "GET") {
        return await handleTerminalGetTippingConfig(request, url, env);
      }
      if (path === "/terminal/tipping-config" && request.method === "POST") {
        return await handleTerminalSyncTippingConfig(request, env);
      }
      if (path === "/stripe-domains/ensure" && request.method === "POST") {
        return await handleEnsureStripePaymentMethodDomains(env);
      }
      if (path === "/health/payments" && request.method === "GET") {
        return await handlePaymentHealth(request, env);
      }
      if (path === "/refund" && request.method === "POST") {
        return await handleOrderRefund(request, env);
      }
    } catch (err) {
      console.error("checkout worker error:", err);
      return json({ error: String(err && err.message || err) }, 500);
    }

    return new Response("Not found", { status: 404 });
  },
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

// Worker-to-worker: prefer the ORDERS_API service binding (direct, no edge hop,
// no 1042 block). Fall back to the public URL only if the binding is missing.
function ordersApiFetch(env, path, init = {}) {
  const headers = { ...(init.headers || {}), "X-Webhook-Secret": env.PAYMENT_WEBHOOK_SECRET || "" };
  if (env.ORDERS_API) {
    return env.ORDERS_API.fetch("https://orders-internal" + path, { ...init, headers });
  }
  const base = env.ORDERS_API_BASE || "https://muy-rico-orders-api.bexgarcia0208.workers.dev";
  return fetch(base + path, { ...init, headers });
}

async function handleStripeWebhook(request, env) {
  const sig = request.headers.get("Stripe-Signature") || "";
  const rawBody = await request.text();
  const secret = env.STRIPE_WEBHOOK_SECRET;
  if (!secret) return json({ error: "webhook secret not configured" }, 500);

  // Verify signature: t=<ts>,v1=<hmac>[,v1=<hmac>...]
  // Stripe emits one v1 per candidate secret while a secret rotation is in flight,
  // so we must accept if ANY v1 matches. Keeping only the last one would reject
  // valid deliveries signed with the outgoing secret.
  const parts = {};
  const v1s = [];
  sig.split(",").forEach((p) => {
    const idx = p.indexOf("=");
    if (idx === -1) return;
    const k = p.slice(0, idx).trim();
    const v = p.slice(idx + 1).trim();
    if (!k) return;
    if (k === "v1") v1s.push(v);
    else parts[k] = v;
  });
  if (!parts.t || v1s.length === 0) return new Response("Invalid signature", { status: 400 });

  // Replay protection: reject signatures older than 5 minutes
  const TIMESTAMP_TOLERANCE = 300;
  const eventTime = parseInt(parts.t, 10);
  if (isNaN(eventTime) || Math.abs(Date.now() / 1000 - eventTime) > TIMESTAMP_TOLERANCE) {
    return new Response("Invalid signature", { status: 400 });
  }

  const signedPayload = parts.t + "." + rawBody;
  const expected = await hmacSha256(secret, signedPayload);
  const matches = v1s.some((candidate) => timingSafeEqualStr(expected, candidate));
  if (!matches) return new Response("Invalid signature", { status: 400 });

  let event;
  try { event = JSON.parse(rawBody); } catch { return new Response("Bad JSON", { status: 400 }); }

  // Only reconcile completed checkout sessions
  if (event.type === "checkout.session.completed" || event.type === "payment_intent.succeeded") {
    const obj = event.data && event.data.object ? event.data.object : {};
    const meta = obj.metadata || {};

    // Quote deposits: only checkout sessions carry deposit metadata
    if (event.type === "checkout.session.completed" && meta.kind === "quote_deposit") {
      const subMethod = await extractStripeSubMethod(event, obj, env);
      const ok = await markQuoteDepositPaid(env, {
        id: Number(meta.quote_id), token: meta.token, method: "stripe",
        subMethod, ref: obj.id, amountCents: obj.amount_total,
      });
      return ok ? json({ received: true }) : json({ error: "deposit-paid failed" }, 500);
    }

    // Invoice payments: checkout sessions carry invoice metadata
    if (event.type === "checkout.session.completed" && meta.kind === "invoice") {
      const subMethod = await extractStripeSubMethod(event, obj, env);
      const ok = await markInvoicePaid(env, {
        id: Number(meta.invoice_id), token: meta.token, method: "stripe",
        subMethod, ref: obj.id, amountCents: obj.amount_total,
      });
      return ok ? json({ received: true }) : json({ error: "invoice-paid failed" }, 500);
    }

    // Order balance payments: checkout sessions carry order_balance metadata
    if (event.type === "checkout.session.completed" && meta.kind === "order_balance") {
      const subMethod = await extractStripeSubMethod(event, obj, env);
      const ok = await markOrderBalancePaid(env, {
        id: Number(meta.order_id), token: meta.token, method: "stripe",
        subMethod, ref: obj.id, amountCents: obj.amount_total,
      });
      return ok ? json({ received: true }) : json({ error: "balance-paid failed" }, 500);
    }

    // Market Day POS card-present sales (WisePOS E & PocketVendor Tap to Pay)
    if (
      (event.type === "payment_intent.succeeded" || event.type === "charge.succeeded") &&
      meta.kind === "market_sale" &&
      meta.sale_id
    ) {
      const isCharge = event.type === "charge.succeeded";
      const subMethod = isCharge
        ? formatCardSubMethodFromCharge(obj)
        : await extractStripeSubMethod(event, obj, env);
      const settledCents = isCharge
        ? (obj.amount_captured != null && obj.amount_captured > 0 ? obj.amount_captured : obj.amount)
        : (obj.amount_received != null ? obj.amount_received : obj.amount);
      const tipCents = !isCharge && obj.amount_details?.tip?.amount != null
        ? Number(obj.amount_details.tip.amount)
        : Math.max(0, Number(settledCents || 0) - Number(meta.base_amount_cents || obj.amount || 0));
      const paymentIntentId = isCharge ? (obj.payment_intent || obj.id) : obj.id;
      const ok = await markMarketSalePaidViaApi(env, meta.sale_id, {
        paymentIntentId,
        settledCents,
        tipCents,
        subMethod,
      });
      return ok ? json({ received: true }) : json({ error: "market stripe-paid failed" }, 500);
    }

    const orderId = event.type === "checkout.session.completed"
      ? (obj.client_reference_id || (obj.metadata && obj.metadata.order_id))
      : (obj.metadata && obj.metadata.order_id);
    if (!orderId) {
      console.warn(`stripe ${event.type} without order id — ignored`);
      return json({ received: true });
    }

    // Fetch charge details to capture the specific card/instrument used.
    const subMethod = await extractStripeSubMethod(event, obj, env);

    // Pass the amount Stripe actually settled so the API can verify it against
    // the order total before marking paid.
    const settledCents = obj.amount_total != null ? obj.amount_total
      : obj.amount_received != null ? obj.amount_received
      : obj.amount;
    const stripeRef = event.type === "checkout.session.completed"
      ? ((typeof obj.payment_intent === "string" && obj.payment_intent) || obj.id || null)
      : (obj.id || null);
    const ok = await markOrderPaidViaApi(orderId, "stripe", env, subMethod, settledCents, stripeRef);
    if (!ok) return json({ error: "mark-paid failed" }, 500);
  } else if (event.type === "payment_intent.payment_failed") {
    const obj = event.data && event.data.object ? event.data.object : {};
    const meta = obj.metadata || {};
    const err = obj.last_payment_error || {};
    if (meta.order_id && meta.kind !== "market_sale") {
      await notifyInternalPaymentFailure(env, {
        entity_type: "order",
        entity_id: Number(meta.order_id),
        provider: "stripe",
        stage: "webhook",
        error_code: err.decline_code || err.code || "payment_failed",
        error_message: err.message || "Stripe payment failed",
        page: "stripe-webhook",
      });
    }
  } else if (event.type === "checkout.session.async_payment_failed") {
    const obj = event.data && event.data.object ? event.data.object : {};
    const meta = obj.metadata || {};
    let entityType = "order";
    let entityId = Number(obj.client_reference_id || meta.order_id || 0);
    if (meta.kind === "quote_deposit" && meta.quote_id) {
      entityType = "quote";
      entityId = Number(meta.quote_id);
    } else if (meta.kind === "invoice" && meta.invoice_id) {
      entityType = "invoice";
      entityId = Number(meta.invoice_id);
    } else if (meta.kind === "order_balance" && meta.order_id) {
      entityType = "order";
      entityId = Number(meta.order_id);
    }
    if (entityId > 0) {
      await notifyInternalPaymentFailure(env, {
        entity_type: entityType,
        entity_id: entityId,
        provider: "stripe",
        stage: "async_payment_failed",
        error_code: "async_payment_failed",
        error_message: "Stripe async checkout payment failed",
        page: "stripe-webhook",
      });
    }
  } else {
    // Acknowledge but ignore other event types (e.g. checkout.session.async_payment_*)
    console.log("stripe event ignored:", event.type);
  }

  return json({ received: true });
}

// Constant-time compare for hex digests of equal length; unequal lengths bail early
// on length alone, which leaks nothing about the secret's value.
function timingSafeEqualStr(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacSha256(secret, payload) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function markOrderPaidViaApi(orderId, method, env, subMethod = null, amountCents = null, ref = null) {
  try {
    const res = await ordersApiFetch(env, "/api/orders/" + encodeURIComponent(orderId) + "/mark-paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method, sub_method: subMethod, amount_cents: amountCents, ref }),
    });
    if (res.status === 404) {
      console.error("mark-paid 404 for order", orderId);
      return true; // don't retry; order missing
    }
    if (!res.ok) {
      console.error("mark-paid failed", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("mark-paid network error", e);
    return false;
  }
}

async function extractStripeSubMethod(event, obj, env) {
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return null;
  try {
    let chargeId = null;
    if (event.type === "payment_intent.succeeded") {
      chargeId = obj.latest_charge || (obj.charges && obj.charges.data && obj.charges.data[0] && obj.charges.data[0].id);
    } else if (event.type === "checkout.session.completed") {
      // obj is a checkout session — expand payment_intent to get the charge
      const piId = typeof obj.payment_intent === "string" ? obj.payment_intent : null;
      if (piId) {
        const piRes = await fetch("https://api.stripe.com/v1/payment_intents/" + piId, {
          headers: { Authorization: "Bearer " + key },
        });
        const pi = await piRes.json();
        chargeId = pi.latest_charge || (pi.charges && pi.charges.data && pi.charges.data[0] && pi.charges.data[0].id);
      }
    }
    if (!chargeId) return null;
    const chargeRes = await fetch("https://api.stripe.com/v1/charges/" + chargeId, {
      headers: { Authorization: "Bearer " + key },
    });
    const charge = await chargeRes.json();
    const pmd = charge.payment_method_details;
    if (!pmd) return null;
    if (pmd.type === "card_present" && pmd.card_present) {
      return JSON.stringify({
        type: "card_present",
        brand: pmd.card_present.brand || "unknown",
        funding: pmd.card_present.funding || "unknown",
        last4: pmd.card_present.last4 || null,
        read_method: pmd.card_present.read_method || null,
      });
    }
    if (pmd.type === "card" && pmd.card) {
      return JSON.stringify({
        type: "card",
        brand: pmd.card.brand || "unknown",
        funding: pmd.card.funding || "unknown",
        last4: pmd.card.last4 || null,
      });
    }
    return JSON.stringify({ type: pmd.type });
  } catch (e) {
    console.error("extractStripeSubMethod failed:", e);
    return null;
  }
}

function extractPayPalSubMethod(captureData) {
  try {
    const ps = captureData && captureData.payment_source;
    if (!ps) return null;
    if (ps.venmo) {
      return JSON.stringify({ type: "venmo" });
    }
    if (ps.paypal) {
      return JSON.stringify({ type: "paypal_wallet" });
    }
    if (ps.card) {
      return JSON.stringify({
        type: "card",
        brand: ps.card.brand || "unknown",
        funding: ps.card.type ? ps.card.type.toLowerCase() : "unknown",
      });
    }
    return null;
  } catch {
    return null;
  }
}

async function extractPayPalWebhookSubMethod(event, env) {
  try {
    const resource = event.resource || {};
    // PAYMENT.CAPTURE.COMPLETED — resource is a capture; fetch the order to get payment_source.
    const captureId = resource.id;
    if (!captureId) return null;
    const auth = await paypalAuth(env);
    if (!auth) return null;
    const capRes = await fetch(env.PAYPAL_API_BASE + "/v2/payments/captures/" + encodeURIComponent(captureId), {
      headers: { Authorization: "Bearer " + auth },
    });
    if (!capRes.ok) return null;
    const cap = await capRes.json();
    const orderId = cap.supplementary_data && cap.supplementary_data.related_ids && cap.supplementary_data.related_ids.order_id;
    if (!orderId) return null;
    const orderRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(orderId), {
      headers: { Authorization: "Bearer " + auth },
    });
    if (!orderRes.ok) return null;
    const order = await orderRes.json();
    return extractPayPalSubMethod(order);
  } catch (e) {
    console.error("extractPayPalWebhookSubMethod failed:", e);
    return null;
  }
}

async function handlePayPalWebhook(request, env) {
  const body = await request.text();
  const headers = {
    authAlg: request.headers.get("PAYPAL-AUTH-ALGO") || "",
    certUrl: request.headers.get("PAYPAL-CERT-URL") || "",
    transmissionId: request.headers.get("PAYPAL-TRANSMISSION-ID") || "",
    transmissionSig: request.headers.get("PAYPAL-TRANSMISSION-SIG") || "",
    transmissionTime: request.headers.get("PAYPAL-TRANSMISSION-TIME") || "",
  };
  const webhookId = env.PAYPAL_WEBHOOK_ID;
  if (!webhookId) return json({ error: "PAYPAL_WEBHOOK_ID not configured" }, 500);

  // Parse early so a malformed body returns a clean 400 (not a 500 mid-verify)
  let event;
  try { event = JSON.parse(body); } catch { return new Response("Bad JSON", { status: 400 }); }

  // Get OAuth token
  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "paypal auth failed" }, 500);

  const verifyRes = await fetch(env.PAYPAL_API_BASE + "/v1/notifications/verify-webhook-signature", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + auth,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      auth_algorithm: headers.authAlg,
      cert_url: headers.certUrl,
      transmission_id: headers.transmissionId,
      transmission_sig: headers.transmissionSig,
      transmission_time: headers.transmissionTime,
      webhook_id: webhookId,
      webhook_event: event,
    }),
  });
  const verify = await verifyRes.json();
  if (verify.verification_status !== "SUCCESS") {
    console.warn("paypal webhook verification failed:", verify.verification_status);
    return new Response("Invalid signature", { status: 400 });
  }

  const handled = ["CHECKOUT.ORDER.APPROVED", "PAYMENT.CAPTURE.COMPLETED"];
  if (handled.includes(event.event_type)) {
    const resource = event.resource || {};
    const orderId =
      resource.custom_id ||
      (resource.purchase_units &&
        resource.purchase_units[0] &&
        resource.purchase_units[0].custom_id) ||
      (resource.supplementary_data &&
        resource.supplementary_data.related_ids &&
        resource.supplementary_data.related_ids.order_id);
    if (!orderId) {
      console.warn("paypal event without order id — ignored");
      return json({ received: true });
    }
    const quoteRef = parseQuoteCustomId(orderId);
    if (quoteRef) {
      // Only CAPTURE.COMPLETED moves money for quotes. CHECKOUT.ORDER.APPROVED carries
      // the ORDER id as resource.id while the capture uses the CAPTURE id — treating both
      // as paid would trigger false duplicate alerts (or record an uncaptured approval).
      if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
        return json({ received: true });
      }
      const qSubMethod = await extractPayPalWebhookSubMethod(event, env);
      const qAmountCents = Math.round(parseFloat(resource.amount?.value || "0") * 100);
      const ok = await markQuoteDepositPaid(env, {
        id: quoteRef.id, token: quoteRef.token, method: "paypal",
        subMethod: qSubMethod, ref: resource.id || String(orderId), amountCents: qAmountCents,
      });
      return ok ? json({ received: true }) : json({ error: "deposit-paid failed" }, 500);
    }
    const invoiceRef = parseInvoiceCustomId(orderId);
    if (invoiceRef) {
      // Only CAPTURE.COMPLETED moves money (mirrors the quote branch).
      if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
        return json({ received: true });
      }
      const iSubMethod = await extractPayPalWebhookSubMethod(event, env);
      const iAmountCents = Math.round(parseFloat(resource.amount?.value || "0") * 100);
      const ok = await markInvoicePaid(env, {
        id: invoiceRef.id, token: invoiceRef.token, method: "paypal",
        subMethod: iSubMethod, ref: resource.id || String(orderId), amountCents: iAmountCents,
      });
      return ok ? json({ received: true }) : json({ error: "invoice-paid failed" }, 500);
    }
    const orderPayRef = parseOrderPayCustomId(orderId);
    if (orderPayRef) {
      if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
        return json({ received: true });
      }
      const oSubMethod = await extractPayPalWebhookSubMethod(event, env);
      const oAmountCents = Math.round(parseFloat(resource.amount?.value || "0") * 100);
      const ok = await markOrderBalancePaid(env, {
        id: orderPayRef.id, token: orderPayRef.token, method: "paypal",
        subMethod: oSubMethod, ref: resource.id || String(orderId), amountCents: oAmountCents,
      });
      return ok ? json({ received: true }) : json({ error: "balance-paid failed" }, 500);
    }
    // Regular orders: only a completed capture moves money. An approval event
    // (CHECKOUT.ORDER.APPROVED) must NOT mark the order paid — mirror the
    // quote/invoice branches above.
    if (event.event_type !== "PAYMENT.CAPTURE.COMPLETED") {
      return json({ received: true });
    }
    const subMethod = await extractPayPalWebhookSubMethod(event, env);
    const orderAmountCents = Math.round(parseFloat(resource.amount?.value || "0") * 100);
    const ppWebhookRef = resource.id || null;
    const ok = await markOrderPaidViaApi(orderId, "paypal", env, subMethod, orderAmountCents, ppWebhookRef);
    if (!ok) return json({ error: "mark-paid failed" }, 500);
  } else {
    console.log("paypal event ignored:", event.event_type);
  }

  return json({ received: true });
}

async function paypalAuth(env) {
  const basic = btoa(env.PAYPAL_CLIENT_ID + ":" + env.PAYPAL_CLIENT_SECRET);
  try {
    const res = await fetch(env.PAYPAL_API_BASE + "/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: "Basic " + basic,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "grant_type=client_credentials",
    });
    const j = await res.json();
    return j.access_token || null;
  } catch (e) {
    console.error("paypal auth error", e);
    return null;
  }
}

async function handleCreatePaymentIntent(request, env) {
  const body = await request.json();
  const orderId = body.orderId;
  if (!orderId) return json({ error: "orderId required" }, 400);

  const key = env.STRIPE_SECRET_KEY;
  if (!key) return json({ error: "STRIPE_SECRET_KEY not set" }, 500);

  const payableRes = await ordersApiFetch(env, "/api/orders/" + encodeURIComponent(orderId) + "/payable");

  if (!payableRes.ok) {
    console.error("payable lookup failed", payableRes.status);
    return json({ error: "Order not found or unavailable" }, payableRes.status);
  }

  const order = await payableRes.json();

  if (order.payment_status === 'paid') return json({ error: "Order already paid" }, 409);
  if (order.status !== 'awaiting_payment') return json({ error: "Order not in payable state" }, 409);

  const params = new URLSearchParams();
  params.append("amount", String(order.total_cents));
  params.append("currency", "usd");
  params.append("automatic_payment_methods[enabled]", "true");
  params.append("metadata[order_id]", String(orderId));
  params.append("metadata[source]", "website");
  if (order.email) params.append("receipt_email", order.email);

  const res = await fetch("https://api.stripe.com/v1/payment_intents", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params,
  });
  const pi = await res.json();
  if (pi.error) {
    await notifyInternalPaymentFailure(env, {
      entity_type: "order",
      entity_id: Number(orderId),
      provider: "stripe",
      stage: "create_intent",
      error_code: pi.error.code || "create_intent_error",
      error_message: pi.error.message || "Could not create PaymentIntent",
      page: "checkout-worker",
    });
    return json({ error: pi.error.message }, 400);
  }
  return json({ clientSecret: pi.client_secret });
}

async function handlePayPalCapture(request, env) {
  const body = await request.json();
  const { paypalOrderId, orderId } = body;
  if (!paypalOrderId || !orderId) return json({ error: "paypalOrderId and orderId required" }, 400);

  const payableRes = await ordersApiFetch(env, "/api/orders/" + encodeURIComponent(orderId) + "/payable");

  if (!payableRes.ok) {
    console.error("payable lookup failed", payableRes.status);
    return json({ error: "Order not found or unavailable" }, payableRes.status);
  }

  const order = await payableRes.json();
  if (order.payment_status === 'paid') return json({ error: "Order already paid" }, 409);
  if (order.status !== 'awaiting_payment') return json({ error: "Order not in payable state" }, 409);

  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "paypal auth failed" }, 500);

  // Verify the PayPal order amount matches D1 BEFORE capturing any funds
  const orderRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), {
    headers: { Authorization: "Bearer " + auth },
  });
  const paypalOrder = await orderRes.json();
  if (!orderRes.ok) {
    console.error("paypal order lookup failed", JSON.stringify(paypalOrder));
    await notifyInternalPaymentFailure(env, {
      entity_type: "order",
      entity_id: Number(orderId),
      provider: "paypal",
      stage: "lookup",
      error_code: paypalOrder?.details?.[0]?.issue || paypalOrder?.name || "paypal_lookup_failed",
      error_message: paypalOrder?.details?.[0]?.description || paypalOrder?.message || "Could not verify PayPal order",
      page: "checkout-worker",
    });
    return json({ error: "Could not verify PayPal order" }, 400);
  }
  const ppCents = Math.round(parseFloat(paypalOrder.purchase_units?.[0]?.amount?.value || "0") * 100);
  if (ppCents !== order.total_cents) {
    console.error(`paypal amount mismatch — refusing capture: D1=${order.total_cents}, paypal=${ppCents}, order=${orderId}`);
    return json({ error: "Amount mismatch" }, 400);
  }
  // Also confirm the PayPal order is linked to this Muy Rico order
  const ppCustomId = paypalOrder.purchase_units?.[0]?.custom_id || "";
  if (ppCustomId && ppCustomId !== String(orderId)) {
    console.error(`paypal custom_id mismatch: ${ppCustomId} != ${orderId}`);
    return json({ error: "Order mismatch" }, 400);
  }

  const captureRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + auth,
      "Content-Type": "application/json",
    },
  });
  const captureData = await captureRes.json();

  if (!captureRes.ok || captureData.status !== "COMPLETED") {
    console.error("paypal capture failed", JSON.stringify(captureData));
    await notifyInternalPaymentFailure(env, {
      entity_type: "order",
      entity_id: Number(orderId),
      provider: "paypal",
      stage: "capture",
      error_code: captureData?.details?.[0]?.issue || captureData?.name || "capture_failed",
      error_message: captureData?.details?.[0]?.description || captureData?.message || "PayPal capture failed",
      page: "checkout-worker",
    });
    return json({ error: captureData.message || "Capture failed" }, 400);
  }

  const subMethod = extractPayPalSubMethod(captureData);
  const ppCaptureRef = captureData.purchase_units?.[0]?.payments?.captures?.[0]?.id || paypalOrderId;
  const ok = await markOrderPaidViaApi(orderId, "paypal", env, subMethod, ppCents, ppCaptureRef);
  if (!ok) return json({ error: "mark-paid failed" }, 500);

  return json({ ok: true });
}

function htmlEscape(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

function successPage(url) {
  // Never reflect a query param raw into HTML — escape it.
  const token = htmlEscape((url.searchParams.get("token") || "").slice(0, 12));
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Complete — Muy Rico</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#faf7f2;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;color:#333}
  .card{background:#fff;padding:48px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);text-align:center;max-width:400px}
  h1{font-size:28px;margin:0 0 8px;color:#2d7a46}
  p{color:#666;margin:8px 0;line-height:1.5}
  .btn{display:inline-block;margin-top:24px;padding:12px 32px;background:#2d7a46;color:#fff;text-decoration:none;border-radius:8px}
</style></head>
<body>
<div class="card">
  <h1>Payment Complete</h1>
  <p>Your order has been placed and your payment was successful.</p>
  <p style="font-size:14px;color:#999">PayPal Ref: ${token}…</p>
  <a class="btn" href="https://muy-rico.bexgarcia0208.workers.dev">Back to Muy Rico</a>
</div>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html;charset=utf-8", "Access-Control-Allow-Origin": "*" },
  });
}

function cancelPage() {
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Payment Cancelled — Muy Rico</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#faf7f2;display:flex;justify-content:center;align-items:center;min-height:100vh;margin:0;color:#333}
  .card{background:#fff;padding:48px;border-radius:12px;box-shadow:0 2px 12px rgba(0,0,0,.08);text-align:center;max-width:400px}
  h1{font-size:28px;margin:0 0 8px;color:#c0392b}
  p{color:#666;margin:8px 0;line-height:1.5}
  .btn{display:inline-block;margin-top:24px;padding:12px 32px;background:#2d7a46;color:#fff;text-decoration:none;border-radius:8px}
</style></head>
<body>
<div class="card">
  <h1>Payment Cancelled</h1>
  <p>Your payment was not completed. You can try again whenever you're ready.</p>
  <a class="btn" href="https://muy-rico.bexgarcia0208.workers.dev">Back to Muy Rico</a>
</div>
</body>
</html>`;
  return new Response(html, {
    headers: { "Content-Type": "text/html;charset=utf-8", "Access-Control-Allow-Origin": "*" },
  });
}

// ─── Quote deposits (see docs/superpowers/specs/2026-09-03-quote-deposit-payment-design.md) ───
// NOTE: kept in sync with orders/workers/quote-deposit-lib.js (workers can't share code).

function encodeQuoteCustomId(quoteId, token) {
  return `q${quoteId}:${token}`;
}

function parseQuoteCustomId(s) {
  const m = typeof s === "string" ? s.match(/^q(\d+):([0-9a-f]{32})$/) : null;
  return m ? { id: Number(m[1]), token: m[2] } : null;
}

function encodeInvoiceCustomId(invoiceId, token) {
  return `i${invoiceId}:${token}`;
}

function parseInvoiceCustomId(s) {
  const m = typeof s === "string" ? s.match(/^i(\d+):([0-9a-f]{32})$/) : null;
  return m ? { id: Number(m[1]), token: m[2] } : null;
}

function encodeOrderPayCustomId(orderId, token) {
  return `o${orderId}:${token}`;
}

function parseOrderPayCustomId(s) {
  const m = typeof s === "string" ? s.match(/^o(\d+):([0-9a-f]{32})$/) : null;
  return m ? { id: Number(m[1]), token: m[2] } : null;
}

function allowedPayModes(paymentOptions) {
  if (paymentOptions === "full") return ["full"];
  if (paymentOptions === "deposit") return ["deposit"];
  return ["deposit", "full"];
}

function fetchQuotePayable(env, id, token) {
  return ordersApiFetch(env, "/api/quotes/" + encodeURIComponent(id) +
    "/payable-deposit?t=" + encodeURIComponent(token));
}

async function handleQuoteDepositPayable(id, request, env) {
  const token = new URL(request.url).searchParams.get("t") || "";
  if (!token) return json({ error: "Missing token" }, 403);
  const res = await fetchQuotePayable(env, id, token);
  return new Response(await res.text(), {
    status: res.status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

function fetchInvoicePayable(env, id, token) {
  return ordersApiFetch(env, "/api/invoices/" + encodeURIComponent(id) +
    "/payable?t=" + encodeURIComponent(token));
}

async function handleInvoicePayable(id, request, env) {
  const token = new URL(request.url).searchParams.get("t") || "";
  if (!token) return json({ error: "Missing token" }, 403);
  const res = await fetchInvoicePayable(env, id, token);
  return new Response(await res.text(), {
    status: res.status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

function fetchOrderPayable(env, id, token) {
  return ordersApiFetch(env, "/api/public/orders/" + encodeURIComponent(id) +
    "/balance?t=" + encodeURIComponent(token));
}

async function handleOrderPayable(id, request, env) {
  const token = new URL(request.url).searchParams.get("t") || "";
  if (!token) return json({ error: "Missing token" }, 403);
  const res = await fetchOrderPayable(env, id, token);
  return new Response(await res.text(), {
    status: res.status,
    headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
  });
}

// Load the payable order for payment creation; returns { order } or { err: Response }.
async function loadPayableOrder(env, id, token) {
  const res = await fetchOrderPayable(env, id, token);
  if (!res.ok) return { err: json({ error: "Order balance not payable" }, res.status) };
  const order = await res.json();
  if (order.paid || order.status === "cancelled") {
    return { err: json({ error: "Order already settled" }, 409) };
  }
  return { order };
}

// Load the payable invoice for payment creation; returns { invoice } or { err: Response }.
async function loadPayableInvoice(env, id, token) {
  const res = await fetchInvoicePayable(env, id, token);
  if (!res.ok) return { err: json({ error: "Invoice not payable" }, res.status) };
  const invoice = await res.json();
  if (invoice.paid || invoice.status === "converted" || invoice.status === "void") {
    return { err: json({ error: "Invoice already settled" }, 409) };
  }
  return { invoice };
}

async function handleInvoiceCheckout(request, env) {
  const { id, token, origin, mode } = await request.json();
  if (!id || !token) return json({ error: "id and token required" }, 400);
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return json({ error: "STRIPE_SECRET_KEY not set" }, 500);

  const { invoice, err } = await loadPayableInvoice(env, id, token);
  if (err) return err;

  const allowed = allowedPayModes(invoice.payment_options);
  if (mode !== undefined && !allowed.includes(mode)) {
    return json({ error: "Payment mode not allowed for this invoice" }, 400);
  }
  const chargeMode = mode || allowed[0];

  const ALLOWED_ORIGINS = ["https://muy-rico.com", "https://www.muy-rico.com", "https://muyrico.bexgarcia0208.workers.dev"];
  const base = ALLOWED_ORIGINS.includes(origin) ? origin : "https://muy-rico.com";
  const pageUrl = `${base}/pay-invoice.html?inv=${id}&t=${encodeURIComponent(token)}`;
  const chargeCents = chargeMode === "full" ? invoice.total_cents : invoice.deposit_cents;

  const params = new URLSearchParams();
  params.append("line_items[0][price_data][currency]", "usd");
  params.append("line_items[0][price_data][product_data][name]",
    chargeMode === "full"
      ? `Muy Rico — ${invoice.number} Full Payment`
      : `Muy Rico — ${invoice.number} Deposit (50%)`);
  params.append("line_items[0][price_data][unit_amount]", String(chargeCents));
  params.append("line_items[0][quantity]", "1");
  params.append("mode", "payment");
  params.append("client_reference_id", encodeInvoiceCustomId(id, token));
  params.append("metadata[kind]", "invoice");
  params.append("metadata[invoice_id]", String(id));
  params.append("metadata[token]", token);
  params.append("metadata[mode]", chargeMode);
  params.append("success_url", pageUrl + "&paid=stripe");
  params.append("cancel_url", pageUrl);

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params,
  });
  const session = await res.json();
  if (session.error) return json({ error: session.error.message }, 400);
  return json({ url: session.url });
}

async function handleInvoicePayPalCapture(request, env) {
  const { id, token, paypalOrderId, mode } = await request.json();
  if (!id || !token || !paypalOrderId) return json({ error: "id, token and paypalOrderId required" }, 400);

  const { invoice, err } = await loadPayableInvoice(env, id, token);
  if (err) return err;

  const allowed = allowedPayModes(invoice.payment_options);
  if (mode !== undefined && !allowed.includes(mode)) {
    return json({ error: "Payment mode not allowed for this invoice" }, 400);
  }
  const chargeMode = mode || allowed[0];

  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "paypal auth failed" }, 500);

  const orderRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), {
    headers: { Authorization: "Bearer " + auth },
  });
  const paypalOrder = await orderRes.json();
  if (!orderRes.ok) {
    console.error("paypal invoice order lookup failed", JSON.stringify(paypalOrder));
    return json({ error: "Could not verify PayPal order" }, 400);
  }
  const ppCents = Math.round(parseFloat(paypalOrder.purchase_units?.[0]?.amount?.value || "0") * 100);
  const ppCurrency = paypalOrder.purchase_units?.[0]?.amount?.currency_code || "";
  if (ppCurrency !== "USD") {
    console.error(`invoice currency mismatch: ${ppCurrency} invoice=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  const expectedCents = chargeMode === "full" ? invoice.total_cents : invoice.deposit_cents;
  if (ppCents !== expectedCents) {
    console.error(`invoice amount mismatch: expected=${expectedCents} paypal=${ppCents} invoice=${id} mode=${chargeMode}`);
    return json({ error: "Amount mismatch" }, 400);
  }
  const ppCustomId = paypalOrder.purchase_units?.[0]?.custom_id || "";
  if (ppCustomId !== encodeInvoiceCustomId(id, token)) {
    console.error(`invoice custom_id mismatch: ${ppCustomId}`);
    return json({ error: "Invoice mismatch" }, 400);
  }

  const captureRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
    method: "POST",
    headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
  });
  const captureData = await captureRes.json();
  if (!captureRes.ok || captureData.status !== "COMPLETED") {
    console.error("paypal invoice capture failed", JSON.stringify(captureData));
    await notifyInternalPaymentFailure(env, {
      entity_type: "invoice",
      entity_id: Number(id),
      provider: "paypal",
      stage: "capture",
      error_code: captureData?.details?.[0]?.issue || captureData?.name || "capture_failed",
      error_message: captureData?.details?.[0]?.description || captureData?.message || "PayPal invoice capture failed",
      page: "checkout-worker",
    });
    return json({ error: captureData.message || "Capture failed" }, 400);
  }

  const capture = captureData.purchase_units?.[0]?.payments?.captures?.[0] || {};
  if ((capture.amount?.currency_code || "USD") !== "USD") {
    console.error(`invoice capture currency mismatch: ${capture.amount?.currency_code} invoice=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  const captureId = capture.id || paypalOrderId;
  const amountCents = Math.round(parseFloat(capture.amount?.value || "0") * 100) || expectedCents;
  const ok = await markInvoicePaid(env, {
    id, token, method: "paypal",
    subMethod: extractPayPalSubMethod(captureData),
    ref: captureId, amountCents,
  });
  if (!ok) return json({ error: "invoice-paid failed" }, 500);
  return json({ ok: true });
}

async function handleOrderCheckout(request, env) {
  const { id, token, origin } = await request.json();
  if (!id || !token) return json({ error: "id and token required" }, 400);
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return json({ error: "STRIPE_SECRET_KEY not set" }, 500);

  const { order, err } = await loadPayableOrder(env, id, token);
  if (err) return err;

  const ALLOWED_ORIGINS = ["https://muy-rico.com", "https://www.muy-rico.com", "https://muyrico.bexgarcia0208.workers.dev"];
  const base = ALLOWED_ORIGINS.includes(origin) ? origin : "https://muy-rico.com";
  const pageUrl = `${base}/pay-order.html?o=${id}&t=${encodeURIComponent(token)}`;

  const params = new URLSearchParams();
  params.append("line_items[0][price_data][currency]", "usd");
  params.append("line_items[0][price_data][product_data][name]", `Muy Rico — Order #${id} Balance`);
  params.append("line_items[0][price_data][unit_amount]", String(order.balanceCents));
  params.append("line_items[0][quantity]", "1");
  params.append("mode", "payment");
  params.append("client_reference_id", encodeOrderPayCustomId(id, token));
  params.append("metadata[kind]", "order_balance");
  params.append("metadata[order_id]", String(id));
  params.append("metadata[token]", token);
  params.append("success_url", pageUrl + "&paid=stripe");
  params.append("cancel_url", pageUrl);

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/x-www-form-urlencoded" },
    body: params,
  });
  const session = await res.json();
  if (session.error) return json({ error: session.error.message }, 400);
  return json({ url: session.url });
}

async function handleOrderPayPalCapture(request, env) {
  const { id, token, paypalOrderId } = await request.json();
  if (!id || !token || !paypalOrderId) return json({ error: "id, token and paypalOrderId required" }, 400);

  const { order, err } = await loadPayableOrder(env, id, token);
  if (err) return err;

  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "paypal auth failed" }, 500);

  const orderRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), {
    headers: { Authorization: "Bearer " + auth },
  });
  const paypalOrder = await orderRes.json();
  if (!orderRes.ok) {
    console.error("paypal order balance lookup failed", JSON.stringify(paypalOrder));
    return json({ error: "Could not verify PayPal order" }, 400);
  }
  const ppCents = Math.round(parseFloat(paypalOrder.purchase_units?.[0]?.amount?.value || "0") * 100);
  const ppCurrency = paypalOrder.purchase_units?.[0]?.amount?.currency_code || "";
  if (ppCurrency !== "USD") {
    console.error(`order balance currency mismatch: ${ppCurrency} order=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  if (ppCents !== order.balanceCents) {
    console.error(`order balance amount mismatch: expected=${order.balanceCents} paypal=${ppCents} order=${id}`);
    return json({ error: "Amount mismatch" }, 400);
  }
  const ppCustomId = paypalOrder.purchase_units?.[0]?.custom_id || "";
  if (ppCustomId !== encodeOrderPayCustomId(id, token)) {
    console.error(`order balance custom_id mismatch: ${ppCustomId}`);
    return json({ error: "Order mismatch" }, 400);
  }

  const captureRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
    method: "POST",
    headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
  });
  const captureData = await captureRes.json();
  if (!captureRes.ok || captureData.status !== "COMPLETED") {
    console.error("paypal order balance capture failed", JSON.stringify(captureData));
    await notifyInternalPaymentFailure(env, {
      entity_type: "order",
      entity_id: Number(id),
      provider: "paypal",
      stage: "capture",
      error_code: captureData?.details?.[0]?.issue || captureData?.name || "capture_failed",
      error_message: captureData?.details?.[0]?.description || captureData?.message || "PayPal balance capture failed",
      page: "checkout-worker",
    });
    return json({ error: captureData.message || "Capture failed" }, 400);
  }

  const capture = captureData.purchase_units?.[0]?.payments?.captures?.[0] || {};
  if ((capture.amount?.currency_code || "USD") !== "USD") {
    console.error(`order balance capture currency mismatch: ${capture.amount?.currency_code} order=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  const captureId = capture.id || paypalOrderId;
  const amountCents = Math.round(parseFloat(capture.amount?.value || "0") * 100) || order.balanceCents;
  const ok = await markOrderBalancePaid(env, {
    id, token, method: "paypal",
    subMethod: extractPayPalSubMethod(captureData),
    ref: captureId, amountCents,
  });
  if (!ok) return json({ error: "balance-paid failed" }, 500);
  return json({ ok: true });
}

// Load the payable quote for payment creation; returns { quote } or { err: Response }.
async function loadPayableQuote(env, id, token) {
  const res = await fetchQuotePayable(env, id, token);
  if (!res.ok) return { err: json({ error: "Quote not payable" }, res.status) };
  const quote = await res.json();
  if (quote.deposit_paid || quote.status === "converted" || quote.status === "archived") {
    return { err: json({ error: "Deposit already paid" }, 409) };
  }
  return { quote };
}

async function handleQuoteDepositCheckout(request, env) {
  const { id, token, origin, mode } = await request.json();
  if (!id || !token) return json({ error: "id and token required" }, 400);
  if (mode !== undefined && mode !== "deposit" && mode !== "full") {
    return json({ error: "Invalid mode" }, 400);
  }
  const key = env.STRIPE_SECRET_KEY;
  if (!key) return json({ error: "STRIPE_SECRET_KEY not set" }, 500);

  const { quote, err } = await loadPayableQuote(env, id, token);
  if (err) return err;

  const ALLOWED_ORIGINS = ["https://muy-rico.com", "https://www.muy-rico.com", "https://muyrico.bexgarcia0208.workers.dev"];
  const base = ALLOWED_ORIGINS.includes(origin) ? origin : "https://muy-rico.com";
  const pageUrl = `${base}/pay-quote.html?quote=${id}&t=${encodeURIComponent(token)}`;
  const params = new URLSearchParams();
  params.append("line_items[0][price_data][currency]", "usd");
  const chargeFull = mode === "full" || quote.full_payment_required === true;
  const chargeCents = chargeFull ? quote.total_cents : quote.deposit_cents;
  params.append("line_items[0][price_data][product_data][name]",
    chargeFull ? `Muy Rico — Quote #${id} Full Payment` : `Muy Rico — Quote #${id} Deposit (${quote.deposit_percent ?? 50}%)`);
  params.append("line_items[0][price_data][unit_amount]", String(chargeCents));
  params.append("line_items[0][quantity]", "1");
  params.append("mode", "payment");
  params.append("client_reference_id", encodeQuoteCustomId(id, token));
  params.append("metadata[kind]", "quote_deposit");
  params.append("metadata[quote_id]", String(id));
  params.append("metadata[token]", token);
  params.append("metadata[mode]", chargeFull ? "full" : "deposit");
  params.append("success_url", pageUrl + "&paid=stripe");
  params.append("cancel_url", pageUrl);

  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: {
      Authorization: "Bearer " + key,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: params,
  });
  const session = await res.json();
  if (session.error) return json({ error: session.error.message }, 400);
  return json({ url: session.url });
}

async function handleQuoteDepositPayPalCapture(request, env) {
  const { id, token, paypalOrderId, mode } = await request.json();
  if (!id || !token || !paypalOrderId) return json({ error: "id, token and paypalOrderId required" }, 400);
  if (mode !== undefined && mode !== "deposit" && mode !== "full") {
    return json({ error: "Invalid mode" }, 400);
  }

  const { quote, err } = await loadPayableQuote(env, id, token);
  if (err) return err;

  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "paypal auth failed" }, 500);

  // Verify amount + linkage against D1 BEFORE capturing any funds
  const orderRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId), {
    headers: { Authorization: "Bearer " + auth },
  });
  const paypalOrder = await orderRes.json();
  if (!orderRes.ok) {
    console.error("paypal quote order lookup failed", JSON.stringify(paypalOrder));
    await notifyInternalPaymentFailure(env, {
      entity_type: "quote",
      entity_id: Number(id),
      provider: "paypal",
      stage: "lookup",
      error_code: paypalOrder?.details?.[0]?.issue || paypalOrder?.name || "paypal_lookup_failed",
      error_message: paypalOrder?.details?.[0]?.description || paypalOrder?.message || "Could not verify PayPal quote order",
      page: "checkout-worker",
    });
    return json({ error: "Could not verify PayPal order" }, 400);
  }
  const ppCents = Math.round(parseFloat(paypalOrder.purchase_units?.[0]?.amount?.value || "0") * 100);
  const ppCurrency = paypalOrder.purchase_units?.[0]?.amount?.currency_code || "";
  if (ppCurrency !== "USD") {
    console.error(`quote currency mismatch: ${ppCurrency} quote=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  const chargeFull = mode === "full" || quote.full_payment_required === true;
  const expectedCents = chargeFull ? quote.total_cents : quote.deposit_cents;
  if (ppCents !== expectedCents) {
    console.error(`quote deposit amount mismatch: expected=${expectedCents} paypal=${ppCents} quote=${id} mode=${chargeFull ? "full" : "deposit"}`);
    return json({ error: "Amount mismatch" }, 400);
  }
  const ppCustomId = paypalOrder.purchase_units?.[0]?.custom_id || "";
  if (ppCustomId !== encodeQuoteCustomId(id, token)) {
    console.error(`quote deposit custom_id mismatch: ${ppCustomId}`);
    return json({ error: "Quote mismatch" }, 400);
  }

  const captureRes = await fetch(env.PAYPAL_API_BASE + "/v2/checkout/orders/" + encodeURIComponent(paypalOrderId) + "/capture", {
    method: "POST",
    headers: { Authorization: "Bearer " + auth, "Content-Type": "application/json" },
  });
  const captureData = await captureRes.json();
  if (!captureRes.ok || captureData.status !== "COMPLETED") {
    console.error("paypal quote deposit capture failed", JSON.stringify(captureData));
    await notifyInternalPaymentFailure(env, {
      entity_type: "quote",
      entity_id: Number(id),
      provider: "paypal",
      stage: "capture",
      error_code: captureData?.details?.[0]?.issue || captureData?.name || "capture_failed",
      error_message: captureData?.details?.[0]?.description || captureData?.message || "PayPal quote capture failed",
      page: "checkout-worker",
    });
    return json({ error: captureData.message || "Capture failed" }, 400);
  }

  const capture = captureData.purchase_units?.[0]?.payments?.captures?.[0] || {};
  if ((capture.amount?.currency_code || "USD") !== "USD") {
    console.error(`quote capture currency mismatch: ${capture.amount?.currency_code} quote=${id}`);
    return json({ error: "Currency mismatch" }, 400);
  }
  const captureId = capture.id || paypalOrderId;
  const amountCents = Math.round(parseFloat(capture.amount?.value || "0") * 100) || quote.deposit_cents;
  const ok = await markQuoteDepositPaid(env, {
    id, token, method: "paypal",
    subMethod: extractPayPalSubMethod(captureData),
    ref: captureId, amountCents,
  });
  if (!ok) return json({ error: "deposit-paid failed" }, 500);
  return json({ ok: true });
}

// Same semantics as markOrderPaidViaApi: 404/409 are final (don't retry), other
// failures return false so the webhook 500s and Stripe/PayPal retry.
async function markQuoteDepositPaid(env, { id, token, method, subMethod, ref, amountCents }) {
  try {
    const res = await ordersApiFetch(env, "/api/quotes/" + encodeURIComponent(id) + "/deposit-paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, method, sub_method: subMethod, ref, amount_cents: amountCents }),
    });
    if (res.status === 404 || res.status === 409) {
      console.error("deposit-paid final status", res.status, "for quote", id);
      return true;
    }
    if (!res.ok) {
      console.error("deposit-paid failed", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("deposit-paid network error", e);
    return false;
  }
}

async function markInvoicePaid(env, { id, token, method, subMethod, ref, amountCents }) {
  try {
    const res = await ordersApiFetch(env, "/api/invoices/" + encodeURIComponent(id) + "/paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, method, sub_method: subMethod, ref, amount_cents: amountCents }),
    });
    if (res.status === 404 || res.status === 409) {
      console.error("invoice-paid final status", res.status, "for invoice", id);
      return true;
    }
    if (!res.ok) {
      console.error("invoice-paid failed", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("invoice-paid network error", e);
    return false;
  }
}

async function markOrderBalancePaid(env, { id, token, method, subMethod, ref, amountCents }) {
  try {
    const res = await ordersApiFetch(env, "/api/orders/" + encodeURIComponent(id) + "/balance-paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token, method, sub_method: subMethod, ref, amount_cents: amountCents }),
    });
    if (res.status === 404 || res.status === 409) {
      console.error("balance-paid final status", res.status, "for order", id);
      return true;
    }
    if (!res.ok) {
      console.error("balance-paid failed", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("balance-paid network error", e);
    return false;
  }
}

// ─── Stripe Terminal (WisePOS E Server-Driven POS) ────────────────────────────

function hasValidCheckoutSecret(request, env) {
  const provided = request.headers.get("X-Webhook-Secret") || "";
  return Boolean(env.PAYMENT_WEBHOOK_SECRET) && timingSafeEqualStr(provided, env.PAYMENT_WEBHOOK_SECRET);
}

function stripeTerminalKey(env, mode) {
  if (mode === "test") {
    if (!env.STRIPE_TEST_SECRET_KEY) {
      return {
        err: json(
          { error: "STRIPE_TEST_SECRET_KEY is not configured on muy-rico-checkout", needsTestKey: true },
          400
        ),
      };
    }
    return { key: env.STRIPE_TEST_SECRET_KEY };
  }
  if (!env.STRIPE_SECRET_KEY) {
    return { err: json({ error: "STRIPE_SECRET_KEY is not configured on muy-rico-checkout" }, 500) };
  }
  return { key: env.STRIPE_SECRET_KEY };
}

async function stripeFormRequest(key, endpoint, { method = "GET", params = null } = {}) {
  const init = {
    method,
    headers: { Authorization: "Bearer " + key },
  };
  if (params && method !== "GET") {
    init.headers["Content-Type"] = "application/x-www-form-urlencoded";
    init.body = params;
  }
  const res = await fetch("https://api.stripe.com" + endpoint, init);
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

const OWN_STRIPE_DOMAINS = ["muy-rico.com", "www.muy-rico.com"];
let lastStripeDomainEnsure = { at: 0, payload: null };

async function handleEnsureStripePaymentMethodDomains(env) {
  if (!env.STRIPE_SECRET_KEY) {
    return json({ error: "STRIPE_SECRET_KEY is not configured" }, 500);
  }
  const now = Date.now();
  if (lastStripeDomainEnsure.payload && now - lastStripeDomainEnsure.at < 60000) {
    return json(lastStripeDomainEnsure.payload);
  }

  const listRes = await stripeFormRequest(env.STRIPE_SECRET_KEY, "/v1/payment_method_domains?limit=50");
  if (!listRes.ok) {
    return json(
      { ok: false, error: listRes.data?.error?.message || "Failed to list Stripe payment method domains" },
      listRes.status || 502
    );
  }
  const existing = Array.isArray(listRes.data?.data) ? listRes.data.data : [];
  const results = [];

  for (const domainName of OWN_STRIPE_DOMAINS) {
    let dom = existing.find((d) => String(d.domain_name || "").toLowerCase() === domainName);
    if (!dom) {
      const createRes = await stripeFormRequest(env.STRIPE_SECRET_KEY, "/v1/payment_method_domains", {
        method: "POST",
        params: new URLSearchParams({ domain_name: domainName, enabled: "true" }).toString(),
      });
      if (!createRes.ok) {
        results.push({
          domain_name: domainName,
          enabled: false,
          apple_pay: null,
          apple_pay_error: createRes.data?.error?.message || "Failed to create domain in Stripe",
          google_pay: null,
          link: null,
        });
        continue;
      }
      dom = createRes.data;
    }

    if (!dom.enabled) {
      const enableRes = await stripeFormRequest(
        env.STRIPE_SECRET_KEY,
        "/v1/payment_method_domains/" + encodeURIComponent(dom.id),
        {
          method: "POST",
          params: new URLSearchParams({ enabled: "true" }).toString(),
        }
      );
      if (enableRes.ok) dom = enableRes.data;
    }

    if (dom.apple_pay?.status !== "active") {
      const valRes = await stripeFormRequest(
        env.STRIPE_SECRET_KEY,
        "/v1/payment_method_domains/" + encodeURIComponent(dom.id) + "/validate",
        { method: "POST" }
      );
      if (valRes.ok) dom = valRes.data;
    }

    results.push({
      domain_name: dom.domain_name || domainName,
      enabled: Boolean(dom.enabled),
      apple_pay: dom.apple_pay?.status || null,
      apple_pay_error: dom.apple_pay?.status_details?.error_message || null,
      google_pay: dom.google_pay?.status || null,
      link: dom.link?.status || null,
    });
  }

  const payload = { ok: true, domains: results };
  if (results.length > 0 && results.every((r) => r.apple_pay === "active")) {
    lastStripeDomainEnsure = { at: now, payload };
  }
  return json(payload);
}

async function notifyInternalPaymentFailure(env, payload) {
  try {
    await ordersApiFetch(env, "/api/internal/payment-failed", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    console.error("notifyInternalPaymentFailure failed:", err);
  }
}

async function handlePaymentHealth(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const checkedAt = new Date().toISOString();
  const issues = [];
  const stripeConfigured = Boolean(env.STRIPE_PUBLISHABLE_KEY && env.STRIPE_SECRET_KEY);
  let stripeApiOk = false;
  const domains = [];

  if (!stripeConfigured) {
    issues.push("Stripe API keys are not configured on muy-rico-checkout");
  } else {
    const listRes = await stripeFormRequest(env.STRIPE_SECRET_KEY, "/v1/payment_method_domains?limit=50");
    if (!listRes.ok) {
      issues.push("Stripe API check failed: " + (listRes.data?.error?.message || `HTTP ${listRes.status}`));
    } else {
      stripeApiOk = true;
      const existing = Array.isArray(listRes.data?.data) ? listRes.data.data : [];
      for (const domainName of OWN_STRIPE_DOMAINS) {
        const dom = existing.find((d) => String(d.domain_name || "").toLowerCase() === domainName);
        if (!dom) {
          issues.push(`Stripe domain missing: ${domainName}`);
          domains.push({ domain_name: domainName, enabled: false, apple_pay: "missing", google_pay: "missing", link: "missing" });
          continue;
        }
        const entry = {
          domain_name: domainName,
          enabled: Boolean(dom.enabled),
          apple_pay: dom.apple_pay?.status || "unknown",
          google_pay: dom.google_pay?.status || "unknown",
          link: dom.link?.status || "unknown",
        };
        domains.push(entry);
        if (!entry.enabled) issues.push(`Stripe domain disabled: ${domainName}`);
        if (entry.apple_pay !== "active") issues.push(`${domainName} apple_pay status: ${entry.apple_pay}`);
        if (entry.google_pay !== "active") issues.push(`${domainName} google_pay status: ${entry.google_pay}`);
        if (entry.link !== "active") issues.push(`${domainName} link status: ${entry.link}`);
      }
    }
  }

  const paypalEnabled = String(env.PAYPAL_ENABLED ?? "1").trim() !== "0";
  let paypalAuthOk = null;
  if (paypalEnabled) {
    const auth = await paypalAuth(env);
    paypalAuthOk = Boolean(auth);
    if (!paypalAuthOk) {
      issues.push("PayPal OAuth token check failed");
    }
  }

  return json({
    ok: issues.length === 0,
    checked_at: checkedAt,
    issues,
    stripe: {
      configured: stripeConfigured,
      api_ok: stripeApiOk,
      domains,
    },
    paypal: {
      enabled: paypalEnabled,
      status: paypalEnabled ? (paypalAuthOk ? "active" : "error") : "paused",
      auth_ok: paypalAuthOk,
    },
  });
}

async function handleOrderRefund(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: "Invalid JSON" }, 400); }

  const orderId = body.orderId;
  const provider = String(body.provider || "").toLowerCase();
  const chargeRef = typeof body.chargeRef === "string" && body.chargeRef.trim() ? body.chargeRef.trim() : null;
  const amountCents = Math.round(Number(body.amountCents));
  const rawReason = String(body.reason || "requested_by_customer").trim();
  const note = String(body.note || "").trim().slice(0, 200);
  const idempotencyKey = typeof body.idempotencyKey === "string" && body.idempotencyKey.trim()
    ? body.idempotencyKey.trim().slice(0, 120)
    : `refund-${orderId}-${amountCents}-${Date.now()}`;

  if (!orderId) return json({ error: "orderId required" }, 400);
  if (provider !== "stripe" && provider !== "paypal") {
    return json({ error: "Unsupported refund provider" }, 400);
  }
  if (!Number.isFinite(amountCents) || amountCents <= 0) {
    return json({ error: "amountCents must be a positive integer" }, 400);
  }

  if (provider === "stripe") {
    if (!env.STRIPE_SECRET_KEY) return json({ error: "STRIPE_SECRET_KEY not configured" }, 500);
    const key = env.STRIPE_SECRET_KEY;
    let target = null;

    if (chargeRef && chargeRef.startsWith("pi_")) {
      target = { payment_intent: chargeRef };
    } else if (chargeRef && chargeRef.startsWith("ch_")) {
      target = { charge: chargeRef };
    } else if (chargeRef && chargeRef.startsWith("cs_")) {
      const csRes = await stripeFormRequest(key, `/v1/checkout/sessions/${encodeURIComponent(chargeRef)}`);
      const piId = typeof csRes.data?.payment_intent === "string" ? csRes.data.payment_intent : null;
      if (!csRes.ok || !piId) {
        return json({ error: "Could not resolve Stripe PaymentIntent from checkout session" }, 404);
      }
      target = { payment_intent: piId };
    } else {
      // Legacy Stripe orders (e.g. #99, #102) without stored payments.ref:
      // look up by metadata['order_id'] via Stripe Search, falling back to recent list.
      const q = `metadata['order_id']:'${String(orderId).replace(/'/g, "")}'`;
      let match = null;
      const searchRes = await stripeFormRequest(key, `/v1/payment_intents/search?query=${encodeURIComponent(q)}&limit=10`);
      if (searchRes.ok && Array.isArray(searchRes.data?.data)) {
        match = searchRes.data.data.find((pi) => pi.status === "succeeded" && Number(pi.amount_received) > 0) || null;
      }
      if (!match) {
        const listRes = await stripeFormRequest(key, `/v1/payment_intents?limit=50`);
        if (listRes.ok && Array.isArray(listRes.data?.data)) {
          match = listRes.data.data.find(
            (pi) => String(pi.metadata?.order_id || "") === String(orderId) &&
              pi.status === "succeeded" &&
              Number(pi.amount_received) > 0
          ) || null;
        }
      }
      if (!match) {
        return json({ error: "No matching succeeded Stripe payment found for this order" }, 404);
      }
      target = { payment_intent: match.id };
    }

    const allowedReasons = ["requested_by_customer", "duplicate", "fraudulent"];
    const stripeReason = allowedReasons.includes(rawReason) ? rawReason : "requested_by_customer";
    const params = new URLSearchParams();
    if (target.payment_intent) params.append("payment_intent", target.payment_intent);
    else if (target.charge) params.append("charge", target.charge);
    params.append("amount", String(amountCents));
    params.append("reason", stripeReason);
    params.append("metadata[order_id]", String(orderId));
    if (note) params.append("metadata[note]", note);

    const res = await fetch("https://api.stripe.com/v1/refunds", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + key,
        "Content-Type": "application/x-www-form-urlencoded",
        "Idempotency-Key": idempotencyKey,
      },
      body: params,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      return json({ error: data?.error?.message || "Stripe refund failed" }, res.status || 400);
    }
    return json({
      ok: true,
      provider: "stripe",
      refundId: data.id,
      chargeRef: data.payment_intent || data.charge || target.payment_intent || target.charge || chargeRef || null,
      amountCents: Number(data.amount) || amountCents,
      status: data.status || "succeeded",
    });
  }

  // PayPal capture refund
  if (!chargeRef) {
    return json({
      error: "PayPal capture reference is missing for this legacy order — please refund it directly in PayPal Activity.",
    }, 400);
  }
  const auth = await paypalAuth(env);
  if (!auth) return json({ error: "PayPal authentication failed" }, 500);
  const ppRes = await fetch(
    env.PAYPAL_API_BASE + "/v2/payments/captures/" + encodeURIComponent(chargeRef) + "/refund",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + auth,
        "Content-Type": "application/json",
        "PayPal-Request-Id": idempotencyKey,
      },
      body: JSON.stringify({
        amount: { value: (amountCents / 100).toFixed(2), currency_code: "USD" },
        note_to_payer: (note || "Muy Rico Bakery refund").slice(0, 250),
      }),
    }
  );
  const ppData = await ppRes.json().catch(() => ({}));
  if (!ppRes.ok) {
    return json(
      { error: ppData?.details?.[0]?.description || ppData?.message || "PayPal refund failed" },
      ppRes.status || 400
    );
  }
  return json({
    ok: true,
    provider: "paypal",
    refundId: ppData.id,
    chargeRef,
    amountCents,
    status: String(ppData.status || "COMPLETED").toLowerCase(),
  });
}

function formatCardSubMethodFromCharge(charge) {
  const pmd = charge && charge.payment_method_details;
  if (!pmd) return null;
  if (pmd.type === "card_present" && pmd.card_present) {
    return JSON.stringify({
      type: "card_present",
      brand: pmd.card_present.brand || "unknown",
      funding: pmd.card_present.funding || "unknown",
      last4: pmd.card_present.last4 || null,
      read_method: pmd.card_present.read_method || null,
    });
  }
  if (pmd.type === "card" && pmd.card) {
    return JSON.stringify({
      type: "card",
      brand: pmd.card.brand || "unknown",
      funding: pmd.card.funding || "unknown",
      last4: pmd.card.last4 || null,
    });
  }
  return JSON.stringify({ type: pmd.type });
}

function handleTerminalConfig(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  return json({
    hasLiveKey: Boolean(env.STRIPE_SECRET_KEY),
    hasTestKey: Boolean(env.STRIPE_TEST_SECRET_KEY),
  });
}

async function handleTerminalListReaders(request, url, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const mode = url.searchParams.get("mode") === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const [readersRes, locRes] = await Promise.all([
    stripeFormRequest(key, "/v1/terminal/readers?limit=25"),
    stripeFormRequest(key, "/v1/terminal/locations?limit=20"),
  ]);
  if (!readersRes.ok) {
    return json({ error: readersRes.data?.error?.message || "Failed to list Stripe readers" }, readersRes.status);
  }
  return json({
    readers: readersRes.data.data || [],
    locations: locRes.ok ? (locRes.data.data || []) : [],
  });
}

async function handleTerminalRegisterReader(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const regCode = String(body.registration_code || "").trim();
  if (!regCode) {
    return json({ error: "registration_code is required" }, 400);
  }
  const label = String(body.label || (mode === "test" ? "Simulated WisePOS E" : "WisePOS E")).trim();
  let locationId = body.location_id ? String(body.location_id).trim() : "";

  if (!locationId) {
    const locList = await stripeFormRequest(key, "/v1/terminal/locations?limit=5");
    if (locList.ok && Array.isArray(locList.data.data) && locList.data.data.length > 0) {
      locationId = locList.data.data[0].id;
    } else {
      const locParams = new URLSearchParams();
      locParams.append("display_name", "Muy Rico Market Booth");
      locParams.append("address[line1]", "Holland Market");
      locParams.append("address[city]", "Holland");
      locParams.append("address[state]", "MI");
      locParams.append("address[postal_code]", "49423");
      locParams.append("address[country]", "US");
      const createdLoc = await stripeFormRequest(key, "/v1/terminal/locations", {
        method: "POST",
        params: locParams,
      });
      if (!createdLoc.ok) {
        return json(
          { error: createdLoc.data?.error?.message || "Failed to create Stripe Terminal location" },
          createdLoc.status
        );
      }
      locationId = createdLoc.data.id;
    }
  }

  const readerParams = new URLSearchParams();
  readerParams.append("registration_code", regCode);
  readerParams.append("label", label);
  readerParams.append("location", locationId);
  const createdReader = await stripeFormRequest(key, "/v1/terminal/readers", {
    method: "POST",
    params: readerParams,
  });
  if (!createdReader.ok) {
    return json(
      { error: createdReader.data?.error?.message || "Failed to register WisePOS E reader" },
      createdReader.status
    );
  }
  return json({ reader: createdReader.data, location_id: locationId });
}

async function handleTerminalProcessPayment(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const readerId = String(body.reader_id || "").trim();
  const amountCents = Number(body.amount_cents);
  const saleId = body.sale_id;
  const saleNumber = String(body.sale_number || "");
  const tippingEnabled = Boolean(body.tipping_enabled);

  if (!readerId || !Number.isInteger(amountCents) || amountCents < 50 || !saleId) {
    return json({ error: "reader_id, sale_id, and amount_cents >= 50 are required" }, 400);
  }

  const piParams = new URLSearchParams();
  piParams.append("amount", String(amountCents));
  piParams.append("currency", "usd");
  piParams.append("payment_method_types[0]", "card_present");
  piParams.append("capture_method", "automatic");
  piParams.append("description", `Muy Rico Market Sale ${saleNumber || "#" + saleId}`);
  piParams.append("metadata[kind]", "market_sale");
  piParams.append("metadata[sale_id]", String(saleId));
  piParams.append("metadata[sale_number]", saleNumber);
  piParams.append("metadata[terminal_mode]", mode);
  piParams.append("metadata[base_amount_cents]", String(amountCents));

  const piRes = await stripeFormRequest(key, "/v1/payment_intents", {
    method: "POST",
    params: piParams,
  });
  if (!piRes.ok) {
    return json({ error: piRes.data?.error?.message || "Failed to create PaymentIntent" }, piRes.status);
  }
  const pi = piRes.data;

  const procParams = new URLSearchParams();
  procParams.append("payment_intent", pi.id);
  if (!tippingEnabled) {
    procParams.append("process_config[skip_tipping]", "true");
  } else {
    procParams.append("process_config[tipping][amount_eligible]", String(amountCents));
  }

  const readerRes = await stripeFormRequest(
    key,
    "/v1/terminal/readers/" + encodeURIComponent(readerId) + "/process_payment_intent",
    { method: "POST", params: procParams }
  );
  if (!readerRes.ok) {
    // Cancel orphaned PaymentIntent so it does not linger in Stripe
    await stripeFormRequest(key, "/v1/payment_intents/" + encodeURIComponent(pi.id) + "/cancel", {
      method: "POST",
    }).catch(() => {});
    return json(
      { error: readerRes.data?.error?.message || "Reader could not start payment" },
      readerRes.status
    );
  }

  return json({
    payment_intent_id: pi.id,
    reader_status: readerRes.data?.action?.status || "in_progress",
    reader: readerRes.data,
  });
}

async function handleTerminalPaymentStatus(request, url, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const mode = url.searchParams.get("mode") === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  let piId = (url.searchParams.get("payment_intent_id") || "").trim();
  const chargeId = (url.searchParams.get("charge_id") || "").trim();
  const readerId = (url.searchParams.get("reader_id") || "").trim();
  if (!piId && !chargeId) {
    return json({ error: "payment_intent_id or charge_id is required" }, 400);
  }

  let preFetchedCharge = null;
  if (!piId && chargeId) {
    const chRes = await stripeFormRequest(key, "/v1/charges/" + encodeURIComponent(chargeId));
    if (!chRes.ok) {
      return json({ error: chRes.data?.error?.message || "Failed to fetch Charge" }, chRes.status);
    }
    preFetchedCharge = chRes.data;
    if (typeof chRes.data.payment_intent === "string" && chRes.data.payment_intent) {
      piId = chRes.data.payment_intent;
    } else {
      const ch = chRes.data;
      const settledCents = ch.amount_captured != null && ch.amount_captured > 0
        ? Number(ch.amount_captured)
        : Number(ch.amount || 0);
      const tipCents = Math.max(
        0,
        settledCents - Number(ch.metadata?.base_amount_cents || ch.amount || 0)
      );
      return json({
        pi_status: ch.paid && ch.status === "succeeded" ? "succeeded" : (ch.status || "failed"),
        reader_action_status: null,
        reader_failure_message: ch.failure_message || null,
        settled_cents: settledCents,
        tip_cents: tipCents,
        sub_method: formatCardSubMethodFromCharge(ch),
        payment_intent_id: ch.id,
      });
    }
  }

  const [piRes, readerRes] = await Promise.all([
    stripeFormRequest(key, "/v1/payment_intents/" + encodeURIComponent(piId) + "?expand[]=latest_charge"),
    readerId
      ? stripeFormRequest(key, "/v1/terminal/readers/" + encodeURIComponent(readerId))
      : Promise.resolve(null),
  ]);
  if (!piRes.ok) {
    return json({ error: piRes.data?.error?.message || "Failed to fetch PaymentIntent" }, piRes.status);
  }
  const pi = piRes.data;
  const reader = readerRes && readerRes.ok ? readerRes.data : null;

  const settledCents = pi.amount_received != null && pi.amount_received > 0
    ? Number(pi.amount_received)
    : Number(pi.amount || 0);
  const tipCents = pi.amount_details?.tip?.amount != null
    ? Number(pi.amount_details.tip.amount)
    : Math.max(0, settledCents - Number(pi.metadata?.base_amount_cents || pi.amount || 0));

  const charge = typeof pi.latest_charge === "object" && pi.latest_charge
    ? pi.latest_charge
    : preFetchedCharge;
  const subMethod = charge ? formatCardSubMethodFromCharge(charge) : null;

  return json({
    pi_status: pi.status,
    reader_action_status: reader?.action?.status || null,
    reader_failure_message: reader?.action?.failure_message || pi.last_payment_error?.message || null,
    settled_cents: settledCents,
    tip_cents: tipCents,
    sub_method: subMethod,
    payment_intent_id: pi.id,
  });
}

async function handleTerminalCancelAction(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const readerId = String(body.reader_id || "").trim();
  const piId = String(body.payment_intent_id || "").trim();

  if (readerId) {
    await stripeFormRequest(key, "/v1/terminal/readers/" + encodeURIComponent(readerId) + "/cancel_action", {
      method: "POST",
    }).catch(() => {});
  }
  if (piId) {
    await stripeFormRequest(key, "/v1/payment_intents/" + encodeURIComponent(piId) + "/cancel", {
      method: "POST",
    }).catch(() => {});
  }
  return json({ ok: true });
}

async function handleTerminalSimulatePresent(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json().catch(() => ({}));
  if (body.mode !== "test") {
    return json({ error: "simulate-present is only allowed in test mode" }, 400);
  }
  const { key, err } = stripeTerminalKey(env, "test");
  if (err) return err;

  const readerId = String(body.reader_id || "").trim();
  if (!readerId) return json({ error: "reader_id is required" }, 400);

  const simParams = new URLSearchParams();
  simParams.append("type", "card_present");
  simParams.append("card_present[number]", body.decline ? "4000000000000002" : "4242424242424242");
  if (body.amount_tip != null && Number(body.amount_tip) > 0) {
    simParams.append("amount_tip", String(Math.round(Number(body.amount_tip))));
  }

  const res = await stripeFormRequest(
    key,
    "/v1/test_helpers/terminal/readers/" + encodeURIComponent(readerId) + "/present_payment_method",
    { method: "POST", params: simParams }
  );
  if (!res.ok) {
    return json({ error: res.data?.error?.message || "Failed to simulate card tap" }, res.status);
  }
  return json({ ok: true, reader: res.data });
}

function buildStripeTippingFormParams({
  tippingEnabled = true,
  percentages = [10, 15, 20],
  fixedAmounts = [100, 200, 300],
  smartTipThresholdCents = 1000,
} = {}) {
  const params = new URLSearchParams();
  if (!tippingEnabled) {
    params.append("tipping", "");
    return params;
  }

  const cleanPct = (Array.isArray(percentages) ? percentages : [10, 15, 20])
    .map((n) => Math.max(1, Math.min(100, Math.round(Number(n) || 0))))
    .filter((n, idx, arr) => n > 0 && arr.indexOf(n) === idx)
    .slice(0, 3);
  const finalPct = cleanPct.length > 0 ? cleanPct : [10, 15, 20];

  const cleanFixed = (Array.isArray(fixedAmounts) ? fixedAmounts : [100, 200, 300])
    .map((n) => Math.max(50, Math.min(50000, Math.round(Number(n) || 0))))
    .filter((n, idx, arr) => n >= 50 && arr.indexOf(n) === idx)
    .slice(0, 3);
  const finalFixed = cleanFixed.length > 0 ? cleanFixed : [100, 200, 300];

  const threshold = Math.max(100, Math.min(500000, Math.round(Number(smartTipThresholdCents) || 1000)));

  finalPct.forEach((pct, idx) => {
    params.append(`tipping[usd][percentages][${idx}]`, String(pct));
  });
  finalFixed.forEach((amt, idx) => {
    params.append(`tipping[usd][fixed_amounts][${idx}]`, String(amt));
  });
  params.append("tipping[usd][smart_tip_threshold]", String(threshold));
  return params;
}

function summarizeStripeTippingConfig(cfg) {
  const usd = cfg?.tipping?.usd || null;
  const configured = Boolean(
    usd &&
      ((Array.isArray(usd.percentages) && usd.percentages.length > 0) ||
        (Array.isArray(usd.fixed_amounts) && usd.fixed_amounts.length > 0))
  );
  return {
    configured,
    tipping_usd: usd
      ? {
          percentages: Array.isArray(usd.percentages) ? usd.percentages : [],
          fixed_amounts: Array.isArray(usd.fixed_amounts) ? usd.fixed_amounts : [],
          smart_tip_threshold: usd.smart_tip_threshold ?? null,
        }
      : null,
    has_splashscreen: Boolean(cfg?.bbpos_wisepos_e?.splashscreen),
  };
}

async function resolveTerminalLocation(key, requestedLocationId) {
  let locationId = String(requestedLocationId || "").trim();
  if (!locationId) {
    const locList = await stripeFormRequest(key, "/v1/terminal/locations?limit=5");
    if (!locList.ok) {
      return { errStatus: locList.status, errMsg: locList.data?.error?.message || "Failed to list Stripe Terminal locations" };
    }
    const first = Array.isArray(locList.data?.data) ? locList.data.data[0] : null;
    if (!first?.id) {
      return { errStatus: 404, errMsg: "No Stripe Terminal location found. Register a WisePOS E reader first." };
    }
    return { location: first, locationId: first.id };
  }
  const locRes = await stripeFormRequest(key, "/v1/terminal/locations/" + encodeURIComponent(locationId));
  if (!locRes.ok) {
    return { errStatus: locRes.status, errMsg: locRes.data?.error?.message || "Failed to load Stripe Terminal location" };
  }
  return { location: locRes.data, locationId: locRes.data.id };
}

async function handleTerminalGetTippingConfig(request, url, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const mode = url.searchParams.get("mode") === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const loc = await resolveTerminalLocation(key, url.searchParams.get("location_id"));
  if (loc.errMsg) return json({ error: loc.errMsg }, loc.errStatus || 400);

  const overrideCfgId = loc.location?.configuration_overrides || null;
  let cfg = null;
  if (overrideCfgId) {
    const cfgRes = await stripeFormRequest(
      key,
      "/v1/terminal/configurations/" + encodeURIComponent(overrideCfgId)
    );
    if (cfgRes.ok) cfg = cfgRes.data;
  } else {
    const defRes = await stripeFormRequest(key, "/v1/terminal/configurations?is_account_default=true&limit=1");
    if (defRes.ok && Array.isArray(defRes.data?.data) && defRes.data.data[0]) {
      cfg = defRes.data.data[0];
    }
  }

  const summary = summarizeStripeTippingConfig(cfg);
  return json({
    ok: true,
    mode,
    location_id: loc.locationId,
    configuration_id: cfg?.id || overrideCfgId || null,
    is_location_override: Boolean(overrideCfgId),
    ...summary,
  });
}

async function handleTerminalSyncTippingConfig(request, env) {
  if (!hasValidCheckoutSecret(request, env)) {
    return json({ error: "Unauthorized" }, 401);
  }
  const body = await request.json().catch(() => ({}));
  const mode = body.mode === "test" ? "test" : "live";
  const { key, err } = stripeTerminalKey(env, mode);
  if (err) return err;

  const loc = await resolveTerminalLocation(key, body.location_id);
  if (loc.errMsg) return json({ error: loc.errMsg }, loc.errStatus || 400);

  const tippingEnabled = body.tipping_enabled !== false;
  const existingCfgId = loc.location?.configuration_overrides || null;

  if (!tippingEnabled && !existingCfgId) {
    return json({
      ok: true,
      mode,
      location_id: loc.locationId,
      configuration_id: null,
      updated_in_place: false,
      configured: false,
      tipping_usd: null,
      has_splashscreen: false,
    });
  }

  const params = buildStripeTippingFormParams({
    tippingEnabled,
    percentages: body.tip_percentages,
    fixedAmounts: body.tip_fixed_amounts,
    smartTipThresholdCents: body.smart_tip_threshold_cents,
  });

  let cfg;
  let updatedInPlace = false;
  if (existingCfgId) {
    // Update the location's existing Terminal Configuration in-place with ONLY tipping
    // fields so bbpos_wisepos_e[splashscreen] is preserved untouched.
    const updRes = await stripeFormRequest(
      key,
      "/v1/terminal/configurations/" + encodeURIComponent(existingCfgId),
      { method: "POST", params }
    );
    if (!updRes.ok) {
      return json(
        { error: updRes.data?.error?.message || "Failed to update Stripe Terminal configuration" },
        updRes.status
      );
    }
    cfg = updRes.data;
    updatedInPlace = true;
  } else {
    const createRes = await stripeFormRequest(key, "/v1/terminal/configurations", {
      method: "POST",
      params,
    });
    if (!createRes.ok) {
      return json(
        { error: createRes.data?.error?.message || "Failed to create Stripe Terminal configuration" },
        createRes.status
      );
    }
    cfg = createRes.data;
    const attachParams = new URLSearchParams();
    attachParams.append("configuration_overrides", cfg.id);
    const attachRes = await stripeFormRequest(
      key,
      "/v1/terminal/locations/" + encodeURIComponent(loc.locationId),
      { method: "POST", params: attachParams }
    );
    if (!attachRes.ok) {
      return json(
        { error: attachRes.data?.error?.message || "Created configuration, but failed to attach to Terminal location" },
        attachRes.status
      );
    }
  }

  const summary = summarizeStripeTippingConfig(cfg);
  return json({
    ok: true,
    mode,
    location_id: loc.locationId,
    configuration_id: cfg.id,
    updated_in_place: updatedInPlace,
    ...summary,
  });
}

async function markMarketSalePaidViaApi(env, saleId, { paymentIntentId, settledCents, tipCents, subMethod }) {
  try {
    const res = await ordersApiFetch(env, "/api/market/sales/" + encodeURIComponent(saleId) + "/stripe-paid", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        payment_intent_id: paymentIntentId,
        settled_cents: settledCents,
        tip_cents: tipCents,
        sub_method: subMethod,
      }),
    });
    if (res.status === 404 || res.status === 409) {
      console.error("market stripe-paid final status", res.status, "for sale", saleId);
      return true;
    }
    if (!res.ok) {
      console.error("market stripe-paid failed", res.status, await res.text());
      return false;
    }
    return true;
  } catch (e) {
    console.error("market stripe-paid network error", e);
    return false;
  }
}
