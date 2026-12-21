import type {
  MarketItem,
  Product,
  WeeklyDrop,
  WeeklyDropDeliveryZone,
  WeeklyDropFlavor,
  WeeklyDropItem,
  WeeklyDropPickupSlot,
} from "../types";

export const DEFAULT_WEEKLY_SLOTS: WeeklyDropPickupSlot[] = [
  { id: "wave_1", label: "10:00 AM – 11:00 AM", max_orders: 8 },
  { id: "wave_2", label: "11:00 AM – 12:00 PM", max_orders: 8 },
  { id: "wave_3", label: "12:00 PM – 1:00 PM", max_orders: 8 },
];

export const DEFAULT_WEEKLY_ZONES: WeeklyDropDeliveryZone[] = [
  {
    id: "holland",
    name: "Holland",
    zips: ["49423", "49424"],
    fee_cents: 500,
    min_order_cents: 1500,
  },
  {
    id: "zeeland_lakeshore",
    name: "Zeeland / Hudsonville / Jenison",
    zips: ["49464", "49426", "49428"],
    fee_cents: 800,
    min_order_cents: 2500,
  },
  {
    id: "grand_rapids",
    name: "Grand Rapids / Grandville / Wyoming",
    zips: [
      "49418",
      "49503", "49504", "49505", "49506", "49507", "49508", "49509",
      "49512", "49519", "49525", "49544", "49546", "49548",
    ],
    fee_cents: 1500,
    min_order_cents: 4000,
  },
];

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function toLocalDateInput(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

export function toLocalDateTimeInput(isoOrDate: string | Date): string {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return "";
  return `${toLocalDateInput(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatTimeLabel(hhmm: string): string {
  const m = /^(\d{2}):(\d{2})$/.exec((hhmm || "").trim());
  if (!m) return hhmm;
  const h24 = Number(m[1]);
  const min = m[2];
  if (Number.isNaN(h24) || h24 < 0 || h24 > 23) return hhmm;
  const period = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${min} ${period}`;
}

export const SCHEDULE_TIME_OPTIONS: { value: string; label: string }[] = Array.from(
  { length: 36 },
  (_, idx) => {
    const totalMinutes = 6 * 60 + idx * 30;
    const hh = pad2(Math.floor(totalMinutes / 60));
    const mm = pad2(totalMinutes % 60);
    const value = `${hh}:${mm}`;
    return { value, label: formatTimeLabel(value) };
  }
);

export function splitLocalDateTime(isoOrDate: string | Date): {
  date: string;
  time: string;
} {
  const local = toLocalDateTimeInput(isoOrDate);
  if (!local || !local.includes("T")) {
    return { date: "", time: "08:00" };
  }
  const [date, time] = local.split("T");
  return { date: date || "", time: time || "08:00" };
}

export function combineLocalDateTime(dateStr: string, timeStr: string): string | null {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || "").trim());
  if (!dm) return null;
  const tm = /^(\d{2}):(\d{2})$/.exec((timeStr || "").trim());
  const hh = tm ? Number(tm[1]) : 8;
  const mm = tm ? Number(tm[2]) : 0;
  const y = Number(dm[1]);
  const m = Number(dm[2]);
  const d = Number(dm[3]);
  if (
    Number.isNaN(y) ||
    Number.isNaN(m) ||
    Number.isNaN(d) ||
    Number.isNaN(hh) ||
    Number.isNaN(mm) ||
    hh < 0 ||
    hh > 23 ||
    mm < 0 ||
    mm > 59
  ) {
    return null;
  }
  const local = new Date(y, m - 1, d, hh, mm, 0, 0);
  if (Number.isNaN(local.getTime())) return null;
  return local.toISOString();
}

/**
 * Computes the upcoming (or current) Mon 8:00 AM -> Thu 9:00 PM -> Sunday pickup schedule
 * in the user's local timezone.
 */
export function getNextWeeklySchedule(now: Date = new Date()): {
  opensAtIso: string;
  closesAtIso: string;
  pickupDate: string;
} {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = base.getDay(); // 0 Sun, 1 Mon, ... 6 Sat
  // If today is Sun (0), next Monday is +1; if Mon..Wed before Thu, use this Monday or next Monday
  const daysToMonday = day === 0 ? 1 : day === 1 ? 0 : 8 - day;
  const monday = new Date(base);
  monday.setDate(base.getDate() + daysToMonday);
  monday.setHours(8, 0, 0, 0);

  const thursday = new Date(monday);
  thursday.setDate(monday.getDate() + 3);
  thursday.setHours(21, 0, 0, 0);

  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);

  return {
    opensAtIso: monday.toISOString(),
    closesAtIso: thursday.toISOString(),
    pickupDate: toLocalDateInput(sunday),
  };
}

