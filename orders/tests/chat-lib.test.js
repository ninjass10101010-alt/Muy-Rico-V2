import { describe, it, expect } from 'vitest';
import {
  SENDER_IDENTITIES,
  resolveSenderIdentity,
  sanitizeChatTurn,
  detectSensitiveOrHandoffIntent,
  buildBakerySystemPrompt,
  buildFallbackChatReply,
  sanitizeSupportMessageInput,
  buildSupportReplyEmail,
  guardChatReplyHallucination,
  buildSupportOwnerEmail,
} from '../workers/chat-lib.js';

const SAMPLE_LIVE_DROP = {
  id: 'drop_xmas_mxlbybb1',
  title_en: 'Holiday Bake Drop',
  title_es: 'Menú Navideño',
  state: 'live',
  pickup_date: '2026-12-20',
  closes_at: '2026-12-18T02:00:00.000Z',
  pickup_address_hint: 'Holland, MI (exact address emailed upon payment)',
  pickup_address_full: '999 SECRET HOME STREET, HOLLAND MI 49423',
  pickup_slots: [{ id: 'wave_1', label: '2:00 PM – 3:00 PM', remaining_slots: 8 }],
  delivery_enabled: true,
  delivery_window: '4:00 PM – 6:00 PM',
  delivery_zones: [
    { id: 'holland', name: 'Holland', zips: ['49423', '49424'], fee_cents: 500, min_order_cents: 1500 },
  ],
  meetup_enabled: false,
  items: [
    {
      id: 'it_coquis',
      name_en: 'Chocolate Chip Coquis',
      unit_label_en: 'Pack of 6',
      price_cents: 1800,
      remaining_qty: 10,
      max_per_order: 3,
      material_cost_cents: 299,
    },
  ],
};

