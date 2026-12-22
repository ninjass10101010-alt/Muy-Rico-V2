(function () {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (document.getElementById('mr-chat-launcher')) return;

  const isDev = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const API_BASE = isDev
    ? 'http://localhost:8787'
    : 'https://muy-rico-orders-api.bexgarcia0208.workers.dev';

  const SUPPORTS_POPOVER =
    typeof HTMLElement !== 'undefined' && Object.hasOwn(HTMLElement.prototype, 'popover');

  const COPY = {
    en: {
      launcher: 'Ask Muy Rico',
      title: 'Muy Rico Helper',
      subtitle: 'AI first-response · Jeff & Bex reply from @muy-rico.com',
      close: 'Close chat',
      greeting:
        "Hi! I'm Muy Rico's helper. Ask about this week's bake drop, delivery ZIPs, custom cakes, or Coquí Prints — or message Jeff & Bex directly anytime.",
      placeholder: 'Ask a question (e.g. menu, ZIP 49423, pickup)...',
      send: 'Send',
      thinking: 'Checking live menu...',
      handoffBtn: 'Message Jeff & Bex',
      handoffHint: 'Need Jeff or Bex to verify ingredients, an order, or a custom request?',
      backToChat: '← Back to chat',
      formHeading: 'Message Jeff & Bex directly',
      formSub: "We'll reply personally from jeff@muy-rico.com or bex@muy-rico.com.",
      nameLabel: 'Your Name *',
      emailLabel: 'Email *',
      phoneLabel: 'Phone (optional)',
      msgLabel: 'How can we help? *',
      msgPlaceholder: 'Share your question, allergy check, or order details...',
      submitBtn: 'Send to Jeff & Bex',
      sendingBtn: 'Sending...',
      sentTitle: 'Message sent!',
      sentBody: 'Thank you! Jeff or Bex received your note and will reply soon from @muy-rico.com.',
      errFallback: 'Could not connect right now — please tap "Message Jeff & Bex" to send us your note directly.',
      chips: [
        { label: "This week's menu", text: "What is on this week's bake drop menu and prices?" },
        { label: 'Delivery ZIPs', text: 'Which ZIP codes do you deliver to and what are the fees?' },
        { label: 'Pickup & payment', text: 'How do Holland pickup waves and payment work?' },
        { label: 'Custom cake / 3D print', text: 'How do I request a custom cake or 3D print from Coquí Prints?' },
      ],
    },
    es: {
      launcher: 'Pregunta a Muy Rico',
      title: 'Asistente Muy Rico',
      subtitle: 'Respuesta rápida · Jeff y Bex responden desde @muy-rico.com',
      close: 'Cerrar chat',
      greeting:
        '¡Hola! Soy el asistente de Muy Rico. Pregunta sobre el menú semanal, entregas, pasteles personalizados o Coquí Prints — o escribe directo a Jeff y Bex.',
      placeholder: 'Escribe tu pregunta (ej. menú, ZIP 49423, recogida)...',
      send: 'Enviar',
      thinking: 'Consultando el menú...',
      handoffBtn: 'Escribir a Jeff y Bex',
      handoffHint: '¿Necesitas verificar alergias, un pedido o algo personalizado?',
      backToChat: '← Volver al chat',
      formHeading: 'Escribe directo a Jeff y Bex',
      formSub: 'Te responderemos personalmente desde jeff@muy-rico.com o bex@muy-rico.com.',
      nameLabel: 'Tu Nombre *',
      emailLabel: 'Correo *',
      phoneLabel: 'Teléfono (opcional)',
      msgLabel: '¿En qué te podemos ayudar? *',
      msgPlaceholder: 'Escribe tu pregunta, consulta de ingredientes o detalles...',
      submitBtn: 'Enviar a Jeff y Bex',
      sendingBtn: 'Enviando...',
      sentTitle: '¡Mensaje enviado!',
      sentBody: '¡Gracias! Jeff o Bex recibieron tu mensaje y te responderán pronto desde @muy-rico.com.',
      errFallback: 'No pudimos conectar — toca "Escribir a Jeff y Bex" para dejarnos tu mensaje directo.',
      chips: [
        { label: 'Menú semanal', text: '¿Qué hay en el menú semanal de esta semana y cuánto cuesta?' },
        { label: 'Zonas de entrega', text: '¿En qué códigos postales entregan y cuánto cuesta el envío?' },
        { label: 'Recogida y pago', text: '¿Cómo funcionan los horarios de recogida en Holland y el pago?' },
        { label: 'Pastel / 3D personalizado', text: '¿Cómo pido un pastel personalizado o una impresión 3D de Coquí Prints?' },
      ],
    },
  };

  function getLang() {
    const htmlLang = (document.documentElement.lang || '').toLowerCase();
    if (htmlLang.startsWith('es')) return 'es';
    if (htmlLang.startsWith('en')) return 'en';
    try {
      return localStorage.getItem('lang') === 'es' ? 'es' : 'en';
    } catch {
      return 'en';
    }
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function formatReplyHtml(text) {
    const escaped = escapeHtml(text);
    const linked = escaped.replace(
      /(https?:\/\/muy-rico\.com\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=-]*)/g,
      '<a href="$1" class="mr-chat-link">$1</a>'
    );
    return linked.replace(/\n/g, '<br>');
  }

  // Inject scoped styles (WCAG AA contrast, Forced Colors safe, reduced motion safe)
  const style = document.createElement('style');
  style.id = 'mr-chat-styles';
  style.textContent = `
    .mr-chat-launcher {
      position: fixed;
      right: 1rem;
      bottom: 1.1rem;
      z-index: 440;
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      padding: 0.72rem 1.05rem;
      border-radius: 999px;
      border: 1.5px solid rgba(250, 246, 236, 0.35);
      background: #1E4636;
      color: #FAF6EC;
      font-family: 'Figtree', -apple-system, BlinkMacSystemFont, sans-serif;
      font-size: 0.88rem;
      font-weight: 700;
      letter-spacing: 0.01em;
      box-shadow: 0 10px 28px rgba(22, 53, 42, 0.28);
      cursor: pointer;
      transition: transform 0.16s ease, background 0.16s ease, bottom 0.2s ease;
    }
    .mr-chat-launcher:hover {
      background: #16352A;
      transform: translateY(-1px);
    }
    .mr-chat-launcher:focus-visible {
      outline: 2.5px solid #BC5548;
      outline-offset: 3px;
    }
    .mr-chat-launcher.mr-chat-lifted {
      bottom: var(--mr-chat-lift, 5.85rem);
    }
    .mr-chat-launcher svg {
      width: 18px;
      height: 18px;
      flex-shrink: 0;
    }

    dialog.mr-chat-dialog {
      position: fixed;
      inset: auto 1rem 4.85rem auto;
      margin: 0;
      padding: 0;
      width: min(385px, calc(100vw - 1.5rem));
      max-height: min(600px, calc(100dvh - 6.5rem));
      border-radius: 22px;
      border: 1.5px solid rgba(30, 70, 54, 0.2);
      background: #FFFDF7;
      color: #243B30;
      box-shadow: 0 22px 54px rgba(22, 53, 42, 0.26);
      font-family: 'Figtree', -apple-system, BlinkMacSystemFont, sans-serif;
      overflow: hidden;
      overscroll-behavior: contain;
    }
    dialog.mr-chat-dialog:is(:popover-open, [open]) {
      display: flex;
      flex-direction: column;
    }
    dialog.mr-chat-dialog::backdrop {
      display: none !important;
      background: transparent !important;
      backdrop-filter: none !important;
      -webkit-backdrop-filter: none !important;
      pointer-events: none !important;
    }
    @media (max-width: 520px) {
      dialog.mr-chat-dialog {
        inset: auto 0.75rem 4.65rem 0.75rem;
        width: auto;
        max-height: min(560px, calc(100dvh - 6rem));
      }
      .mr-chat-launcher {
        right: 0.85rem;
        bottom: 0.9rem;
        padding: 0.66rem 0.95rem;
        font-size: 0.84rem;
      }
      .mr-chat-launcher.mr-chat-lifted {
        bottom: var(--mr-chat-lift, 5.85rem);
      }
    }

    .mr-chat-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.75rem;
      padding: 0.9rem 1rem;
      background: #1E4636;
      color: #FAF6EC;
      border-bottom: 1px solid rgba(250, 246, 236, 0.14);
    }
    .mr-chat-head-title {
      margin: 0;
      font-family: 'Playfair Display', Georgia, serif;
      font-size: 1.05rem;
      font-weight: 600;
      line-height: 1.2;
      color: #FAF6EC;
    }
    .mr-chat-head-sub {
      margin: 0.15rem 0 0;
      font-size: 0.72rem;
      color: rgba(250, 246, 236, 0.84);
      line-height: 1.3;
    }
    .mr-chat-close {
      width: 32px;
      height: 32px;
      border-radius: 50%;
      border: 1px solid rgba(250, 246, 236, 0.28);
      background: rgba(250, 246, 236, 0.1);
      color: #FAF6EC;
      font-size: 1.2rem;
      line-height: 1;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
    }
    .mr-chat-close:hover {
      background: rgba(250, 246, 236, 0.22);
    }

    .mr-chat-body {
      flex: 1;
      min-height: 220px;
      overflow-y: auto;
      padding: 0.95rem 0.95rem 0.75rem;
      display: flex;
      flex-direction: column;
      gap: 0.65rem;
      background: #FAF6EC;
    }
    .mr-chat-bubble {
      max-width: 88%;
      padding: 0.65rem 0.85rem;
      border-radius: 16px;
      font-size: 0.87rem;
      line-height: 1.5;
      word-wrap: break-word;
    }
    .mr-chat-bubble.bot {
      align-self: flex-start;
      background: #FFFFFF;
      color: #243B30;
      border: 1px solid rgba(30, 70, 54, 0.14);
      border-bottom-left-radius: 5px;
    }
    .mr-chat-bubble.user {
      align-self: flex-end;
      background: #1E4636;
      color: #FAF6EC;
      border-bottom-right-radius: 5px;
    }
    .mr-chat-link {
      color: #9A3D31;
      font-weight: 700;
      text-decoration: underline;
    }
    .mr-chat-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 0.4rem;
      margin-top: 0.15rem;
    }
    .mr-chat-chip {
      padding: 0.36rem 0.72rem;
      border-radius: 999px;
      border: 1px solid rgba(30, 70, 54, 0.28);
      background: #FFFDF7;
      color: #1E4636;
      font-family: inherit;
      font-size: 0.76rem;
      font-weight: 700;
      cursor: pointer;
      transition: background 0.14s ease, color 0.14s ease;
    }
    .mr-chat-chip:hover {
      background: #1E4636;
      color: #FAF6EC;
    }
    .mr-chat-handoff-bar {
      padding: 0.6rem 0.8rem;
      border-radius: 12px;
      background: #FDF3DF;
      border: 1px solid rgba(138, 83, 0, 0.25);
      color: #6B3F00;
      font-size: 0.78rem;
      line-height: 1.4;
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
    }
    .mr-chat-handoff-cta {
      align-self: flex-start;
      padding: 0.4rem 0.8rem;
      border-radius: 999px;
      border: none;
      background: #BC5548;
      color: #FFFFFF;
      font-family: inherit;
      font-size: 0.78rem;
      font-weight: 700;
      cursor: pointer;
    }
    .mr-chat-handoff-cta:hover {
      background: #A24437;
    }

    .mr-chat-foot {
      padding: 0.7rem 0.8rem 0.75rem;
      background: #FFFDF7;
      border-top: 1px solid rgba(30, 70, 54, 0.14);
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
    }
    .mr-chat-input-row {
      display: flex;
      gap: 0.45rem;
      align-items: center;
    }
    .mr-chat-input {
      flex: 1;
      min-width: 0;
      padding: 0.62rem 0.8rem;
      border-radius: 12px;
      border: 1.5px solid rgba(30, 70, 54, 0.25);
      background: #FAF6EC;
      color: #243B30;
      font-family: inherit;
      font-size: 0.88rem;
    }
    .mr-chat-input:focus {
      outline: none;
      border-color: #1E4636;
      background: #FFFFFF;
    }
    .mr-chat-send {
      padding: 0.62rem 0.95rem;
      border-radius: 12px;
      border: none;
      background: #1E4636;
      color: #FAF6EC;
      font-family: inherit;
      font-size: 0.84rem;
      font-weight: 700;
      cursor: pointer;
      flex-shrink: 0;
    }
    .mr-chat-send:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .mr-chat-human-link {
      align-self: flex-start;
      padding: 0;
      border: none;
      background: transparent;
      color: #9A3D31;
      font-family: inherit;
      font-size: 0.76rem;
      font-weight: 700;
      cursor: pointer;
      text-decoration: underline;
    }

    .mr-chat-form-wrap {
      flex: 1;
      overflow-y: auto;
      padding: 0.95rem;
      background: #FAF6EC;
      display: none;
      flex-direction: column;
      gap: 0.65rem;
    }
    .mr-chat-form-wrap.active {
      display: flex;
    }
    .mr-chat-field label {
      display: block;
      font-size: 0.76rem;
      font-weight: 700;
      color: #1E4636;
      margin-bottom: 0.22rem;
    }
    .mr-chat-field input,
    .mr-chat-field textarea {
      width: 100%;
      box-sizing: border-box;
      padding: 0.56rem 0.72rem;
      border-radius: 10px;
      border: 1.5px solid rgba(30, 70, 54, 0.24);
      background: #FFFFFF;
      color: #243B30;
      font-family: inherit;
      font-size: 0.86rem;
    }
    .mr-chat-field input:focus,
    .mr-chat-field textarea:focus {
      outline: none;
      border-color: #1E4636;
    }
    .mr-chat-status {
      font-size: 0.8rem;
      font-weight: 600;
      margin: 0;
    }
    @media (forced-colors: active) {
      .mr-chat-launcher,
      dialog.mr-chat-dialog,
      .mr-chat-bubble {
        border: 2px solid CanvasText !important;
      }
    }
  `;
  document.head.appendChild(style);

  // Build DOM elements
  const launcher = document.createElement('button');
  launcher.type = 'button';
  launcher.id = 'mr-chat-launcher';
  launcher.className = 'mr-chat-launcher';
  if (SUPPORTS_POPOVER) {
    launcher.setAttribute('popovertarget', 'mr-chat-dialog');
  }
  launcher.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><span id="mr-chat-launcher-text"></span>';

  const dialog = document.createElement('dialog');
  dialog.id = 'mr-chat-dialog';
  dialog.className = 'mr-chat-dialog';
  dialog.setAttribute('aria-labelledby', 'mr-chat-title');
  if (SUPPORTS_POPOVER) {
    dialog.setAttribute('popover', 'manual');
  }
  dialog.innerHTML = `
    <div class="mr-chat-head">
      <div>
        <h2 class="mr-chat-head-title" id="mr-chat-title"></h2>
        <p class="mr-chat-head-sub" id="mr-chat-subtitle"></p>
      </div>
      <button type="button" class="mr-chat-close" id="mr-chat-close" ${SUPPORTS_POPOVER ? 'popovertarget="mr-chat-dialog" popovertargetaction="hide"' : ''}>×</button>
    </div>
    <div class="mr-chat-body" id="mr-chat-body" aria-live="polite"></div>
    <div class="mr-chat-foot" id="mr-chat-foot">
      <form class="mr-chat-input-row" id="mr-chat-input-form">
        <input type="text" class="mr-chat-input" id="mr-chat-input" maxlength="400" autocomplete="off" />
        <button type="submit" class="mr-chat-send" id="mr-chat-send"></button>
      </form>
      <button type="button" class="mr-chat-human-link" id="mr-chat-open-handoff"></button>
    </div>
    <div class="mr-chat-form-wrap" id="mr-chat-form-wrap">
      <button type="button" class="mr-chat-human-link" id="mr-chat-back-btn"></button>
      <div>
        <strong id="mr-chat-form-heading" style="font-family:'Playfair Display',Georgia,serif;font-size:1.05rem;color:#1E4636;"></strong>
        <p id="mr-chat-form-sub" style="margin:0.2rem 0 0;font-size:0.78rem;color:#4D635A;"></p>
      </div>
      <form id="mr-chat-support-form" style="display:flex;flex-direction:column;gap:0.55rem;">
        <div class="mr-chat-field">
          <label for="mr-sup-name" id="mr-sup-name-lbl"></label>
          <input type="text" id="mr-sup-name" required autocomplete="name" />
        </div>
        <div class="mr-chat-field">
          <label for="mr-sup-email" id="mr-sup-email-lbl"></label>
          <input type="email" id="mr-sup-email" required autocomplete="email" />
        </div>
        <div class="mr-chat-field">
          <label for="mr-sup-phone" id="mr-sup-phone-lbl"></label>
          <input type="tel" id="mr-sup-phone" autocomplete="tel" />
        </div>
        <div class="mr-chat-field">
          <label for="mr-sup-msg" id="mr-sup-msg-lbl"></label>
          <textarea id="mr-sup-msg" rows="3" required></textarea>
        </div>
        <button type="submit" class="mr-chat-send" id="mr-sup-submit" style="width:100%;"></button>
        <p class="mr-chat-status" id="mr-sup-status"></p>
      </form>
    </div>
  `;

  document.body.appendChild(launcher);
  document.body.appendChild(dialog);

  const state = {
    lang: getLang(),
    busy: false,
    handoffOpen: false,
    messages: [], // { role: 'user' | 'assistant', text: string, suggestHandoff?: boolean }
    lastUserMessage: '',
  };

  const els = {
    launcherText: document.getElementById('mr-chat-launcher-text'),
    title: document.getElementById('mr-chat-title'),
    subtitle: document.getElementById('mr-chat-subtitle'),
    closeBtn: document.getElementById('mr-chat-close'),
    body: document.getElementById('mr-chat-body'),
    foot: document.getElementById('mr-chat-foot'),
    inputForm: document.getElementById('mr-chat-input-form'),
    input: document.getElementById('mr-chat-input'),
    sendBtn: document.getElementById('mr-chat-send'),
    openHandoffBtn: document.getElementById('mr-chat-open-handoff'),
    formWrap: document.getElementById('mr-chat-form-wrap'),
    backBtn: document.getElementById('mr-chat-back-btn'),
    formHeading: document.getElementById('mr-chat-form-heading'),
    formSub: document.getElementById('mr-chat-form-sub'),
    nameLbl: document.getElementById('mr-sup-name-lbl'),
    emailLbl: document.getElementById('mr-sup-email-lbl'),
    phoneLbl: document.getElementById('mr-sup-phone-lbl'),
    msgLbl: document.getElementById('mr-sup-msg-lbl'),
    supForm: document.getElementById('mr-chat-support-form'),
    supName: document.getElementById('mr-sup-name'),
    supEmail: document.getElementById('mr-sup-email'),
    supPhone: document.getElementById('mr-sup-phone'),
    supMsg: document.getElementById('mr-sup-msg'),
    supSubmit: document.getElementById('mr-sup-submit'),
    supStatus: document.getElementById('mr-sup-status'),
  };

  function isDialogOpen() {
    if (SUPPORTS_POPOVER) {
      try {
        return dialog.matches(':popover-open');
      } catch {}
    }
    return dialog.hasAttribute('open');
  }

  function closeDialog() {
    if (SUPPORTS_POPOVER) {
      try {
        dialog.hidePopover();
        return;
      } catch {}
    }
    if (typeof dialog.close === 'function' && dialog.open) dialog.close();
  }

  if (!SUPPORTS_POPOVER) {
    launcher.addEventListener('click', function () {
      if (dialog.open) dialog.close();
      else if (typeof dialog.show === 'function') dialog.show();
      else dialog.setAttribute('open', '');
    });
    els.closeBtn.addEventListener('click', closeDialog);
  }

  // Esc key closes non-modal popover/dialog cleanly
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && isDialogOpen()) {
      closeDialog();
    }
  });

  function applyStaticCopy() {
    state.lang = getLang();
    const c = COPY[state.lang];
    els.launcherText.textContent = c.launcher;
    els.title.textContent = c.title;
    els.subtitle.textContent = c.subtitle;
    els.closeBtn.setAttribute('aria-label', c.close);
    els.input.placeholder = c.placeholder;
    els.sendBtn.textContent = c.send;
    els.openHandoffBtn.textContent = '✉️ ' + c.handoffBtn;
    els.backBtn.textContent = c.backToChat;
    els.formHeading.textContent = c.formHeading;
    els.formSub.textContent = c.formSub;
    els.nameLbl.textContent = c.nameLabel;
    els.emailLbl.textContent = c.emailLabel;
    els.phoneLbl.textContent = c.phoneLabel;
    els.msgLbl.textContent = c.msgLabel;
    els.supMsg.placeholder = c.msgPlaceholder;
    els.supSubmit.textContent = c.submitBtn;
    renderMessages();
  }

  function prefillFromCheckoutForms() {
    const nameInput = document.getElementById('wk-name') || document.getElementById('name');
    const emailInput = document.getElementById('wk-email') || document.getElementById('email');
    const phoneInput = document.getElementById('wk-phone') || document.getElementById('phone');
    if (nameInput && !els.supName.value.trim() && nameInput.value && nameInput.value.trim()) {
      els.supName.value = nameInput.value.trim();
    }
    if (emailInput && !els.supEmail.value.trim() && emailInput.value && emailInput.value.trim()) {
      els.supEmail.value = emailInput.value.trim();
    }
    if (phoneInput && !els.supPhone.value.trim() && phoneInput.value && phoneInput.value.trim()) {
      els.supPhone.value = phoneInput.value.trim();
    }
  }

  function pickBestCustomerIssue() {
    const isShortConfirm = function (s) {
      return /^(yes|yeah|yep|sure|ok|okay|please|yes please|can you|could you|send it|s[ií]|por favor|claro)[.!? ]*$/i.test(String(s || '').trim());
    };
    const userMsgs = state.messages
      .filter(function (m) { return m.role === 'user' && m.text && !isShortConfirm(m.text); })
      .map(function (m) { return m.text.trim(); });
    if (userMsgs.length > 0) return userMsgs.slice(-2).join(' — ');
    return state.lastUserMessage || '';
  }

  function setHandoffMode(open) {
    state.handoffOpen = Boolean(open);
    els.body.style.display = state.handoffOpen ? 'none' : 'flex';
    els.foot.style.display = state.handoffOpen ? 'none' : 'flex';
    els.formWrap.classList.toggle('active', state.handoffOpen);
    if (state.handoffOpen) {
      prefillFromCheckoutForms();
      if (!els.supMsg.value.trim()) {
        els.supMsg.value = pickBestCustomerIssue();
      }
      els.supStatus.textContent = '';
      if (els.supName.value.trim() && els.supEmail.value.trim()) {
        els.supSubmit.focus();
      } else {
        els.supName.focus();
      }
    } else {
      els.input.focus();
    }
  }

  function renderMessages() {
    const c = COPY[state.lang];
    const htmlParts = [];

    // Greeting bubble
    htmlParts.push(`<div class="mr-chat-bubble bot">${escapeHtml(c.greeting)}</div>`);

    // Quick-reply chips when conversation hasn't started yet
    if (state.messages.length === 0) {
      const chipsHtml = c.chips
        .map(function (chip, i) {
          return `<button type="button" class="mr-chat-chip" data-chip-idx="${i}">${escapeHtml(chip.label)}</button>`;
        })
        .join('');
      htmlParts.push(`<div class="mr-chat-chips">${chipsHtml}</div>`);
    }

    for (const m of state.messages) {
      if (m.role === 'user') {
        htmlParts.push(`<div class="mr-chat-bubble user">${escapeHtml(m.text)}</div>`);
      } else {
        htmlParts.push(`<div class="mr-chat-bubble bot">${formatReplyHtml(m.text)}</div>`);
        if (m.suggestHandoff) {
          htmlParts.push(
            `<div class="mr-chat-handoff-bar"><span>${escapeHtml(c.handoffHint)}</span><button type="button" class="mr-chat-handoff-cta" data-open-handoff="1">${escapeHtml(c.handoffBtn)}</button></div>`
          );
        }
      }
    }

    if (state.busy) {
      htmlParts.push(`<div class="mr-chat-bubble bot" style="opacity:0.75;font-style:italic;">${escapeHtml(c.thinking)}</div>`);
    }

    els.body.innerHTML = htmlParts.join('');
    els.body.scrollTop = els.body.scrollHeight;
  }

  async function sendQuestion(text) {
    const clean = String(text || '').trim();
    if (!clean || state.busy) return;
    state.lastUserMessage = clean;
    const historyPayload = state.messages.slice(-6).map(function (m) {
      return { role: m.role === 'assistant' ? 'assistant' : 'user', content: m.text };
    });

    state.messages.push({ role: 'user', text: clean });
    state.busy = true;
    els.input.value = '';
    els.sendBtn.disabled = true;
    renderMessages();

    try {
      const res = await fetch(API_BASE + '/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: clean,
          history: historyPayload,
          language: state.lang,
          page_path: location.pathname || '/',
        }),
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok || !data.reply) {
        throw new Error(data.error || 'Chat unavailable');
      }
      state.messages.push({
        role: 'assistant',
        text: data.reply,
        suggestHandoff: Boolean(data.suggest_handoff),
      });
      if (data.open_handoff) {
        setTimeout(function () { setHandoffMode(true); }, 180);
      }
    } catch {
      state.messages.push({
        role: 'assistant',
        text: COPY[state.lang].errFallback,
        suggestHandoff: true,
      });
    } finally {
      state.busy = false;
      els.sendBtn.disabled = false;
      renderMessages();
    }
  }

  els.body.addEventListener('click', function (e) {
    const chipBtn = e.target.closest('[data-chip-idx]');
    if (chipBtn) {
      const idx = Number(chipBtn.getAttribute('data-chip-idx'));
      const chip = COPY[state.lang].chips[idx];
      if (chip) sendQuestion(chip.text);
      return;
    }
    const handoffBtn = e.target.closest('[data-open-handoff]');
    if (handoffBtn) {
      setHandoffMode(true);
    }
  });

  els.inputForm.addEventListener('submit', function (e) {
    e.preventDefault();
    sendQuestion(els.input.value);
  });

  els.openHandoffBtn.addEventListener('click', function () {
    setHandoffMode(true);
  });
  els.backBtn.addEventListener('click', function () {
    setHandoffMode(false);
  });

  els.supForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    const c = COPY[state.lang];
    els.supSubmit.disabled = true;
    els.supSubmit.textContent = c.sendingBtn;
    els.supStatus.textContent = '';

    const topicGuess = /coqui-prints/i.test(location.pathname)
      ? 'coqui_prints'
      : /quote/i.test(location.pathname)
        ? 'custom_cake'
        : /weekly/i.test(location.pathname)
          ? 'weekly_drop'
          : 'general';

    try {
      const res = await fetch(API_BASE + '/api/support-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_name: els.supName.value.trim(),
          customer_email: els.supEmail.value.trim(),
          customer_phone: els.supPhone.value.trim() || null,
          message: els.supMsg.value.trim(),
          topic: topicGuess,
          page_path: location.pathname || '/',
          language: state.lang,
          transcript: state.messages.map(function (m) {
            return { role: m.role === 'assistant' ? 'assistant' : 'customer', text: m.text };
          }),
        }),
      });
      const data = await res.json().catch(function () { return {}; });
      if (!res.ok) throw new Error(data.error || 'Could not send message');

      els.supForm.reset();
      els.supStatus.style.color = '#165B33';
      els.supStatus.textContent = c.sentTitle + ' ' + c.sentBody;
      state.messages.push({ role: 'assistant', text: c.sentBody });
    } catch (err) {
      els.supStatus.style.color = '#8B241B';
      els.supStatus.textContent = err.message || 'Could not send message.';
    } finally {
      els.supSubmit.disabled = false;
      els.supSubmit.textContent = c.submitBtn;
    }
  });

  // Sync language automatically whenever the page's EN/ES switcher updates <html lang>
  const langObserver = new MutationObserver(function () {
    if (getLang() !== state.lang) applyStaticCopy();
  });
  langObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });

  // Lift chat launcher above weekly.html's sticky cart bar when visible
  function syncStickyBarLift() {
    const sticky = document.getElementById('wk-sticky-bar');
    const isVisible = Boolean(sticky && sticky.classList.contains('visible'));
    launcher.classList.toggle('mr-chat-lifted', isVisible);
    if (!isVisible) {
      launcher.style.removeProperty('--mr-chat-lift');
      return;
    }
    const measure = function () {
      if (!sticky.classList.contains('visible')) return;
      const rect = sticky.getBoundingClientRect();
      const occupiedBottom = rect.height > 0 ? Math.max(rect.height, window.innerHeight - rect.top) : 88;
      launcher.style.setProperty('--mr-chat-lift', Math.ceil(occupiedBottom + 12) + 'px');
    };
    measure();
    requestAnimationFrame(measure);
  }
  const stickyEl = document.getElementById('wk-sticky-bar');
  if (stickyEl) {
    new MutationObserver(syncStickyBarLift).observe(stickyEl, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true,
      subtree: true,
    });
    if (typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(syncStickyBarLift).observe(stickyEl);
    }
    window.addEventListener('resize', syncStickyBarLift, { passive: true });
    syncStickyBarLift();
  }

  applyStaticCopy();
})();