export function createBlankWeeklyDrop(now: Date = new Date()): WeeklyDrop {
  const sched = getNextWeeklySchedule(now);
  return {
    id: `drop_${Date.now().toString(36)}`,
    title_en: "Weekly Pan Dulce & Bread Drop",
    title_es: "Menú Semanal de Pan Dulce",
    subtitle_en: "Small-batch favorites baked fresh for Sunday! Limited quantities — reserve yours before Thursday night.",
    subtitle_es: "¡Favoritos recién horneados para el domingo! Lotes limitados — aparta los tuyos antes del jueves.",
    status: "draft",
    theme: "auto",
    opens_at: sched.opensAtIso,
    closes_at: sched.closesAtIso,
    pickup_date: sched.pickupDate,
    pickup_address_hint: "Holland, MI (exact address emailed upon payment)",
    pickup_address_full: "",
    pickup_slots: DEFAULT_WEEKLY_SLOTS.map((s) => ({ ...s })),
    delivery_enabled: true,
    delivery_window: "1:30 PM – 3:30 PM",
    delivery_max_orders: 8,
    delivery_zones: DEFAULT_WEEKLY_ZONES.map((z) => ({ ...z, zips: [...z.zips] })),
    meetup_enabled: true,
    meetup_label: "Grand Rapids Meetup Drop-Spot",
    meetup_location: "Rivertown Crossings (Grandville) — exact spot sent Sunday morning",
    meetup_window: "2:00 PM – 2:30 PM",
    meetup_fee_cents: 500,
    meetup_min_order_cents: 2000,
    meetup_max_orders: 12,
    items: [],
  };
}

/**
 * Builds a same-day Flash Sale draft (e.g. National Cupcake Day) ready to run
 * alongside an active Weekly Drop without affecting its schedule or pickup waves.
 */
export function createFlashSaleDrop(now: Date = new Date()): WeeklyDrop {
  const pickupDate = toLocalDateInput(now);
  const openTotalMin = Math.floor((now.getHours() * 60 + now.getMinutes()) / 30) * 30;
  const openDt = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(openTotalMin / 60),
    openTotalMin % 60,
    0,
    0
  );

  const closeMinutes =
    now.getHours() < 15
      ? 18 * 60
      : Math.min(
          23 * 60 + 30,
          Math.floor((now.getHours() * 60 + now.getMinutes() + 180) / 30) * 30
        );
  let closeDt = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
    Math.floor(closeMinutes / 60),
    closeMinutes % 60,
    0,
    0
  );
  if (closeDt.getTime() <= openDt.getTime()) {
    closeDt = new Date(openDt.getTime() + 2 * 60 * 60 * 1000);
  }

  return {
    id: `flash_${Date.now().toString(36)}`,
    title_en: "Flash Sale — Today Only!",
    title_es: "¡Venta Relámpago — Solo Hoy!",
    subtitle_en: "Today-only small batch! Limited quantities — grab yours before it sells out.",
    subtitle_es: "¡Lote especial solo por hoy! Cantidades limitadas — aparta el tuyo antes de que se agote.",
    status: "draft",
    theme: "auto",
    opens_at: openDt.toISOString(),
    closes_at: closeDt.toISOString(),
    pickup_date: pickupDate,
    pickup_address_hint: "Holland, MI (exact address emailed upon payment)",
    pickup_address_full: "",
    pickup_slots: [
      { id: "wave_1", label: "3:00 PM – 4:00 PM", max_orders: 10 },
      { id: "wave_2", label: "4:00 PM – 5:00 PM", max_orders: 10 },
      { id: "wave_3", label: "5:00 PM – 6:00 PM", max_orders: 10 },
    ],
    delivery_enabled: false,
    delivery_window: "5:00 PM – 7:00 PM",
    delivery_max_orders: 8,
    delivery_zones: DEFAULT_WEEKLY_ZONES.map((z) => ({ ...z, zips: [...z.zips] })),
    meetup_enabled: false,
    meetup_label: "Grand Rapids Meetup Drop-Spot",
    meetup_location: "Rivertown Crossings (Grandville) — exact spot sent before pickup",
    meetup_window: "5:30 PM – 6:00 PM",
    meetup_fee_cents: 500,
    meetup_min_order_cents: 2000,
    meetup_max_orders: 12,
    items: [],
  };
}

export const WEEKLY_FAMILY_WELCOME_EN = {
  intro: [
    "🤩Hello, our Lil Sweet Treats!!!🤩",
    "👏🏾We are SO excited to begin dropping our weekly menus! This menu will change products weekly, so keep an eye out each Monday morning at 8am. Orders for the week close Thursday evenings at 9pm, unless stated otherwise due to holidays.👏🏾",
  ],
  outro: [
    "🥰As always, thank you for choosing to support our little local family business. We are so thankful, and we understand that you can get everything we offer for cheaper in stores. We value every single order you all have placed, and continue to place, with us. You have given us the chance to continue to grow in our goals and dreams for Muy Rico. So the BIGGEST thank you from our beautifully blended family of 7 to you! Thank you for joining us on this amazing bakery journey! We can't wait to drop our weekly menus to this incredible community.🥰",
    "🇵🇷🇲🇽From our Familia to your familia, thank you for everything! 🇵🇷🇲🇽",
    "🐸As Princess Tiana says “I’m almost there!”🐸",
  ],
} as const;