describe('chat-lib (AI concierge + @muy-rico.com support inbox)', () => {
  it('resolves allowed @muy-rico.com sender identities strictly without allowing spoofing', () => {
    expect(resolveSenderIdentity('jeff')).toEqual(SENDER_IDENTITIES.jeff);
    expect(resolveSenderIdentity('jeff@muy-rico.com').email).toBe('jeff@muy-rico.com');
    expect(resolveSenderIdentity('bex')).toEqual(SENDER_IDENTITIES.bex);
    expect(resolveSenderIdentity('bex@muy-rico.com').from).toBe('Bex — Muy Rico <bex@muy-rico.com>');
    expect(resolveSenderIdentity('orders').email).toBe('orders@muy-rico.com');
    expect(resolveSenderIdentity('evil@spoof.com').email).toBe('jeff@muy-rico.com');
  });

  it('builds grounded system prompt with live drop & prints data while NEVER leaking pickup_address_full', () => {
    const prompt = buildBakerySystemPrompt({
      liveDrops: [
        {
          ...SAMPLE_LIVE_DROP,
          items: [
            ...SAMPLE_LIVE_DROP.items,
            {
              id: 'it_box',
              name_en: 'Cookie Set of 4',
              item_type: 'cookie_box',
              box_size: 4,
              price_cents: 1600,
              remaining_qty: 20,
              max_per_order: 3,
              flavors: [
                { name_en: 'Chocolate Chip Coqui', description_en: 'Sea salt chocolate chip comfort' },
              ],
            },
            {
              id: 'it_cin',
              name_en: 'Cinnamon Rolls',
              item_type: 'packs',
              price_cents: 1600,
              remaining_qty: 12,
              max_per_order: 3,
              packs: [
                { label_en: 'Pack of 4', price_cents: 1600 },
                { label_en: 'Dozen (12)', price_cents: 4000 },
              ],
            },
          ],
        },
      ],
      activePrints: [{ name: 'Coquí Frog Flexi', price_cents: 800, print_category: 'Flexis', stock_qty: 5 }],
      regularProducts: [{ name: 'Conchas (6)', category: 'Bread', price: 11, allergens: 'Contains: wheat, milk, eggs.' }],
      storefrontMode: 'weekly_only',
      language: 'en',
      pagePath: '/weekly',
    });
    expect(prompt).toContain('Holiday Bake Drop');
    expect(prompt).toContain('Chocolate Chip Coquis (Pack of 6): $18.00 · 10 left');
    expect(prompt).toContain('Chocolate Chip Coqui: Sea salt chocolate chip comfort');
    expect(prompt).toContain('Pack Options: Pack of 4: $16.00 | Dozen (12): $40.00');
    expect(prompt).toContain('Conchas (6) [Bread]');
    expect(prompt).toContain('49423');
    expect(prompt).toContain('Coquí Frog Flexi');
    expect(prompt).not.toContain('999 SECRET HOME STREET');
    expect(prompt).not.toContain('299');
  });

  it('flags allergy, refund/order issues, and human requests for handoff', () => {
    expect(detectSensitiveOrHandoffIntent('Are your cookies nut-free?').isAllergy).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Are your cookies nut-free?').suggestHandoff).toBe(true);
    expect(detectSensitiveOrHandoffIntent('I have a peanut allergy').isAllergy).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Hola, ¿los postres tienen nueces? Tengo alergia.').isAllergy).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Hola, ¿los postres tienen nueces? Tengo alergia.').suggestHandoff).toBe(true);
    expect(detectSensitiveOrHandoffIntent('I need to cancel order #92').isOrderIssue).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Can I talk to Bex?').wantsHuman).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Apple Pay failed on checkout').isPaymentIssue).toBe(true);
    expect(detectSensitiveOrHandoffIntent('Apple Pay failed on checkout').suggestHandoff).toBe(true);
    expect(detectSensitiveOrHandoffIntent('What time does pickup start?').suggestHandoff).toBe(false);
  });

  it('intercepts hallucinated "Message sent" replies and opens handoff on confirmation', () => {
    const hall = guardChatReplyHallucination({
      reply: "**Message sent to Jeff & Bex:** Hi Jeff & Bex, customer needs help.",
      message: 'can you contact them?',
      language: 'en',
    });
    expect(hall.intercepted).toBe(true);
    expect(hall.openHandoff).toBe(true);
    expect(hall.reply).not.toContain('Message sent to Jeff & Bex');

    const conf = guardChatReplyHallucination({
      reply: 'Let me know if you need anything else.',
      message: 'yes please',
      history: [
        { role: 'user', content: 'My payment failed' },
        { role: 'assistant', content: 'Please tap Message Jeff & Bex so Jeff and Bex can help.' },
      ],
      language: 'en',
    });
    expect(conf.openHandoff).toBe(true);
  });

  it('builds owner email notifications with reply_to and chat context', () => {
    const email = buildSupportOwnerEmail({
      id: 4,
      customer_name: 'Samantha Wieringa',
      customer_email: 'sam@example.com',
      customer_phone: '616-555-0199',
      page_path: '/weekly',
      topic: 'weekly_drop',
      latest_message: 'Payment error on Apple Pay',
      messages: [{ role: 'customer', text: 'Payment error on Apple Pay' }],
    });
    expect(email.reply_to).toBe('sam@example.com');
    expect(email.subject).toContain('#4');
    expect(email.html).toContain('616-555-0199');
    expect(email.html).toContain('Payment error on Apple Pay');
  });

  it('provides accurate ZIP-checked and allergy-safe deterministic fallback replies', () => {
    const zipOk = buildFallbackChatReply({
      message: 'Do you deliver to 49423?',
      liveDrops: [SAMPLE_LIVE_DROP],
      language: 'en',
    });
    expect(zipOk).toContain('Yes!');
    expect(zipOk).toContain('$5.00');
    expect(zipOk).toContain('$15.00');

    const zipOut = buildFallbackChatReply({
      message: 'Do you deliver to 90210?',
      liveDrops: [SAMPLE_LIVE_DROP],
      language: 'en',
    });
    expect(zipOut).toContain('outside our door-delivery zone');

    const allergy = buildFallbackChatReply({
      message: 'Is the cookie pie gluten free?',
      liveDrops: [SAMPLE_LIVE_DROP],
      language: 'en',
    });
    expect(allergy).toContain('home kitchen');
    expect(allergy).toContain('Message Jeff & Bex');
  });

  it('sanitizes chat turns and support message handoffs cleanly', () => {
    expect(sanitizeChatTurn({ message: '' }).ok).toBe(false);
    const turn = sanitizeChatTurn({
      message: '  Hello!  ',
      language: 'es',
      history: [{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hola' }],
    });
    expect(turn.ok).toBe(true);
    expect(turn.language).toBe('es');
    expect(turn.history).toHaveLength(2);

    const badSub = sanitizeSupportMessageInput({ customer_name: 'Ana', customer_email: 'not-an-email', message: 'Hi' });
    expect(badSub.ok).toBe(false);

    const goodSub = sanitizeSupportMessageInput({
      customer_name: 'Ana Lopez',
      customer_email: 'ana@example.com',
      message: 'Can you do custom teal toppers?',
      topic: 'coqui_prints',
      transcript: [{ role: 'assistant', text: 'Welcome!' }],
    });
    expect(goodSub.ok).toBe(true);
    expect(goodSub.data.messages).toHaveLength(2);
  });

  it('builds branded reply emails with @muy-rico.com from and reply_to headers', () => {
    const email = buildSupportReplyEmail({
      customerName: 'Maria Garcia',
      originalQuestion: 'Do you have conchas this week?',
      replyText: 'Hi Maria! Next drop we will have vanilla & chocolate conchas!',
      sender: SENDER_IDENTITIES.bex,
      language: 'en',
      threadId: 14,
    });
    expect(email.from).toBe('Bex — Muy Rico <bex@muy-rico.com>');
    expect(email.reply_to).toBe('bex+t14@muy-rico.com');
    expect(email.subject).toContain('#14');
    expect(email.html).toContain('Bex — Muy Rico');
    expect(email.text).toContain('bex@muy-rico.com');

    const fallback = buildSupportReplyEmail({
      customerName: 'Maria Garcia',
      replyText: 'Quick follow-up!',
      sender: SENDER_IDENTITIES.bex,
      threadId: 0,
    });
    expect(fallback.reply_to).toBe('bex@muy-rico.com');
  });
});
