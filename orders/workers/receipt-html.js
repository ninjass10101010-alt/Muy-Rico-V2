// orders/workers/receipt-html.js
// Pure receipt/invoice rendering helpers (extracted from api.js for unit testing).
// buildReceiptHtml renders the branded HTML used both as the customer email body
// and the /api/receipts/:id/html view. Paid orders render as RECEIPT; unpaid and
// partial orders render as INVOICE with due-at-pickup wording. emailMeta exposes
// the same payment-status-aware wording for the email subject + plain-text part.

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function buildMethodLabel(order, isEn) {
  const method = order.payment_method;
  let label;
  if (method === 'stripe') label = isEn ? 'Card' : 'Tarjeta';
  else if (method === 'paypal') label = 'PayPal';
  else if (method === 'cashapp') label = 'Cash App';
  else if (method === 'venmo') label = 'Venmo';
  else if (method === 'applepay') label = 'Apple Pay';
  else if (method === 'cash') label = isEn ? 'Cash' : 'Efectivo';
  else label = method || '—';
  // Append sub-method details for Stripe/PayPal — but ONLY for the method the
  // sub-method describes. payment_sub_method is deliberately preserved when a
  // later collection uses a different method (createPayment's
  // COALESCE(?, payment_sub_method)), so the blob is history, not the current
  // tender: a $1.30 card deposit later settled in cash leaves the row reading
  // `cash` + a Visa blob. Overriding unconditionally printed "Visa (…4242)" on
  // the customer's receipt for a balance collected in cash. Gate on the method
  // and the stale blob is inert.
  const sub = order.payment_sub_method;
  if (sub) {
    try {
      const parsed = JSON.parse(sub);
      if (method === 'stripe' && parsed.type === 'card' && parsed.brand) {
        const brand = parsed.brand.charAt(0).toUpperCase() + parsed.brand.slice(1).toLowerCase();
        const funding = parsed.funding ? ' ' + parsed.funding.charAt(0).toUpperCase() + parsed.funding.slice(1).toLowerCase() : '';
        const last4 = parsed.last4 ? ' (…' + parsed.last4 + ')' : '';
        label = `${brand}${funding}${last4}`;
      } else if (method === 'stripe' && parsed.type === 'cashapp') {
        label = 'Cash App Pay';
      } else if (method === 'paypal' && parsed.type === 'paypal_wallet') {
        label = 'PayPal Wallet';
      } else if (method === 'paypal' && parsed.type === 'venmo') {
        label = 'Venmo';
      }
    } catch { /* keep base label */ }
  }
  return label;
}

export function formatStatusLabel(status, isEn) {
  const map = isEn ? {
    'pending': 'Pending',
    'in-progress': 'In Progress',
    'ready': 'Ready',
    'completed': 'Completed',
    'cancelled': 'Cancelled',
    'awaiting_payment': 'Awaiting Payment',
  } : {
    'pending': 'Pendiente',
    'in-progress': 'En Progreso',
    'ready': 'Listo',
    'completed': 'Completado',
    'cancelled': 'Cancelado',
    'awaiting_payment': 'Esperando Pago',
  };
  return map[status] || status;
}

// Shared wording for the receipt header, total line, and intro note — used by
// buildReceiptHtml and by the customer email's subject + plain-text part, so all
// three stay in sync across paid / unpaid / partial orders.
export function emailMeta(order, isEn) {
  const isPaid = order.payment_status === 'paid';
  const isPartial = order.payment_status === 'partial';
  return isEn ? {
    subject: `${isPaid ? 'Receipt' : 'Invoice'} — Muy Rico Order #${order.id}`,
    receipt: isPaid ? 'RECEIPT' : 'INVOICE',
    thanks: 'Thank you for your order!',
    paidNote: isPaid
      ? 'Your payment was received and your order is being prepared.'
      : isPartial
        ? 'Your order is confirmed. Deposit received — balance due at pickup.'
        : 'Your order is confirmed. Payment is due at pickup.',
    date: 'Date',
    payment: 'Payment',
    statusLabel: 'Status',
    pickup: 'Pickup',
    total: isPaid ? 'TOTAL PAID' : isPartial ? 'TOTAL' : 'TOTAL DUE',
    contact: 'Questions about your order? Reply to this email or call/text us at (616) 218-3582.',
    footer: 'Muy Rico Bakery · Holland, Michigan · Familia · Tradición · Sabor',
  } : {
    subject: `${isPaid ? 'Recibo' : 'Factura'} — Pedido Muy Rico #${order.id}`,
    receipt: isPaid ? 'RECIBO' : 'FACTURA',
    thanks: '¡Gracias por tu pedido!',
    paidNote: isPaid
      ? 'Tu pago fue recibido y tu pedido se está preparando.'
      : isPartial
        ? 'Tu pedido está confirmado. Depósito recibido — el saldo se paga al recoger.'
        : 'Tu pedido está confirmado. El pago se realiza al recoger.',
    date: 'Fecha',
    payment: 'Pago',
    statusLabel: 'Estado',
    pickup: 'Recogida',
    total: isPaid ? 'TOTAL PAGADO' : isPartial ? 'TOTAL' : 'TOTAL A PAGAR',
    contact: '¿Preguntas sobre tu pedido? Responde a este correo o llámanos al (616) 218-3582.',
    footer: 'Muy Rico Bakery · Holland, Michigan · Familia · Tradición · Sabor',
  };
}