export const WEEKLY_FAMILY_WELCOME_ES = {
  intro: [
    "🤩¡Hola, nuestros Lil Sweet Treats!🤩",
    "👏🏾¡Estamos MUY emocionados de empezar a lanzar nuestros menús semanales! Este menú cambiará de productos cada semana, así que estén pendientes todos los lunes a las 8:00 AM. Los pedidos de la semana cierran los jueves a las 9:00 PM, a menos que se indique lo contrario por días festivos.👏🏾",
  ],
  outro: [
    "🥰Como siempre, gracias por elegir apoyar nuestro pequeño negocio familiar local. Estamos muy agradecidos y entendemos que todo lo que ofrecemos se puede conseguir más barato en tiendas. Valoramos muchísimo cada pedido que han hecho y siguen haciendo con nosotros. Nos han dado la oportunidad de seguir creciendo en nuestras metas y sueños para Muy Rico. ¡Así que el MÁS GRANDE agradecimiento de nuestra hermosa familia mezclada de 7 para ustedes! ¡Gracias por acompañarnos en este increíble camino de repostería! No podemos esperar a compartir nuestros menús semanales con esta increíble comunidad.🥰",
    "🇵🇷🇲🇽¡De nuestra Familia para su familia, gracias por todo! 🇵🇷🇲🇽",
    "🐸Como dice la Princesa Tiana: “I’m almost there!”🐸",
  ],
} as const;

function formatPickupWeekday(dateStr: string, lang: "en" | "es"): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((dateStr || "").trim());
  if (!m) return lang === "es" ? "Domingo" : "Sunday";
  const dt = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(dt.getTime())) return lang === "es" ? "Domingo" : "Sunday";
  const enDays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const esDays = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];
  return lang === "es" ? esDays[dt.getDay()] : enDays[dt.getDay()];
}

export function buildFacebookPostCopy(
  drop: Pick<
    WeeklyDrop,
    | "title_en"
    | "title_es"
    | "pickup_date"
    | "pickup_slots"
    | "delivery_enabled"
    | "meetup_enabled"
    | "meetup_window"
    | "meetup_fee_cents"
  > & { id?: string; closes_at?: string },
  items: WeeklyDropItem[],
  lang: "en" | "es" = "en",
  perCustomerLimit: number = 3,
  includeFamilyWelcome: boolean = true,
  pinToDropId: boolean = false
): {
  postText: string;
  firstComment: string;
  facebookLink: string;
  marketplaceLink: string;
} {
  const isEs = lang === "es";
  const title = isEs ? (drop.title_es || drop.title_en) : drop.title_en;
  const weekday = formatPickupWeekday(drop.pickup_date, lang);
  const closeSplit = drop.closes_at ? splitLocalDateTime(drop.closes_at) : null;
  const isSameDayFlash = Boolean(closeSplit && closeSplit.date && closeSplit.date === drop.pickup_date);
  const lines = (items || []).map((it) => {
    const name = isEs ? (it.name_es || it.name_en) : it.name_en;
    const price = `$${((Number(it.price_cents) || 0) / 100).toFixed(2)}`;
    const unit = isEs ? (it.unit_label_es || it.unit_label_en) : it.unit_label_en;
    return `• ${name}${unit ? ` (${unit})` : ""} — ${price}`;
  });

  const opts: string[] = [];
  if (drop.pickup_slots?.length) {
    opts.push(isEs ? "Recogida en Holland por horarios (gratis)" : "Holland Pickup Waves (free)");
  }
  if (drop.meetup_enabled) {
    const fee = `$${((Number(drop.meetup_fee_cents) || 0) / 100).toFixed(2)}`;
    opts.push(
      isEs
        ? `Punto de entrega GR (${drop.meetup_window}, ${fee})`
        : `GR Meetup Drop-Spot (${drop.meetup_window}, ${fee})`
    );
  }
  if (drop.delivery_enabled) {
    opts.push(isEs ? "Entrega a domicilio (Holland, Zeeland y GR)" : "Local Delivery (Holland, Zeeland & GR)");
  }

  const limitLine =
    perCustomerLimit > 0
      ? isEs
        ? `✨ Límite de ${perCustomerLimit} por cliente — lotes pequeños, ¡una vez agotado se cierra!`
        : `✨ Limit ${perCustomerLimit} per customer — limited small batches, once sold out it's gone!`
      : null;

  const welcome = isEs ? WEEKLY_FAMILY_WELCOME_ES : WEEKLY_FAMILY_WELCOME_EN;
  const introBlock = includeFamilyWelcome
    ? [welcome.intro[0], "", welcome.intro[1], ""]
    : [];
  const outroBlock = includeFamilyWelcome
    ? ["", welcome.outro[0], "", welcome.outro[1], "", welcome.outro[2]]
    : [];

  const closingLine = isSameDayFlash && closeSplit
    ? isEs
      ? `⏰ Solo hoy — ¡pedidos cierran a las ${formatTimeLabel(closeSplit.time)}!`
      : `⏰ Today only — orders close at ${formatTimeLabel(closeSplit.time)}!`
    : isEs
      ? "⏰ Pedidos cierran el jueves a las 9 PM."
      : "⏰ Pre-orders close Thursday at 9 PM.";

  const postText = isEs
    ? [
        ...introBlock,
        `🥖 ¡${title} ya está abierto!`,
        "",
        ...lines,
        "",
        limitLine,
        `📅 ${weekday} ${drop.pickup_date}`,
        opts.length ? `🚗 Opciones: ${opts.join(" · ")}` : null,
        closingLine,
        "👇 ¡Enlace para ordenar en el primer comentario!",
        ...outroBlock,
      ]
        .filter((l) => l !== null)
        .join("\n")
    : [
        ...introBlock,
        `🥖 ${title} is LIVE!`,
        "",
        ...lines,
        "",
        limitLine,
        `📅 ${weekday} ${drop.pickup_date}`,
        opts.length ? `🚗 Options: ${opts.join(" · ")}` : null,
        closingLine,
        "👇 Order link in the first comment!",
        ...outroBlock,
      ]
        .filter((l) => l !== null)
        .join("\n");

  const baseUrl =
    pinToDropId && drop.id
      ? `https://muy-rico.com/weekly?drop=${encodeURIComponent(drop.id)}`
      : "https://muy-rico.com/weekly";
  const sep = baseUrl.includes("?") ? "&" : "?";

  return {
    postText,
    firstComment: baseUrl,
    facebookLink: `${baseUrl}${sep}utm_source=facebook`,
    marketplaceLink: `${baseUrl}${sep}utm_source=marketplace`,
  };
}

