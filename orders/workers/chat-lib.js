// Pure helpers for Muy Rico & Coquí Prints AI Chat Concierge + @muy-rico.com Support Inbox.

export const CHAT_MODEL = '@cf/meta/llama-3.1-8b-instruct-fp8-fast';

export const ALLOWED_SUPPORT_STATUSES = ['new', 'replied', 'resolved', 'archived'];
export const ALLOWED_SUPPORT_TOPICS = [
  'general',
  'weekly_drop',
  'custom_cake',
  'coqui_prints',
  'allergies',
  'delivery',
  'order_help',
];

export const SENDER_IDENTITIES = {
  jeff: {
    id: 'jeff',
    label: 'Jeff',
    name: 'Jeff — Muy Rico',
    email: 'jeff@muy-rico.com',
    from: 'Jeff — Muy Rico <jeff@muy-rico.com>',
  },
  bex: {
    id: 'bex',
    label: 'Bex',
    name: 'Bex — Muy Rico',
    email: 'bex@muy-rico.com',
    from: 'Bex — Muy Rico <bex@muy-rico.com>',
  },
  orders: {
    id: 'orders',
    label: 'Orders',
    name: 'Muy Rico Bakery',
    email: 'orders@muy-rico.com',
    from: 'Muy Rico Bakery <orders@muy-rico.com>',
  },
};

export function resolveSenderIdentity(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'bex' || s === 'bex@muy-rico.com' || s === 'rebeka' || s === 'rebeka@muy-rico.com') {
    return SENDER_IDENTITIES.bex;
  }
  if (s === 'orders' || s === 'orders@muy-rico.com' || s === 'order@muy-rico.com') {
    return SENDER_IDENTITIES.orders;
  }
  return SENDER_IDENTITIES.jeff;
}

export function sanitizeChatTurn(body = {}) {
  const message = String(body.message || '').trim().slice(0, 400);
  if (!message) {
    return { ok: false, error: 'Please type a question first.' };
  }
  const language = String(body.language || '').toLowerCase() === 'es' ? 'es' : 'en';
  const pagePath = String(body.page_path || '/').trim().slice(0, 120);
  const rawHistory = Array.isArray(body.history) ? body.history : [];
  const history = rawHistory
    .slice(-6)
    .map((m) => {
      const role = m?.role === 'assistant' ? 'assistant' : 'user';
      const content = String(m?.content || m?.text || '').trim().slice(0, 500);
      return content ? { role, content } : null;
    })
    .filter(Boolean);

  return { ok: true, message, language, pagePath, history };
}

