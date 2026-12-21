// Payment failure, stuck-checkout ("abandoned payment"), and health-check
// alert formatting, cross-isolate D1 de-duplication, and Telegram/Resend dispatch.

export const DEFAULT_PAYMENT_ALERT_EMAILS = [
  'ninjass10101010@gmail.com',
  'Bexgarcia0208@gmail.com',
];

export function resolvePaymentAlertEmails(env = {}) {
  const seen = new Set();
  const out = [];
  const addRaw = (raw) => {
    if (!raw) return;
    for (const part of String(raw).split(',')) {
      const email = part.trim();
      if (!email || !email.includes('@')) continue;
      const key = email.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(email);
    }
  };
  addRaw(env.PAYMENT_ALERT_EMAILS || DEFAULT_PAYMENT_ALERT_EMAILS.join(','));
  addRaw(env.EMAIL_RECIPIENT);
  return out;
}

export function escapeTg(s) {
  return String(s ?? '').replace(/([_*`\[])/g, '\\$1');
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeAlertCode(s) {
  return String(s ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:|-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'unknown';
}

function fmtMoney(cents) {
  if (cents == null || !Number.isFinite(Number(cents))) return '—';
  return '$' + (Number(cents) / 100).toFixed(2);
}

function entityLabel(alert) {
  const type = String(alert.entityType || 'order');
  const id = alert.entityId != null ? `#${alert.entityId}` : '';
  if (type === 'quote') return `Quote ${id}`.trim();
  if (type === 'invoice') return `Invoice ${id}`.trim();
  if (type === 'system') return 'Payment System';
  return `Order ${id}`.trim();
}

function digitsOnly(phone) {
  return String(phone || '').replace(/[^\d+]/g, '');
}

export function buildPaymentAlertMessages(alert) {
  const kind = alert.kind || 'payment_failed';
  const label = entityLabel(alert);
  const totalStr = fmtMoney(alert.amountCents);
  const customer = (alert.customerName || '').trim() || 'Unknown customer';
  const phone = (alert.customerPhone || '').trim();
  const phoneDigits = digitsOnly(phone);
  const email = (alert.customerEmail || '').trim();
  const items = (alert.itemsSummary || '').trim();
  const pickup = (alert.pickupLabel || '').trim();
  const provider = (alert.provider || '').trim().toUpperCase();
  const stage = (alert.stage || '').trim();
  const code = (alert.errorCode || '').trim();
  const errMsg = (alert.errorMessage || '').trim();
  const page = (alert.page || '').trim();
  const device = (alert.device || '').trim();
  const payUrl = (alert.payUrl || '').trim();

  if (kind === 'health_check') {
    const issues = Array.isArray(alert.issues) && alert.issues.length
      ? alert.issues
      : [errMsg || 'Payment health check failed'];
    const checkedAt = alert.checkedAt || new Date().toISOString();
    const subject = `⚠️ Payment Health Issue — Muy Rico (${issues.length})`;
    const telegramLines = [
      `⚠️ *Payment Health Issue — Muy Rico*`,
      ...issues.map((i) => `• ${escapeTg(i)}`),
      `🕒 ${escapeTg(checkedAt)}`,
      `Open Admin → Weekly Sale → Payment Health to review.`,
    ];
    const textBody = [
      `Payment Health Issue — Muy Rico`,
      ...issues.map((i) => `- ${i}`),
      `Checked: ${checkedAt}`,
      `Open Admin → Weekly Sale → Payment Health to review.`,
    ].join('\n');
    const htmlBody = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; padding: 20px; border: 1px solid #f0c2c2; border-radius: 14px; background: #fffdfb; color: #243b30;">
  <h2 style="margin: 0 0 12px; color: #a24437;">⚠️ Payment Health Issue</h2>
  <p style="margin: 0 0 10px; font-size: 14px;">Automated check detected the following problem(s):</p>
  <ul style="margin: 0 0 14px; padding-left: 20px; font-size: 14px; line-height: 1.55;">
    ${issues.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}
  </ul>
  <p style="margin: 0; font-size: 12px; color: #5a7066;">Checked at ${escapeHtml(checkedAt)} · Open Admin → Weekly Sale → Payment Health.</p>
</div>`;
    return { subject, telegramText: telegramLines.join('\n'), textBody, htmlBody };
  }

  if (kind === 'abandoned_checkout') {
    const subject = `⏳ Stuck in Checkout (15m+) — ${label} (${customer})`;
    const tgLines = [
      `⏳ *Stuck in Checkout (15m+) — ${escapeTg(label)}*`,
      `👤 ${escapeTg(customer)}`,
      phone ? `📱 ${escapeTg(phone)}` : null,
      email ? `✉️ ${escapeTg(email)}` : null,
      items ? `📦 ${escapeTg(items)}` : null,
      `💰 ${escapeTg(totalStr)}`,
      pickup ? `📅 ${escapeTg(pickup)}` : null,
      payUrl ? `🔗 Pay Link: ${escapeTg(payUrl)}` : null,
      `_Inventory hold expired — order kept for 24h so you can text them this link._`,
    ].filter(Boolean);
    const textLines = [
      `Stuck in Checkout (15m+) — ${label}`,
      `Customer: ${customer}`,
      phone ? `Phone: ${phone}` : null,
      email ? `Email: ${email}` : null,
      items ? `Items: ${items}` : null,
      `Total: ${totalStr}`,
      pickup ? `Pickup: ${pickup}` : null,
      payUrl ? `Direct Pay Link: ${payUrl}` : null,
      `Inventory hold expired — order kept for 24h so you can text them this link.`,
    ].filter(Boolean);
    const htmlRows = [
      ['Customer', escapeHtml(customer)],
      phone ? ['Phone', `${escapeHtml(phone)} (<a href="sms:${escapeHtml(phoneDigits)}">Text</a> · <a href="tel:${escapeHtml(phoneDigits)}">Call</a>)`] : null,
      email ? ['Email', `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`] : null,
      items ? ['Items', escapeHtml(items)] : null,
      ['Total', `<strong>${escapeHtml(totalStr)}</strong>`],
      pickup ? ['Pickup', escapeHtml(pickup)] : null,
    ].filter(Boolean);
    const htmlBody = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; padding: 20px; border: 1px solid #ead7a8; border-radius: 14px; background: #fffdf7; color: #243b30;">
  <h2 style="margin: 0 0 8px; color: #8c5a00;">⏳ Stuck in Checkout — ${escapeHtml(label)}</h2>
  <p style="margin: 0 0 14px; font-size: 13px; color: #5a7066;">Started checkout 15+ minutes ago without completing payment. The inventory hold expired, and the order is kept for 24 hours so you can follow up.</p>
  <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
    ${htmlRows.map(([k, v]) => `<tr><td style="padding: 6px 0; color: #5a7066; width: 105px; vertical-align: top;"><strong>${k}</strong></td><td style="padding: 6px 0;">${v}</td></tr>`).join('')}
  </table>
  ${payUrl ? `<p style="margin: 18px 0 6px;"><a href="${escapeHtml(payUrl)}" style="display: inline-block; background: #1e4636; color: #faf6ec; text-decoration: none; font-weight: 700; padding: 10px 18px; border-radius: 999px; font-size: 14px;">Open Direct Pay Link</a></p><p style="margin: 4px 0 0; font-size: 11px; color: #5a7066; word-break: break-all;">${escapeHtml(payUrl)}</p>` : ''}
</div>`;
    return {
      subject,
      telegramText: tgLines.join('\n'),
      textBody: textLines.join('\n'),
      htmlBody,
    };
  }

  // Default: payment_failed
  const methodTag = [provider, stage].filter(Boolean).join(' · ') || 'CHECKOUT';
  const subject = `🚨 Payment Failed — ${label} (${customer})`;
  const tgLines = [
    `🚨 *Payment Failed — ${escapeTg(label)}*`,
    `👤 ${escapeTg(customer)}`,
    phone ? `📱 ${escapeTg(phone)}` : null,
    email ? `✉️ ${escapeTg(email)}` : null,
    `💰 ${escapeTg(totalStr)}`,
    items ? `📦 ${escapeTg(items)}` : null,
    `💳 ${escapeTg(methodTag)}`,
    code ? `⚠️ Code: \`${escapeTg(code)}\`` : null,
    errMsg ? `📝 ${escapeTg(errMsg)}` : null,
    page ? `🌐 Page: ${escapeTg(page)}` : null,
    device ? `📲 Device: ${escapeTg(device)}` : null,
    payUrl ? `🔗 Pay Link: ${escapeTg(payUrl)}` : null,
  ].filter(Boolean);
  const textLines = [
    `Payment Failed — ${label}`,
    `Customer: ${customer}`,
    phone ? `Phone: ${phone}` : null,
    email ? `Email: ${email}` : null,
    `Total: ${totalStr}`,
    items ? `Items: ${items}` : null,
    `Provider / Stage: ${methodTag}`,
    code ? `Error Code: ${code}` : null,
    errMsg ? `Message: ${errMsg}` : null,
    page ? `Page: ${page}` : null,
    device ? `Device: ${device}` : null,
    payUrl ? `Direct Pay Link: ${payUrl}` : null,
  ].filter(Boolean);
  const htmlRows = [
    ['Customer', escapeHtml(customer)],
    phone ? ['Phone', `${escapeHtml(phone)} (<a href="sms:${escapeHtml(phoneDigits)}">Text</a> · <a href="tel:${escapeHtml(phoneDigits)}">Call</a>)`] : null,
    email ? ['Email', `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`] : null,
    ['Total', `<strong>${escapeHtml(totalStr)}</strong>`],
    items ? ['Items', escapeHtml(items)] : null,
    ['Provider', escapeHtml(methodTag)],
    code ? ['Error Code', `<code style="background:#f7eceb;padding:2px 6px;border-radius:4px;">${escapeHtml(code)}</code>`] : null,
    errMsg ? ['Message', escapeHtml(errMsg)] : null,
    page ? ['Page', escapeHtml(page)] : null,
    device ? ['Device', escapeHtml(device)] : null,
  ].filter(Boolean);
  const htmlBody = `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; max-width: 560px; padding: 20px; border: 1px solid #f0c2c2; border-radius: 14px; background: #fffdfb; color: #243b30;">
  <h2 style="margin: 0 0 10px; color: #a24437;">🚨 Payment Failed — ${escapeHtml(label)}</h2>
  <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
    ${htmlRows.map(([k, v]) => `<tr><td style="padding: 6px 0; color: #5a7066; width: 105px; vertical-align: top;"><strong>${k}</strong></td><td style="padding: 6px 0;">${v}</td></tr>`).join('')}
  </table>
  ${payUrl ? `<p style="margin: 18px 0 6px;"><a href="${escapeHtml(payUrl)}" style="display: inline-block; background: #1e4636; color: #faf6ec; text-decoration: none; font-weight: 700; padding: 10px 18px; border-radius: 999px; font-size: 14px;">Copy / Open Direct Pay Link</a></p><p style="margin: 4px 0 0; font-size: 11px; color: #5a7066; word-break: break-all;">${escapeHtml(payUrl)}</p>` : ''}
  <p style="margin: 14px 0 0; font-size: 12px; color: #5a7066;">Muy Rico Bakery · Payment Alert System</p>
</div>`;
  return {
    subject,
    telegramText: tgLines.join('\n'),
    textBody: textLines.join('\n'),
    htmlBody,
  };
}

export async function wasRecentlyAlerted(env, dedupeKey, windowMinutes = 10) {
  if (!env?.DB || !dedupeKey) return false;
  let row;
  if (windowMinutes === null) {
    row = await env.DB.prepare(
      'SELECT id FROM payment_alert_log WHERE dedupe_key = ? AND alerted = 1 LIMIT 1'
    ).bind(dedupeKey).first();
  } else {
    const mins = Math.max(1, Math.floor(Number(windowMinutes) || 10));
    row = await env.DB.prepare(
      "SELECT id FROM payment_alert_log WHERE dedupe_key = ? AND alerted = 1 AND created_at >= datetime('now', '-' || ? || ' minutes') LIMIT 1"
    ).bind(dedupeKey, String(mins)).first();
  }
  return Boolean(row);
}

export async function recordAndDispatchPaymentAlert(env, alert, { dedupeWindowMinutes = 10 } = {}) {
  const dedupeKey = String(alert.dedupeKey || `${alert.kind || 'payment_failed'}:${alert.entityType || 'order'}:${alert.entityId || 0}`).slice(0, 180);
  const isDuplicate = await wasRecentlyAlerted(env, dedupeKey, dedupeWindowMinutes);

  if (env?.DB) {
    await env.DB.prepare(`
      INSERT INTO payment_alert_log (
        dedupe_key, kind, entity_type, entity_id, provider, stage,
        error_code, error_message, customer_name, customer_email, customer_phone,
        amount_cents, page, user_agent, alerted
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).bind(
      dedupeKey,
      String(alert.kind || 'payment_failed').slice(0, 40),
      String(alert.entityType || 'order').slice(0, 30),
      alert.entityId != null && Number.isFinite(Number(alert.entityId)) ? Number(alert.entityId) : null,
      alert.provider ? String(alert.provider).slice(0, 30) : null,
      alert.stage ? String(alert.stage).slice(0, 40) : null,
      alert.errorCode ? String(alert.errorCode).slice(0, 80) : null,
      alert.errorMessage ? String(alert.errorMessage).slice(0, 300) : null,
      alert.customerName ? String(alert.customerName).slice(0, 120) : null,
      alert.customerEmail ? String(alert.customerEmail).slice(0, 160) : null,
      alert.customerPhone ? String(alert.customerPhone).slice(0, 40) : null,
      alert.amountCents != null && Number.isFinite(Number(alert.amountCents)) ? Math.round(Number(alert.amountCents)) : null,
      alert.page ? String(alert.page).slice(0, 80) : null,
      alert.device ? String(alert.device).slice(0, 120) : null,
      isDuplicate ? 0 : 1
    ).run();
  }

  if (isDuplicate) {
    return { ok: true, alerted: false, deduplicated: true, telegramSent: false, emailSent: false };
  }

  const { subject, telegramText, textBody, htmlBody } = buildPaymentAlertMessages(alert);
  const recipients = resolvePaymentAlertEmails(env);
  let telegramSent = false;
  let emailSent = false;

  const jobs = [];

  if (env?.TELEGRAM_BOT_TOKEN && env?.TELEGRAM_CHAT_ID) {
    const chatIds = String(env.TELEGRAM_CHAT_ID).split(',').map((id) => id.trim()).filter(Boolean);
    if (chatIds.length > 0) {
      jobs.push(
        Promise.allSettled(
          chatIds.map((chat_id) =>
            fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                chat_id,
                text: telegramText,
                parse_mode: 'Markdown',
                disable_web_page_preview: true,
              }),
            }).then((r) => {
              if (!r.ok) throw new Error(`Telegram HTTP ${r.status}`);
              return true;
            })
          )
        ).then((results) => {
          telegramSent = results.some((r) => r.status === 'fulfilled');
          for (const r of results) {
            if (r.status === 'rejected') console.error('Payment alert Telegram failed:', r.reason);
          }
        })
      );
    }
  }

  if (env?.RESEND_API_KEY && recipients.length > 0) {
    jobs.push(
      fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + env.RESEND_API_KEY,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: env.EMAIL_FROM || 'orders@muy-rico.com',
          to: recipients,
          subject,
          text: textBody,
          html: htmlBody,
        }),
      })
        .then(async (res) => {
          if (!res.ok) {
            console.error('Payment alert Resend failed:', res.status, await res.text().catch(() => ''));
            return;
          }
          emailSent = true;
        })
        .catch((err) => {
          console.error('Payment alert Resend error:', err);
        })
    );
  }

  await Promise.allSettled(jobs);
  return { ok: true, alerted: true, deduplicated: false, telegramSent, emailSent, recipients };
}