function findProductMatch(products: Product[], needle: string): Product | undefined {
  const q = needle.toLowerCase();
  return products.find((p) => p.name.toLowerCase().includes(q));
}

function findMarketMatch(marketItems: MarketItem[], needle: string): MarketItem | undefined {
  const q = needle.toLowerCase();
  return marketItems.find(
    (m) => m.active && m.department === "bakery" && m.name.toLowerCase().includes(q)
  );
}

/**
 * Dec 14, 2026 Christmas Holiday Bake Drop photos hosted on Cloudflare R2
 * (uploaded verbatim from Muse's Obsidian folder).
 */
export const XMAS_2026_PHOTOS = {
  hero: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-hero-landscape-v5.jpg",
  heroBanner: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-hero-banner-with-title.jpg",
  dippedOreos: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-dipped-oreos.jpg",
  dippedOreoWreath: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-dipped-oreo-wreath.jpg",
  dippedOreoPresent: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-dipped-oreo-present.jpg",
  cakePopsCone: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-cake-pops-cone.jpg",
  cookiePie: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-cookie-pie.jpg",
  coquiCookies: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-coqui-cookies.jpg",
  krispiesChocolate: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-krispies-chocolate.jpg",
  krispiesWhite: "https://pub-71c703c51efd43de8dde4439bd02a8af.r2.dev/products/xmas-2026-studio-krispies-white.jpg",
} as const;

export interface WeeklyPostPhoto {
  label: string;
  filename: string;
  url: string;
}

function slugifyPhotoName(value: string): string {
  return (value || "bake")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "bake";
}

export function collectWeeklyDropPostPhotos(
  drop: Pick<WeeklyDrop, "title_en" | "title_es">,
  items: WeeklyDropItem[]
): WeeklyPostPhoto[] {
  const out: WeeklyPostPhoto[] = [];
  const seen = new Set<string>();

  const isChristmas = /christmas|holiday|navideñ/i.test(
    `${drop.title_en || ""} ${drop.title_es || ""}`
  );
  if (isChristmas) {
    out.push({
      label: "Hero Banner (With Title)",
      filename: "01-muy-rico-weekly-banner.jpg",
      url: XMAS_2026_PHOTOS.heroBanner,
    });
    seen.add(XMAS_2026_PHOTOS.heroBanner);

    out.push({
      label: "Full-Bleed Spread",
      filename: "02-muy-rico-weekly-spread.jpg",
      url: XMAS_2026_PHOTOS.hero,
    });
    seen.add(XMAS_2026_PHOTOS.hero);
  }

  for (const item of items || []) {
    const url = (item.image_url || "").trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const idx = pad2(out.length + 1);
    const price = `$${((Number(item.price_cents) || 0) / 100).toFixed(2)}`;
    out.push({
      label: `${item.name_en} (${price})`,
      filename: `${idx}-${slugifyPhotoName(item.name_en)}.jpg`,
      url,
    });
  }

  return out;
}