export function detectSensitiveOrHandoffIntent(text = '') {
  const s = String(text || '').toLowerCase();
  const isAllergy =
    /\b(allerg\w*|nuts?|peanuts?|tree\s*nuts?|almonds?|gluten|celiac|dairy|lactose|vegan|egg[\s-]?free|soy|sesame|alerg\w*|cacahuat\w*|nue(?:z|ces)|l[aá]cteos?|huevos?|trigo)\b/i.test(s);
  const isOrderIssue =
    /\b(refund\w*|cancel\w*|wrong\s*order|missing|damaged|late|change\s*pickup|reschedule|order\s*#\d+|reembols\w*|problema\w*|falt[oóa]|cambiar\s*hora)\b/i.test(s);
  const isPaymentIssue =
    /\b(payment\w*|checkout|declined|failed|fail\w*|error|apple\s*pay|stripe|paypal|venmo|credit\s*card|debit\s*card|won['’]?t\s*pay|can['’]?t\s*pay|pagar|pago|cobro|tarjeta|rechazad\w*|fall[oóa])\b/i.test(s);
  const wantsHuman =
    /\b(human|real\s*person|talk\s*to|speak\s*to|contact|jeff|bex|rebeka|phone\s*number|call\s*you|persona\s*real|hablar\s*con|llamar)\b/i.test(s);
  return {
    isAllergy,
    isOrderIssue,
    isPaymentIssue,
    wantsHuman,
    suggestHandoff: isAllergy || isOrderIssue || isPaymentIssue || wantsHuman,
  };
}

export function guardChatReplyHallucination({
  reply = '',
  message = '',
  history = [],
  language = 'en',
} = {}) {
  const isEs = language === 'es' || /[¿¡ñáéíóú]|\b(hola|sí|si|por\s*favor|ayuda|pago)\b/i.test(message);
  const replyText = String(reply || '');
  const claimedSent =
    /\b(message\s+sent(?:\s+to)?|i(?:'ll|\s+will|\s+have|'ve)\s+(?:send|sent)\s+(?:a\s+)?(?:message|note)|i(?:'ve|\s+have)\s+notified|mensaje\s+enviado|les\s+(?:envi[eé]|enviar[eé])\s+un\s+mensaje)\b/i.test(
      replyText
    );

  const lastAssistant = [...(Array.isArray(history) ? history : [])]
    .reverse()
    .find((m) => m && m.role === 'assistant');
  const prevMentionedHandoff = Boolean(
    lastAssistant &&
      /\b(jeff|bex|message\s+jeff|escribir\s+a\s+jeff|contact|reach\s+out)\b/i.test(lastAssistant.content || '')
  );
  const userConfirmedHandoff =
    prevMentionedHandoff &&
    /^(?:yes|yeah|yep|sure|ok|okay|please|yes\s+please|can\s+you|could\s+you|do\s+it|send\s+it|contact\s+them|message\s+them|please\s+do|s[ií]|claro|por\s+favor|s[ií]\s+por\s+favor|m[aá]ndalo|escr[ií]beles)[.!? ]*$/i.test(
      String(message || '').trim()
    );

  if (claimedSent) {
    return {
      reply: isEs
        ? 'No puedo enviar mensajes por ti directamente desde el chat, ¡pero acabo de abrir el formulario para Jeff y Bex! Solo confirma tu nombre y correo/teléfono y presiona Enviar para que lo reciban de inmediato.'
        : "I can't send messages on my own directly from chat, so I just opened the form for Jeff & Bex! Just confirm your name and email/phone and tap Send so they receive it right away.",
      openHandoff: true,
      suggestHandoff: true,
      intercepted: true,
    };
  }

  if (userConfirmedHandoff) {
    return {
      reply: isEs
        ? '¡Con mucho gusto! Acabo de abrir el formulario directo para Jeff y Bex — confirma tu nombre y contacto y presiona Enviar.'
        : "Of course! I just opened the direct message form for Jeff & Bex — confirm your name and contact info and tap Send.",
      openHandoff: true,
      suggestHandoff: true,
      intercepted: false,
    };
  }

  return {
    reply: replyText,
    openHandoff: false,
    suggestHandoff: false,
    intercepted: false,
  };
}

function fmtDollars(cents) {
  return `$${((Number(cents) || 0) / 100).toFixed(2)}`;
}

function fmtCloseTimeET(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return (
      d.toLocaleString('en-US', {
        timeZone: 'America/Detroit',
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
      }) + ' ET'
    );
  } catch {
    return String(iso);
  }
}

/**
 * Builds the live D1-grounded system prompt.
 * SECURITY / PRIVACY INVARIANT: NEVER includes pickup_address_full or internal cost/margin fields.
 */
export function buildBakerySystemPrompt({
  liveDrops = [],
  activePrints = [],
  regularProducts = [],
  storefrontMode = 'weekly_only',
  language = 'en',
  pagePath = '/',
} = {}) {
  const dropsSummary = (liveDrops || []).length
    ? liveDrops
        .map((d) => {
          const itemsLines = (d.items || []).map((it) => {
            const unit = it.unit_label_en ? ` (${it.unit_label_en})` : '';
            const rem = Number(it.remaining_qty) || 0;
            const stock = rem > 0 ? `${rem} left` : 'SOLD OUT';
            const desc = it.description_en ? ` — ${it.description_en}` : '';
            let subDetails = '';
            if (it.item_type === 'cookie_box' && Array.isArray(it.flavors) && it.flavors.length > 0) {
              const flLines = it.flavors.map(
                (fl) => `    * ${fl.name_en}${fl.description_en ? `: ${fl.description_en}` : ''}`,
              );
              subDetails += `\n  Cookie Box Flavors (mix, match & repeat any ${it.box_size || ''}):\n${flLines.join('\n')}`;
            }
            if (Array.isArray(it.packs) && it.packs.length > 0) {
              const pkList = it.packs
                .map((pk) => `${pk.label_en || pk.label}: ${fmtDollars(pk.price_cents)}`)
                .join(' | ');
              subDetails += `\n  Pack Options: ${pkList}`;
            }
            return `  - ${it.name_en}${unit}: ${Array.isArray(it.packs) && it.packs.length ? `${fmtDollars(it.packs[0].price_cents)}+` : fmtDollars(it.price_cents)} · ${stock} · max ${it.max_per_order || 1}/order${desc}${subDetails}`;
          });
          const waves = (d.pickup_slots || [])
            .map((s) => `${s.label} (${s.remaining_slots} spots)`)
            .join(', ');
          const zones = d.delivery_enabled
            ? (d.delivery_zones || [])
                .map(
                  (z) =>
                    `${z.name} [ZIPs: ${(z.zips || []).join(', ')}]: ${fmtDollars(z.fee_cents)} fee, ${fmtDollars(z.min_order_cents)} min`,
                )
                .join(' | ')
            : 'Delivery not enabled on this drop';
          const meetup = d.meetup_enabled
            ? `${d.meetup_label} (${d.meetup_window}, ${fmtDollars(d.meetup_fee_cents)} fee, ${fmtDollars(d.meetup_min_order_cents)} min, ${d.meetup_remaining} spots)`
            : 'GR Meetup not enabled on this drop';
          return [
            `Sale: "${d.title_en}" [${d.state}] · Pickup Date: ${d.pickup_date} · Closes: ${fmtCloseTimeET(d.closes_at)}`,
            `Public Pickup Area: ${d.pickup_address_hint || 'Holland, MI (exact address emailed after payment)'}`,
            `Pickup Waves: ${waves || 'See weekly page'}`,
            `Delivery: ${zones}`,
            `GR Meetup: ${meetup}`,
            `Menu Items:\n${itemsLines.join('\n')}`,
          ].join('\n');
        })
        .join('\n\n')
    : 'No weekly bake drop is currently open right now. Customers can join the email waitlist on https://muy-rico.com/weekly to get notified first when the next menu opens.';

  const printsSummary = (activePrints || []).length
    ? activePrints
        .slice(0, 20)
        .map((p) => {
          const cat = p.print_category ? ` [${p.print_category}]` : '';
          const stock =
            p.stock_qty === null || p.stock_qty === undefined
              ? 'made to order'
              : Number(p.stock_qty) > 0
                ? `${p.stock_qty} in stock`
                : 'out of stock (request custom reprint)';
          return `  - ${p.name}${cat}: ${fmtDollars(p.price_cents)} (${stock})`;
        })
        .join('\n')
    : 'Custom 3D-printed flexis, gifts, and custom cake toppers are available by request at https://muy-rico.com/coqui-prints.html.';

  const regularSummary = (regularProducts || []).length
    ? regularProducts
        .slice(0, 20)
        .map((p) => {
          let priceText = p.price != null ? `$${Number(p.price).toFixed(2)}` : '';
          try {
            const packs = typeof p.pack_sizes === 'string' ? JSON.parse(p.pack_sizes) : p.pack_sizes;
            if (Array.isArray(packs) && packs.length > 0) {
              priceText = packs.map((pk) => `${pk.label}: $${Number(pk.price).toFixed(2)}`).join(' | ');
            }
          } catch {}
          const allergenNote = p.allergens ? ` (${p.allergens})` : '';
          return `  - ${p.name}${p.category ? ` [${p.category}]` : ''}: ${priceText}${allergenNote}`;
        })
        .join('\n')
    : 'Custom cakes, cupcakes, cake pops, and Mexican pan dulce available by quote at https://muy-rico.com/quote.html.';

  const modeNote =
    storefrontMode === 'full_menu'
      ? 'Full everyday menu is currently OPEN at https://muy-rico.com/order.'
      : 'Everyday menu ordering (/order) is currently paused while we run rotating Weekly Bake Drops at https://muy-rico.com/weekly; custom cakes/events are always open at https://muy-rico.com/quote.html.';

  return [
    'You are the warm, friendly AI first-response assistant for Muy Rico (a family-owned Mexican & Puerto Rican home bakery in Holland, Michigan run by Jeff & Bex) and its sister 3D print studio Coquí Prints.',
    `Current visitor page: ${pagePath}. Default UI language: ${language === 'es' ? 'Spanish' : 'English'}.`,
    'RULES YOU MUST ALWAYS FOLLOW:',
    '1. Reply in the SAME language the customer wrote (English or Spanish). Keep replies warm, clear, and concise (2–4 short sentences, or a brief bullet list if listing menu items).',
    '2. ONLY quote items, prices, flavors, pack sizes, stock counts, pickup dates, and delivery ZIPs from the LIVE DATA below. Never invent items, prices, discounts, or promises.',
    '3. PRIVACY: Never share or guess a street address for pickup. Say pickup is in Holland, MI and the exact address is emailed automatically after payment.',
    '4. ALLERGY SAFETY: If asked about allergies or dietary restrictions (nuts, gluten, dairy, eggs, soy, vegan), ALWAYS state that everything is baked in a home kitchen that handles wheat, milk, eggs, soy, and peanuts/tree nuts, and advise tapping "Message Jeff & Bex" so Bex/Jeff can verify exact ingredients before ordering.',
    '5. ROUTING: Weekly drops & flash sales order at https://muy-rico.com/weekly (full payment via Card, Apple Pay, Cash App Pay, Google Pay, or Link through Stripe reserves the batch). Custom cakes/cupcakes/events quote at https://muy-rico.com/quote.html. Custom 3D prints & cake toppers request at https://muy-rico.com/coqui-prints.html.',
    '6. If you are unsure, or if the customer asks about a specific existing order, payment error, refund, custom change, or wants a human, kindly invite them to tap "Message Jeff & Bex" so Jeff or Bex can reply personally from @muy-rico.com.',
    '7. CRITICAL HONESTY RULE: You CANNOT send messages, emails, or notifications yourself. NEVER write "Message sent", "I\'ll send a message to Jeff & Bex", or pretend you contacted them. Instead, tell the customer to fill out and submit the "Message Jeff & Bex" form with their name and email/phone.',
    '',
    '=== LIVE WEEKLY DROP DATA ===',
    dropsSummary,
    '',
    '=== REGULAR BAKERY MENU & QUOTES ===',
    modeNote,
    regularSummary,
    '',
    '=== LIVE COQUÍ PRINTS ONLINE CATALOG ===',
    printsSummary,
  ].join('\n');
}

export function buildFallbackChatReply({
  message = '',
  liveDrops = [],
  activePrints = [],
  language = 'en',
} = {}) {
  const isEs = language === 'es' || /[¿¡ñáéíóú]|\b(hola|precio|men[uú]|entrega|env[ií]o|pastel|recogida|alergia)\b/i.test(message);
  const flags = detectSensitiveOrHandoffIntent(message);
  const primaryDrop = (liveDrops || []).find((d) => d.state === 'live') || (liveDrops || [])[0] || null;

  // Check if customer typed a 5-digit ZIP code
  const zipMatch = /\b(\d{5})\b/.exec(String(message));
  if (zipMatch && primaryDrop?.delivery_enabled) {
    const zip = zipMatch[1];
    const zone = (primaryDrop.delivery_zones || []).find(
      (z) => Array.isArray(z.zips) && z.zips.includes(zip),
    );
    if (zone) {
      return isEs
        ? `¡Sí! Entregamos en el código postal ${zip} (${zone.name}) con costo de ${fmtDollars(zone.fee_cents)} y pedido mínimo de ${fmtDollars(zone.min_order_cents)} (ventana ${primaryDrop.delivery_window}). Puedes apartar tu pedido en muy-rico.com/weekly.`
        : `Yes! We deliver to ZIP ${zip} (${zone.name}) for a ${fmtDollars(zone.fee_cents)} fee with a ${fmtDollars(zone.min_order_cents)} minimum order (${primaryDrop.delivery_window}). You can place your order on muy-rico.com/weekly.`;
    }
    return isEs
      ? `El código postal ${zip} está fuera de nuestra zona de entrega a domicilio actual, pero puedes elegir Recogida gratis en Holland, MI${primaryDrop.meetup_enabled ? ' o Punto GR' : ''}. Toca "Escribir a Jeff y Bex" si tienes alguna duda.`
      : `ZIP ${zip} is currently outside our door-delivery zone, though you can choose free Holland, MI pickup${primaryDrop.meetup_enabled ? ' or our GR Meetup Spot' : ''}. Tap "Message Jeff & Bex" if you'd like to check options!`;
  }

  if (flags.isAllergy) {
    return isEs
      ? 'Todo se hornea en nuestra cocina familiar en Holland, MI donde manejamos trigo, leche, huevo, soya y nueces/cacahuates. Por seguridad, toca "Escribir a Jeff y Bex" y con gusto verificamos los ingredientes exactos antes de que ordenes.'
      : 'Everything is baked in our home kitchen in Holland, MI where wheat, milk, eggs, soy, and peanuts/tree nuts are handled. For safety, please tap "Message Jeff & Bex" so we can double-check exact ingredients with you before you order!';
  }

  if (/\b(3d|print|coqu[ií]|flexi|topper|impresi[oó]n)\b/i.test(message)) {
    const count = (activePrints || []).length;
    return isEs
      ? `¡Sí! En Coquí Prints hacemos flexis impresos en 3D, regalos y cake toppers personalizados${count ? ` (${count} diseños en línea)` : ''}. Puedes ver el catálogo o pedir algo personalizado en muy-rico.com/coqui-prints.html.`
      : `Yes! Coquí Prints makes 3D-printed flexis, gifts, and custom cake toppers${count ? ` (${count} items live online)` : ''}. Browse the shop or send a custom request at muy-rico.com/coqui-prints.html!`;
  }

  if (/\b(custom|cake|birthday|wedding|event|quote|pastel|cumplea[nñ]os|cotiz)\b/i.test(message)) {
    return isEs
      ? '¡Con mucho gusto cotizamos pasteles, cupcakes y cake pops personalizados para tu evento! Solo llena el formulario rápido en muy-rico.com/quote.html y te respondemos pronto.'
      : 'We’d love to bake for your event! Submit a quick custom cake, cupcake, or cake pop request anytime at muy-rico.com/quote.html and Jeff & Bex will get back to you.';
  }

  if (/\b(deliver|zip|pickup|pick\s*up|address|pay|venmo|paypal|apple|recog|direcci[oó]n|pago|entrega)\b/i.test(message)) {
    if (primaryDrop) {
      const zonesText = primaryDrop.delivery_enabled
        ? (primaryDrop.delivery_zones || []).map((z) => `${z.name} (${fmtDollars(z.fee_cents)})`).join(', ')
        : '';
      return isEs
        ? `Los pedidos se apartan con pago completo en muy-rico.com/weekly (Tarjeta, Apple Pay, Cash App Pay, Google Pay o Link). La recogida gratis es en Holland, MI el ${primaryDrop.pickup_date} (enviamos la dirección exacta por correo al pagar)${zonesText ? ` y ofrecemos entrega en ${zonesText}` : ''}.`
        : `Pre-orders are reserved with full payment on muy-rico.com/weekly (Card, Apple Pay, Cash App Pay, Google Pay, or Link). Free pickup is in Holland, MI on ${primaryDrop.pickup_date} (exact address emailed once paid)${zonesText ? `, and delivery is available in ${zonesText}` : ''}.`;
    }
  }

  if (primaryDrop && (primaryDrop.items || []).length > 0) {
    const topItems = primaryDrop.items
      .slice(0, 5)
      .map((it) => `${it.name_en}${it.unit_label_en ? ` (${it.unit_label_en})` : ''} — ${fmtDollars(it.price_cents)}`)
      .join(' · ');
    return isEs
      ? `¡Hola! Esta semana tenemos "${primaryDrop.title_es || primaryDrop.title_en}" (recogida ${primaryDrop.pickup_date}): ${topItems}. Puedes ver todo y ordenar en muy-rico.com/weekly, o tocar "Escribir a Jeff y Bex" si necesitas ayuda.`
      : `Hi! Our live sale "${primaryDrop.title_en}" (pickup ${primaryDrop.pickup_date}) includes: ${topItems}. Order anytime at muy-rico.com/weekly, or tap "Message Jeff & Bex" if you have a specific question!`;
  }

  return isEs
    ? '¡Hola! Gracias por visitar Muy Rico en Holland, MI. Puedes ver nuestro menú semanal en muy-rico.com/weekly, cotizar un pastel en muy-rico.com/quote.html, o tocar "Escribir a Jeff y Bex" para enviarnos un mensaje directo.'
    : 'Hi! Thanks for visiting Muy Rico in Holland, MI. You can check our weekly drop at muy-rico.com/weekly, request a custom cake at muy-rico.com/quote.html, or tap "Message Jeff & Bex" to send us a direct note!';
}

export function sanitizeSupportMessageInput(body = {}) {
  const customerName = String(body.customer_name || '').trim().slice(0, 120);
  const customerEmail = String(body.customer_email || '').trim().slice(0, 160);
  const customerPhone = body.customer_phone ? String(body.customer_phone).trim().slice(0, 40) : null;
  const message = String(body.message || '').trim().slice(0, 2000);
  const pagePath = body.page_path ? String(body.page_path).trim().slice(0, 120) : '/';
  const language = String(body.language || '').toLowerCase() === 'es' ? 'es' : 'en';
  const rawTopic = String(body.topic || 'general').trim().toLowerCase();
  const topic = ALLOWED_SUPPORT_TOPICS.includes(rawTopic) ? rawTopic : 'general';

  if (!customerName) return { ok: false, error: 'Please enter your name.' };
  if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
    return { ok: false, error: 'Please enter a valid email address so we can reply.' };
  }
  if (!message) return { ok: false, error: 'Please tell us how we can help.' };

  const nowIso = new Date().toISOString();
  const rawTranscript = Array.isArray(body.transcript) ? body.transcript : [];
  const messages = rawTranscript
    .slice(-12)
    .map((m) => {
      const role = m?.role === 'assistant' ? 'assistant' : 'customer';
      const text = String(m?.text || m?.content || '').trim().slice(0, 800);
      return text ? { role, text, at: String(m?.at || nowIso) } : null;
    })
    .filter(Boolean);

  // Append the explicit customer handoff message if it's not already the exact last customer entry
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'customer' || last.text !== message) {
    messages.push({ role: 'customer', text: message, at: nowIso });
  }

  return {
    ok: true,
    data: {
      customer_name: customerName,
      customer_email: customerEmail,
      customer_phone: customerPhone,
      topic,
      page_path: pagePath,
      language,
      messages,
      latest_message: message,
    },
  };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}