export function statementSubject(order, isEn) {
  return isEn
    ? `Balance reminder — Muy Rico Order #${order.id}`
    : `Recordatorio de saldo — Pedido Muy Rico #${order.id}`;
}

export function formatItemBreakdown(item, isEn) {
  if (!Array.isArray(item?.flavors) || item.flavors.length === 0) return '';
  return item.flavors
    .map((f) => {
      const label = isEn
        ? (f.name_en || f.name || f.flavor_id || '')
        : (f.name_es || f.name_en || f.name || f.flavor_id || '');
      return `${label} ×${f.qty}`;
    })
    .join(', ');
}

export function buildReceiptHtml(order, isEn, opts = {}) {
  const customer = order.customer_name.trim();
  const payments = Array.isArray(opts.payments) ? opts.payments : null;
  const balanceCents = Number.isFinite(opts.balanceCents) ? opts.balanceCents : null;
  const payUrl = typeof opts.payUrl === 'string' && opts.payUrl ? opts.payUrl : null;
  const isStatement = payments !== null && balanceCents !== null && balanceCents > 0 && !!payUrl;
  const total = order.total_cents ? '$' + (order.total_cents / 100).toFixed(2) : '$0.00';
  const orderDate = (order.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
  const methodLabel = buildMethodLabel(order, isEn);
  const statusLabel = order.status ? formatStatusLabel(order.status, isEn) : '—';
  const notes = (order.notes || '').trim();
  const discountCents = Number(order.discount_cents) || 0;
  const deliveryFeeCents = Number(order.delivery_fee_cents) || 0;
  const subtotalCents = Number(order.subtotal_cents) || Math.max(0, (Number(order.total_cents) || 0) + discountCents - deliveryFeeCents);

  // Itemized receipt rows: name, qty × unit, line total (right-aligned like a paper receipt)
  const itemRows = (function () {
    try {
      const items = JSON.parse(order.items_json);
      return items.map(i => {
        const line = (i.qty * i.price).toFixed(2);
        const itemName = isEn ? (i.name_en || i.name) : (i.name_es || i.name);
        const breakdown = formatItemBreakdown(i, isEn);
        const rowBorder = breakdown ? '' : ' border-bottom: 1px dashed #e3dcd2;';
        const mainRow = `<tr>
        <td style="padding: 10px 0${breakdown ? ' 4px' : ''};${rowBorder} color: #4a423d; font-size: 14px;">${itemName}</td>
        <td style="padding: 10px 0${breakdown ? ' 4px' : ''};${rowBorder} color: #8a8078; font-size: 13px; text-align: center; white-space: nowrap;">${i.qty} × $${Number(i.price).toFixed(2)}</td>
        <td style="padding: 10px 0${breakdown ? ' 4px' : ''};${rowBorder} color: #4a423d; font-size: 14px; text-align: right; font-weight: 600;">$${line}</td>
      </tr>`;
        if (!breakdown) return mainRow;
        return `${mainRow}
      <tr>
        <td colspan="3" style="padding: 0 0 10px 10px; border-bottom: 1px dashed #e3dcd2; color: #8a8078; font-size: 12px; line-height: 1.4;">${escapeHtml(breakdown)}</td>
      </tr>`;
      }).join('');
    } catch {
      return `<tr><td style="padding: 10px 0; color: #4a423d; font-size: 14px;">${order.items_json}</td><td></td><td></td></tr>`;
    }
  })();

  const L = {
    ...emailMeta(order, isEn),
    ...(isEn ? {
      notes: 'Notes',
      item: 'Item',
      qty: 'Qty',
      amount: 'Amount',
      subtotal: 'Subtotal',
      discount: 'Discount',
      deliveryFee: order.fulfillment_type === 'meetup' ? 'GR Meetup Fee' : 'Delivery Fee',
      fulfillment: 'Fulfillment',
      address: 'Address',
      paymentsReceived: 'Payments received',
      paidToDate: 'Paid to date',
      balanceDue: 'Balance due',
      payNow: 'Pay balance',
    } : {
      notes: 'Notas',
      item: 'Producto',
      qty: 'Cant.',
      amount: 'Importe',
      subtotal: 'Subtotal',
      discount: 'Descuento',
      deliveryFee: order.fulfillment_type === 'meetup' ? 'Cargo Punto GR' : 'Costo de Entrega',
      fulfillment: 'Entrega / Recogida',
      address: 'Dirección',
      paymentsReceived: 'Pagos recibidos',
      paidToDate: 'Pagado a la fecha',
      balanceDue: 'Saldo pendiente',
      payNow: 'Pagar saldo',
    }),
  };

  if (isStatement) {
    L.receipt = isEn ? 'BALANCE REMINDER' : 'RECORDATORIO DE SALDO';
    L.paidNote = isEn
      ? `Our records show a balance of $${(balanceCents / 100).toFixed(2)} on your order from ${order.pickup_date}. If you already paid, just reply and we will fix it right away.`
      : `Nuestros registros muestran un saldo de $${(balanceCents / 100).toFixed(2)} en tu pedido del ${order.pickup_date}. Si ya pagaste, respóndenos y lo corregimos de inmediato.`;
  }

  const showBreakdown = discountCents > 0 || deliveryFeeCents > 0;
  const discountRows = showBreakdown ? `
        <tr>
          <td colspan="2" style="padding: 14px 0 4px; color: #8a8078; font-size: 13px;">${L.subtotal}</td>
          <td style="padding: 14px 0 4px; color: #8a8078; font-size: 13px; text-align: right;">$${(subtotalCents / 100).toFixed(2)}</td>
        </tr>${deliveryFeeCents > 0 ? `
        <tr>
          <td colspan="2" style="padding: 4px 0; color: #4a423d; font-size: 13px;">${escapeHtml(L.deliveryFee)}</td>
          <td style="padding: 4px 0; color: #4a423d; font-size: 13px; text-align: right;">$${(deliveryFeeCents / 100).toFixed(2)}</td>
        </tr>` : ''}${discountCents > 0 ? `
        <tr>
          <td colspan="2" style="padding: 4px 0; color: #2d7a46; font-size: 13px; font-weight: 600;">${L.discount}</td>
          <td style="padding: 4px 0; color: #2d7a46; font-size: 13px; font-weight: 600; text-align: right;">−$${(discountCents / 100).toFixed(2)}</td>
        </tr>` : ''}` : '';

  const fulfillmentLocation = (() => {
    if (!order.fulfillment_label) return '';
    if (order.fulfillment_type === 'pickup') {
      return order.payment_status === 'paid' && opts.pickupAddressFull
        ? String(opts.pickupAddressFull)
        : '';
    }
    if (order.fulfillment_type === 'meetup') {
      return opts.meetupLocation || order.delivery_address || '';
    }
    if (order.fulfillment_type === 'delivery') {
      const parts = [order.delivery_address, order.delivery_zip].filter(Boolean).join(' ');
      return order.delivery_zone_name ? `${parts} (${order.delivery_zone_name})` : parts;
    }
    return '';
  })();

  const fulfillmentBox = order.fulfillment_label ? `
    <div style="margin: 0 0 18px; padding: 12px 14px; background: #faf7f2; border: 1px solid #e3dcd2; border-radius: 10px;">
      <div style="font-size: 11px; letter-spacing: 1px; text-transform: uppercase; color: #8a8078; margin-bottom: 4px;">${L.fulfillment}</div>
      <div style="font-size: 14px; font-weight: 600; color: #1e4636;">${escapeHtml(order.fulfillment_label)}</div>
      ${fulfillmentLocation ? `<div style="font-size: 13px; color: #4a423d; margin-top: 4px;"><strong>${L.address}:</strong> ${escapeHtml(fulfillmentLocation)}</div>` : ''}
    </div>` : '';

  const notesRow = notes ? `
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0; vertical-align: top;">${L.notes}</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0;">${escapeHtml(notes)}</td>
      </tr>` : '';

  return `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; background: #faf7f2; padding: 24px 12px; color: #333;">
<div style="max-width: 480px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; box-shadow: 0 2px 12px rgba(0,0,0,0.07);">

  <div style="background: #1e4636; padding: 28px 32px 24px; text-align: center;">
    <img src="https://muy-rico.com/muy_rico_logo_email.png" alt="Muy Rico Bakery" width="180" style="width: 180px; max-width: 60%; height: auto; display: block; margin: 0 auto 10px;" />
    <div style="color: #d4edda; font-size: 12px; letter-spacing: 3px; font-weight: 600;">${L.receipt}</div>
  </div>

  <div style="padding: 28px 32px 8px;">
    <h2 style="margin: 0 0 6px; color: #2d7a46; font-size: 20px;">${L.thanks}</h2>
    <p style="margin: 0 0 20px; color: #6b615a; font-size: 14px; line-height: 1.5;">${customer} — ${L.paidNote}</p>

    <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0;">${L.date}</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0;">${orderDate}</td>
      </tr>
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0;">${L.payment}</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0;">${methodLabel}</td>
      </tr>
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0;">${L.statusLabel}</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0;">${statusLabel}</td>
      </tr>
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0;">${L.pickup}</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0;">${order.pickup_date || '—'}${order.pickup_time ? ' ' + order.pickup_time : ''}</td>
      </tr>
      <tr>
        <td style="color: #8a8078; font-size: 13px; padding: 3px 0;">Order</td>
        <td style="color: #4a423d; font-size: 13px; text-align: right; padding: 3px 0; font-weight: 600;">#${order.id}</td>
      </tr>${notesRow}
    </table>
    ${fulfillmentBox}

    <table style="width: 100%; border-collapse: collapse;">
      <thead>
        <tr>
          <th style="text-align: left; color: #8a8078; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; padding-bottom: 8px; border-bottom: 2px solid #1e4636;">${L.item}</th>
          <th style="text-align: center; color: #8a8078; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; padding-bottom: 8px; border-bottom: 2px solid #1e4636;">${L.qty}</th>
          <th style="text-align: right; color: #8a8078; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; padding-bottom: 8px; border-bottom: 2px solid #1e4636;">${L.amount}</th>
        </tr>
      </thead>
      <tbody>${itemRows}</tbody>
      <tfoot>${discountRows}
        <tr>
          <td colspan="2" style="padding: 14px 0 4px; color: #1e4636; font-size: 15px; font-weight: 700;">${L.total}</td>
          <td style="padding: 14px 0 4px; color: #1e4636; font-size: 18px; font-weight: 700; text-align: right;">${total}</td>
        </tr>
        ${payments !== null ? `
        <tr>
          <td colspan="3" style="padding: 16px 0 4px; border-top: 1px dashed #e3dcd2; color: #8a8078; font-size: 11px; letter-spacing: 1px; text-transform: uppercase;">${L.paymentsReceived}</td>
        </tr>
        ${payments.length ? payments.map((p) => `
        <tr>
          <td style="padding: 4px 0; color: #4a423d; font-size: 13px;">${escapeHtml(p.date)}</td>
          <td style="padding: 4px 0; color: #8a8078; font-size: 13px; text-align: center;">${escapeHtml(p.methodLabel)}</td>
          <td style="padding: 4px 0; color: #4a423d; font-size: 13px; text-align: right;">$${(Number(p.amountCents) / 100).toFixed(2)}</td>
        </tr>`).join('') : '<tr><td colspan="3" style="padding: 4px 0; color: #8a8078; font-size: 13px;">—</td></tr>'}
        <tr>
          <td colspan="2" style="padding: 10px 0 4px; color: #2d7a46; font-size: 13px; font-weight: 600;">${L.paidToDate}</td>
          <td style="padding: 10px 0 4px; color: #2d7a46; font-size: 13px; font-weight: 600; text-align: right;">&minus;$${(payments.reduce((s, p) => s + (Number(p.amountCents) || 0), 0) / 100).toFixed(2)}</td>
        </tr>
        ${balanceCents !== null ? `
        <tr>
          <td colspan="2" style="padding: 4px 0 14px; color: #1e4636; font-size: 15px; font-weight: 700;">${L.balanceDue}</td>
          <td style="padding: 4px 0 14px; color: #1e4636; font-size: 18px; font-weight: 700; text-align: right;">$${(balanceCents / 100).toFixed(2)}</td>
        </tr>` : ''}` : ''}
      </tfoot>
    </table>
    ${isStatement ? `
    <div style="text-align: center; margin: 22px 0 6px;">
      <a href="${escapeHtml(payUrl)}" style="display: inline-block; background: #1e4636; color: #ffffff; font-size: 15px; font-weight: 600; padding: 12px 28px; border-radius: 10px; text-decoration: none;">${L.payNow} — $${(balanceCents / 100).toFixed(2)}</a>
    </div>` : ''}
  </div>

  <div style="padding: 20px 32px 28px;">
    <p style="color: #8a8078; font-size: 13px; line-height: 1.6; margin: 0 0 6px;">${L.contact}</p>
    <p style="color: #b8ada2; font-size: 12px; margin: 14px 0 0; text-align: center;">${L.footer}</p>
  </div>

</div>
</div>`;
}