/**
 * Builds the Dec 14–20 Christmas Holiday Bake Drop draft pre-filled with
 * Jeff's Dec 11 approved pricing and Dec 14 Christmas photography.
 */
export function createChristmasDec20Preset(
  products: Product[] = [],
  marketItems: MarketItem[] = []
): WeeklyDrop {
  const dropId = `drop_xmas_${Date.now().toString(36)}`;
  const opensAt = new Date(2026, 11, 14, 8, 0, 0, 0).toISOString();
  const closesAt = new Date(2026, 11, 17, 21, 0, 0, 0).toISOString();

  const pCinnamon = findProductMatch(products, "cinnamon");
  const pCupcakes = findProductMatch(products, "cupcake");
  const pCakepop = findProductMatch(products, "cakepop");
  const pCookie = products.find(
    (p) =>
      p.name.toLowerCase().includes("chocolate chip coqui") &&
      !p.name.toLowerCase().includes("pie")
  );
  const pCookiePie = findProductMatch(products, "pie");
  const mCupcakes = findMarketMatch(marketItems, "cupcake");
  const mKrispies = findMarketMatch(marketItems, "rice crisp");
  const mOreos = findMarketMatch(marketItems, "oreo");

  const items: WeeklyDropItem[] = [
    {
      id: `${dropId}_cinnamon_4`,
      product_id: pCinnamon?.id || null,
      name_en: "Cinnamon Rolls — 4-Pack",
      name_es: "Rollos de Canela — Paquete de 4",
      description_en: pCinnamon?.description || "Soft, fluffy cinnamon rolls swirled with brown sugar and cinnamon.",
      description_es: pCinnamon?.description_es || "Rollos suaves de canela con azúcar morena.",
      price_cents: 1200,
      unit_label_en: "4-pack",
      unit_label_es: "Paquete de 4",
      image_url: pCinnamon?.image_url || null,
      max_qty: 12,
      max_per_order: 3,
      sort_order: 0,
      material_cost_cents: 226,
      packaging_cost_cents: 50,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 10,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cinnamon_6`,
      product_id: pCinnamon?.id || null,
      name_en: "Cinnamon Rolls — 6-Pack",
      name_es: "Rollos de Canela — Media Docena (6)",
      description_en: pCinnamon?.description || "Soft, fluffy cinnamon rolls swirled with brown sugar and cinnamon.",
      description_es: pCinnamon?.description_es || "Rollos suaves de canela con azúcar morena.",
      price_cents: 1800,
      unit_label_en: "6-pack",
      unit_label_es: "Paquete de 6",
      image_url: pCinnamon?.image_url || null,
      max_qty: 8,
      max_per_order: 2,
      sort_order: 1,
      material_cost_cents: 340,
      packaging_cost_cents: 65,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 14,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cupcakes_6`,
      product_id: pCupcakes?.id || null,
      name_en: "Holiday Cupcakes — Box of 6",
      name_es: "Cupcakes Navideños — Caja de 6",
      description_en: pCupcakes?.description || "Vanilla & chocolate holiday cupcakes with rich buttercream.",
      description_es: pCupcakes?.description_es || "Cupcakes navideños de vainilla y chocolate.",
      price_cents: 1500,
      unit_label_en: "Box of 6",
      unit_label_es: "Caja de 6",
      image_url: mCupcakes?.image_url || pCupcakes?.image_url || null,
      max_qty: 10,
      max_per_order: 3,
      sort_order: 2,
      material_cost_cents: 175,
      packaging_cost_cents: 65,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 12,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cupcakes_12`,
      product_id: pCupcakes?.id || null,
      name_en: "Holiday Cupcakes — Dozen (12)",
      name_es: "Cupcakes Navideños — Docena (12)",
      description_en: pCupcakes?.description || "Full dozen vanilla & chocolate holiday cupcakes.",
      description_es: pCupcakes?.description_es || "Docena completa de cupcakes navideños.",
      price_cents: 2800,
      unit_label_en: "12-pack",
      unit_label_es: "Docena (12)",
      image_url: mCupcakes?.image_url || pCupcakes?.image_url || null,
      max_qty: 6,
      max_per_order: 2,
      sort_order: 3,
      material_cost_cents: 350,
      packaging_cost_cents: 95,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 20,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cakepops_6`,
      product_id: pCakepop?.id || null,
      name_en: "Cake Pops — Pack of 6",
      name_es: "Cake Pops — Paquete de 6",
      description_en: pCakepop?.description || "Hand-rolled cake pops dipped in chocolate & vanilla coating.",
      description_es: pCakepop?.description_es || "Cake pops cubiertos de chocolate y vainilla.",
      price_cents: 1800,
      unit_label_en: "6-pack",
      unit_label_es: "Paquete de 6",
      image_url: XMAS_2026_PHOTOS.cakePopsCone,
      max_qty: 10,
      max_per_order: 3,
      sort_order: 4,
      material_cost_cents: 260,
      packaging_cost_cents: 60,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 30,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cakepops_12`,
      product_id: pCakepop?.id || null,
      name_en: "Cake Pops — Dozen (12)",
      name_es: "Cake Pops — Docena (12)",
      description_en: pCakepop?.description || "One dozen festive dipped cake pops.",
      description_es: pCakepop?.description_es || "Docena de cake pops festivos.",
      price_cents: 3600,
      unit_label_en: "12-pack",
      unit_label_es: "Docena (12)",
      image_url: XMAS_2026_PHOTOS.cakePopsCone,
      max_qty: 6,
      max_per_order: 2,
      sort_order: 5,
      material_cost_cents: 520,
      packaging_cost_cents: 90,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 60,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cookies_6`,
      product_id: pCookie?.id || null,
      name_en: "Chocolate Chip Coquis — Pack of 6",
      name_es: "Galletas Chispas de Chocolate — Paquete de 6",
      description_en: pCookie?.description || "Our thick, bakery-style 4oz chocolate chip cookies.",
      description_es: pCookie?.description_es || "Nuestras galletas gruesas de chispas de chocolate.",
      price_cents: 1800,
      unit_label_en: "6-pack",
      unit_label_es: "Paquete de 6",
      image_url: XMAS_2026_PHOTOS.coquiCookies,
      max_qty: 10,
      max_per_order: 3,
      sort_order: 6,
      material_cost_cents: 375,
      packaging_cost_cents: 70,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 12,
      batch_yield: 1,
    },
    {
      id: `${dropId}_cookie_pie`,
      product_id: pCookiePie?.id || null,
      name_en: "Chocolate Chip Cookie Pie",
      name_es: "Pay de Galleta con Chispas de Chocolate",
      description_en: pCookiePie?.description || "9-inch chocolate chip cookie pie in a graham cracker crust.",
      description_es: pCookiePie?.description_es || "Pay de galleta de 9 pulgadas con costra graham.",
      price_cents: 2000,
      unit_label_en: '9" Pie',
      unit_label_es: "Pay 9 pulgadas",
      image_url: XMAS_2026_PHOTOS.cookiePie,
      max_qty: 6,
      max_per_order: 2,
      sort_order: 7,
      material_cost_cents: 640,
      packaging_cost_cents: 65,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 15,
      batch_yield: 1,
    },
    {
      id: `${dropId}_krispies_3`,
      product_id: mKrispies?.source_product_id || null,
      name_en: "Dipped Rice Krispies (Chocolate) — Bag of 3",
      name_es: "Rice Krispies de Chocolate — Bolsa de 3",
      description_en: "Holiday Rice Krispies dipped in dark chocolate with festive red & green drizzle and sprinkles.",
      description_es: "Rice Krispies cubiertos de chocolate oscuro con decoración navideña.",
      price_cents: 900,
      unit_label_en: "Bag of 3",
      unit_label_es: "Bolsa de 3",
      image_url: XMAS_2026_PHOTOS.krispiesChocolate,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 8,
      material_cost_cents: 235,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 10,
      batch_yield: 1,
    },
    {
      id: `${dropId}_krispies_white_3`,
      product_id: mKrispies?.source_product_id || null,
      name_en: "Dipped Rice Krispies (White Chocolate) — Bag of 3",
      name_es: "Rice Krispies de Chocolate Blanco — Bolsa de 3",
      description_en: "Holiday Rice Krispies dipped in creamy white chocolate with festive red & green drizzle and sprinkles.",
      description_es: "Rice Krispies cubiertos de chocolate blanco con decoración navideña.",
      price_cents: 900,
      unit_label_en: "Bag of 3",
      unit_label_es: "Bolsa de 3",
      image_url: XMAS_2026_PHOTOS.krispiesWhite,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 9,
      material_cost_cents: 235,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 10,
      batch_yield: 1,
    },
    {
      id: `${dropId}_oreos_3`,
      product_id: mOreos?.source_product_id || null,
      name_en: "Dipped Oreos — Chocolate (Regular Oreo)",
      name_es: "Oreos Cubiertas — Chocolate (Oreo Regular)",
      description_en:
        "Classic dark chocolate Oreo cookie inside, dipped in rich chocolate with holiday wreath sprinkles.",
      description_es:
        "Galleta Oreo clásica de chocolate por dentro, cubierta de chocolate con decoración navideña.",
      price_cents: 800,
      unit_label_en: "Bag of 3 · Regular Chocolate Oreo",
      unit_label_es: "Bolsa de 3 · Galleta Oreo Regular",
      image_url: XMAS_2026_PHOTOS.dippedOreoWreath,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 10,
      material_cost_cents: 125,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 7,
      batch_yield: 1,
    },
    {
      id: `${dropId}_oreos_choc_golden`,
      product_id: mOreos?.source_product_id || null,
      name_en: "Dipped Oreos — Chocolate (Golden Oreo)",
      name_es: "Oreos Cubiertas — Chocolate (Oreo Golden)",
      description_en:
        "Vanilla Golden Oreo cookie inside, dipped in rich chocolate with holiday wreath sprinkles.",
      description_es:
        "Galleta Oreo Golden de vainilla por dentro, cubierta de chocolate con decoración navideña.",
      price_cents: 800,
      unit_label_en: "Bag of 3 · Vanilla Golden Oreo",
      unit_label_es: "Bolsa de 3 · Galleta Oreo Golden de Vainilla",
      image_url: XMAS_2026_PHOTOS.dippedOreoWreath,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 11,
      material_cost_cents: 125,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 7,
      batch_yield: 1,
    },
    {
      id: `${dropId}_oreos_white_reg`,
      product_id: mOreos?.source_product_id || null,
      name_en: "Dipped Oreos — White Chocolate (Regular Oreo)",
      name_es: "Oreos Cubiertas — Chocolate Blanco (Oreo Regular)",
      description_en:
        "Classic dark chocolate Oreo cookie inside, dipped in creamy white chocolate with a festive holiday bow.",
      description_es:
        "Galleta Oreo clásica de chocolate por dentro, cubierta de chocolate blanco con moño navideño.",
      price_cents: 800,
      unit_label_en: "Bag of 3 · Regular Chocolate Oreo",
      unit_label_es: "Bolsa de 3 · Galleta Oreo Regular",
      image_url: XMAS_2026_PHOTOS.dippedOreoPresent,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 12,
      material_cost_cents: 125,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 7,
      batch_yield: 1,
    },
    {
      id: `${dropId}_oreos_white_golden`,
      product_id: mOreos?.source_product_id || null,
      name_en: "Dipped Oreos — White Chocolate (Golden Oreo)",
      name_es: "Oreos Cubiertas — Chocolate Blanco (Oreo Golden)",
      description_en:
        "Vanilla Golden Oreo cookie inside, dipped in creamy white chocolate with a festive holiday bow.",
      description_es:
        "Galleta Oreo Golden de vainilla por dentro, cubierta de chocolate blanco con moño navideño.",
      price_cents: 800,
      unit_label_en: "Bag of 3 · Vanilla Golden Oreo",
      unit_label_es: "Bolsa de 3 · Galleta Oreo Golden de Vainilla",
      image_url: XMAS_2026_PHOTOS.dippedOreoPresent,
      max_qty: 12,
      max_per_order: 4,
      sort_order: 13,
      material_cost_cents: 125,
      packaging_cost_cents: 25,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 7,
      batch_yield: 1,
    },
    {
      id: `${dropId}_addon_single`,
      product_id: null,
      name_en: "Add-On Single Treat (Specify in Notes)",
      name_es: "Pieza Individual Extra (Especificar en Notas)",
      description_en:
        "Add 1 extra treat — specify in notes: Chocolate Chip Cookie, Cake Pop, Rice Krispie (Chocolate or White), or Dipped Oreo (Chocolate or White · Regular or Golden Oreo).",
      description_es:
        "Agrega 1 pieza extra — especifica en notas: Galleta, Cake Pop, Rice Krispie (Chocolate o Blanco), u Oreo Cubierta (Chocolate o Blanco · Regular o Golden).",
      price_cents: 300,
      unit_label_en: "Single pc",
      unit_label_es: "1 pieza",
      image_url: XMAS_2026_PHOTOS.dippedOreos,
      max_qty: 20,
      max_per_order: 6,
      sort_order: 14,
      material_cost_cents: 55,
      packaging_cost_cents: 15,
      label_cost_cents: 10,
      overhead_cost_cents: 0,
      labor_minutes: 3,
      batch_yield: 1,
    },
  ];

  return {
    id: dropId,
    title_en: "Christmas Holiday Bake Drop",
    title_es: "Menú Navideño Semanal",
    subtitle_en: "Made fresh for Sunday, December 20! Pre-orders close Thursday Dec 17 at 9 PM — limited small batches.",
    subtitle_es: "¡Recién horneado para el domingo 20 de diciembre! Pedidos cierran el jueves 17 a las 9 PM.",
    status: "draft",
    theme: "christmas",
    opens_at: opensAt,
    closes_at: closesAt,
    pickup_date: "2026-12-20",
    pickup_address_hint: "Holland, MI (exact address emailed upon payment)",
    pickup_address_full: "",
    pickup_slots: [
      { id: "wave_1", label: "2:00 PM – 3:00 PM", max_orders: 8 },
      { id: "wave_2", label: "3:00 PM – 4:00 PM", max_orders: 8 },
    ],
    delivery_enabled: true,
    delivery_window: "4:00 PM – 6:00 PM",
    delivery_max_orders: 8,
    delivery_zones: DEFAULT_WEEKLY_ZONES.map((z) => ({ ...z, zips: [...z.zips] })),
    meetup_enabled: true,
    meetup_label: "Grand Rapids Meetup Drop-Spot",
    meetup_location: "Rivertown Crossings (Grandville) — exact spot sent Sunday morning",
    meetup_window: "4:30 PM – 5:00 PM",
    meetup_fee_cents: 500,
    meetup_min_order_cents: 2000,
    meetup_max_orders: 12,
    items,
  };
}