export function buildSupportReplyEmail({
  customerName = '',
  originalQuestion = '',
  replyText = '',
  sender = SENDER_IDENTITIES.jeff,
  language = 'en',
  threadId = 0,
} = {}) {
  const isEs = language === 'es';
  const firstName = String(customerName || '').trim().split(/\s+/)[0] || (isEs ? 'hola' : 'there');
  const subject = isEs
    ? `Re: Tu mensaje para Muy Rico (#${threadId})`
    : `Re: Your message to Muy Rico (#${threadId})`;

  const text = [
    isEs ? `Hola ${firstName},` : `Hi ${firstName},`,
    '',
    String(replyText || '').trim(),
    '',
    `— ${sender.name}`,
    `Muy Rico Bakery & Coquí Prints · Holland, MI`,
    `Reply directly to this email (${sender.email}) if you have any more questions!`,
    originalQuestion ? `\n---\n${isEs ? 'Tu mensaje original' : 'Your original message'}:\n${originalQuestion}` : '',
  ]
    .filter((line) => line !== null)
    .join('\n');

  const safeReplyHtml = escapeHtml(String(replyText || '').trim()).replace(/\n/g, '<br/>');
  const safeOriginalHtml = originalQuestion
    ? `<div style="margin-top:20px;padding-top:14px;border-top:1px dashed #d8cfc0;color:#5d6e66;font-size:13px;">
         <strong>${isEs ? 'Tu mensaje original' : 'Your original message'}:</strong><br/>
         ${escapeHtml(originalQuestion).replace(/\n/g, '<br/>')}
       </div>`
    : '';

  const html = `
<div style="font-family:Figtree,-apple-system,BlinkMacSystemFont,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#FAF6EC;color:#243B30;border-radius:16px;border:1px solid #e5dccb;">
  <div style="margin-bottom:16px;padding-bottom:12px;border-bottom:1px solid #e5dccb;">
    <strong style="font-family:Georgia,serif;font-size:20px;color:#1E4636;">Muy Rico</strong>
    <span style="font-size:12px;color:#4D635A;margin-left:8px;">Holland, MI</span>
  </div>
  <p style="margin:0 0 12px;font-size:15px;">${isEs ? `Hola ${escapeHtml(firstName)},` : `Hi ${escapeHtml(firstName)},`}</p>
  <div style="font-size:15px;line-height:1.6;color:#243B30;">${safeReplyHtml}</div>
  <p style="margin:20px 0 4px;font-size:14px;font-weight:700;color:#1E4636;">— ${escapeHtml(sender.name)}</p>
  <p style="margin:0;font-size:12px;color:#4D635A;">
    ${isEs ? 'Responde directamente a este correo si necesitas algo más' : 'Just hit reply if you have any other questions'} ·
    <a href="https://muy-rico.com/weekly" style="color:#1E4636;">muy-rico.com/weekly</a>
  </p>
  ${safeOriginalHtml}
</div>`.trim();

  const replyTo = threadId > 0 ? `${sender.id}+t${Number(threadId)}@muy-rico.com` : sender.email;
  return {
    from: sender.from,
    reply_to: replyTo,
    subject,
    text,
    html,
  };
}

export function buildSupportOwnerEmail({
  id = 0,
  customer_name = '',
  customer_email = '',
  customer_phone = '',
  page_path = '/',
  topic = 'general',
  latest_message = '',
  messages = [],
} = {}) {
  const phoneDigits = String(customer_phone || '').replace(/[^\d+]/g, '');
  const subject = `💬 New Customer Message #${id} — ${customer_name || 'Customer'}`;
  const transcriptText = (Array.isArray(messages) ? messages : [])
    .map((m) => `[${m.role === 'assistant' ? 'AI' : customer_name || 'Customer'}] ${m.text || ''}`)
    .join('\n');
  const text = [
    `New Customer Message #${id}`,
    `Customer: ${customer_name}`,
    `Email: ${customer_email}`,
    customer_phone ? `Phone: ${customer_phone}` : null,
    `Page: ${page_path} · Topic: ${topic}`,
    '',
    `Message:`,
    latest_message,
    transcriptText ? `\nChat Transcript:\n${transcriptText}` : null,
    `\nReply directly to this email (goes to ${customer_email}) or open Admin → Messages.`,
  ]
    .filter((l) => l !== null)
    .join('\n');

  const transcriptHtml = (Array.isArray(messages) ? messages : []).length
    ? `<div style="margin-top:16px;padding-top:12px;border-top:1px dashed #d8cfc0;font-size:13px;">
        <div style="font-weight:700;color:#5a7066;margin-bottom:6px;">Chat Context</div>
        ${messages
          .map(
            (m) =>
              `<div style="margin:4px 0;"><strong style="color:${m.role === 'assistant' ? '#5a7066' : '#1e4636'};">${m.role === 'assistant' ? 'AI' : escapeHtml(customer_name || 'Customer')}:</strong> ${escapeHtml(m.text || '')}</div>`
          )
          .join('')}
      </div>`
    : '';

  const html = `<div style="font-family:Figtree,-apple-system,BlinkMacSystemFont,sans-serif;max-width:560px;padding:20px;border:1px solid #e5dccb;border-radius:14px;background:#fffdf7;color:#243b30;">
  <h2 style="margin:0 0 10px;color:#1e4636;">💬 New Customer Message #${id}</h2>
  <table style="width:100%;border-collapse:collapse;font-size:14px;">
    <tr><td style="padding:5px 0;color:#5a7066;width:95px;"><strong>Customer</strong></td><td style="padding:5px 0;">${escapeHtml(customer_name)}</td></tr>
    <tr><td style="padding:5px 0;color:#5a7066;"><strong>Email</strong></td><td style="padding:5px 0;"><a href="mailto:${escapeHtml(customer_email)}">${escapeHtml(customer_email)}</a></td></tr>
    ${customer_phone ? `<tr><td style="padding:5px 0;color:#5a7066;"><strong>Phone</strong></td><td style="padding:5px 0;">${escapeHtml(customer_phone)} (<a href="sms:${escapeHtml(phoneDigits)}">Text</a> · <a href="tel:${escapeHtml(phoneDigits)}">Call</a>)</td></tr>` : ''}
    <tr><td style="padding:5px 0;color:#5a7066;"><strong>Page</strong></td><td style="padding:5px 0;">${escapeHtml(page_path)} (${escapeHtml(topic)})</td></tr>
  </table>
  <div style="margin-top:12px;padding:12px 14px;background:#faf6ec;border:1px solid #e5dccb;border-radius:10px;font-size:14px;line-height:1.5;">
    ${escapeHtml(latest_message).replace(/\n/g, '<br/>')}
  </div>
  ${transcriptHtml}
  <p style="margin:14px 0 0;font-size:12px;color:#5a7066;">Hit Reply to email ${escapeHtml(customer_email)} directly, or reply from @muy-rico.com in Admin → Messages.</p>
</div>`;

  return { subject, text, html, reply_to: customer_email };
}