export const DEFAULT_COOKIE_BOX_FLAVORS: WeeklyDropFlavor[] = [
  { id: "s_mores", name_en: "S'mores", name_es: "S'mores", color: "#C98F5E", monogram: "SM", cost_cents: 0 },
  { id: "chocolate_chip", name_en: "Chocolate Chip", name_es: "Galleta de Chispas", color: "#B5793B", monogram: "CC", cost_cents: 0 },
  { id: "oreo_style", name_en: "Oreo-style", name_es: "Estilo Oreo", color: "#2B2B35", monogram: "OR", cost_cents: 0 },
  { id: "cookies_and_cream", name_en: "Cookies and Cream", name_es: "Galletas y Crema", color: "#D9CDB8", monogram: "C&C", cost_cents: 0 },
  { id: "death_by_chocolate", name_en: "Death by Chocolate", name_es: "Muerte de Chocolate", color: "#4A2C1A", monogram: "DBC", cost_cents: 0 },
  { id: "peanut_butter_cup", name_en: "Peanut Butter Cup", name_es: "Taza de Mantequilla de Maní", color: "#C88A2E", monogram: "PBC", cost_cents: 0 },
];

export function createCookieBoxItem(opts?: {
  sortOrder?: number;
  boxSize?: number;
  priceCents?: number;
  maxQty?: number;
  maxPerOrder?: number;
  nameEn?: string;
  nameEs?: string;
}): WeeklyDropItem {
  const boxSize = opts?.boxSize ?? 4;
  const priceCents = opts?.priceCents ?? (boxSize === 6 ? 2400 : 1600);
  const nameEn = opts?.nameEn ?? `Cookie Set of ${boxSize}`;
  const nameEs = opts?.nameEs ?? `Set de ${boxSize} Galletas`;
  return {
    id: `drop_box_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    product_id: null,
    name_en: nameEn,
    name_es: nameEs,
    description_en: "",
    description_es: "",
    price_cents: priceCents,
    unit_label_en: `Pick any ${boxSize} — mix, match & repeat`,
    unit_label_es: `Elige ${boxSize} — mezcla, combina y repite`,
    image_url: null,
    max_qty: opts?.maxQty ?? 24,
    max_per_order: opts?.maxPerOrder ?? 3,
    sort_order: opts?.sortOrder ?? 0,
    material_cost_cents: 0,
    packaging_cost_cents: 0,
    label_cost_cents: 0,
    overhead_cost_cents: 0,
    labor_minutes: 0,
    batch_yield: 1,
    item_type: "cookie_box",
    box_size: boxSize,
    flavors_json: JSON.stringify(DEFAULT_COOKIE_BOX_FLAVORS.map((f) => ({ ...f }))),
    packs_json: null,
  };
}

export function formatFlavorSelections(
  flavors: { name_en?: string; name_es?: string; qty: number }[] | undefined | null,
  lang: "en" | "es"
): string {
  if (!Array.isArray(flavors) || flavors.length === 0) return "";
  return flavors
    .map((f) => {
      const label = lang === "es" ? (f.name_es || f.name_en || "") : (f.name_en || f.name_es || "");
      return `${label} ×${f.qty}`;
    })
    .join(", ");
}

export function sumFlavorTotals(
  lines: { flavors?: { name_en?: string; name_es?: string; qty: number }[] }[],
  lang: "en" | "es"
): { name: string; qty: number }[] {
  const counts = new Map<string, number>();
  for (const line of lines || []) {
    if (!Array.isArray(line?.flavors)) continue;
    for (const f of line.flavors) {
      const name = (lang === "es" ? (f.name_es || f.name_en) : (f.name_en || f.name_es)) || "";
      if (!name) continue;
      const qty = Number(f.qty) || 0;
      if (qty <= 0) continue;
      counts.set(name, (counts.get(name) || 0) + qty);
    }
  }
  return Array.from(counts.entries())
    .map(([name, qty]) => ({ name, qty }))
    .sort((a, b) => (b.qty !== a.qty ? b.qty - a.qty : a.name.localeCompare(b.name)));
}

export function buildMapsUrl(address: string | null | undefined, zip?: string | null): string {
  const full = [address, zip].filter(Boolean).join(" ").trim();
  if (!full) return "";
  return `https://maps.google.com/?q=${encodeURIComponent(full)}`;
}
