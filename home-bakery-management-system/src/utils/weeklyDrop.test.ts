import { describe, it, expect } from "vitest";
import {
  buildFacebookPostCopy,
  buildMapsUrl,
  collectWeeklyDropPostPhotos,
  combineLocalDateTime,
  createBlankWeeklyDrop,
  createChristmasDec20Preset,
  createCookieBoxItem,
  createFlashSaleDrop,
  DEFAULT_COOKIE_BOX_FLAVORS,
  formatFlavorSelections,
  formatTimeLabel,
  getNextWeeklySchedule,
  SCHEDULE_TIME_OPTIONS,
  splitLocalDateTime,
  sumFlavorTotals,
  XMAS_2026_PHOTOS,
} from "./weeklyDrop";

describe("weeklyDrop utils", () => {
  it("computes Mon 8 AM -> Thu 9 PM -> Sun schedule", () => {
    const sat = new Date(2026, 11, 12, 21, 0, 0); // Sat Dec 12, 2026
    const sched = getNextWeeklySchedule(sat);
    const opens = new Date(sched.opensAtIso);
    const closes = new Date(sched.closesAtIso);
    expect(opens.getDay()).toBe(1); // Monday
    expect(opens.getHours()).toBe(8);
    expect(closes.getDay()).toBe(4); // Thursday
    expect(closes.getHours()).toBe(21);
    expect(sched.pickupDate).toBe("2026-12-20"); // Sunday
  });

  it("creates blank weekly drop with both GR delivery and GR meetup enabled for Week 1", () => {
    const drop = createBlankWeeklyDrop(new Date(2026, 11, 12, 12, 0, 0));
    expect(drop.pickup_slots).toHaveLength(3);
    expect(drop.delivery_enabled).toBe(true);
    expect(drop.delivery_zones).toHaveLength(3);
    expect(drop.meetup_enabled).toBe(true);
    expect(drop.meetup_fee_cents).toBe(500);
  });

  it("generates EN and ES Business Suite copy with blank lines preserved and permanent link", () => {
    const drop = createBlankWeeklyDrop(new Date(2026, 11, 12, 12, 0, 0));
    const items = [
      {
        id: "it1",
        name_en: "Conchas",
        name_es: "Conchas",
        price_cents: 1600,
        unit_label_en: "4-pack",
        unit_label_es: "Paquete de 4",
        max_qty: 24,
        max_per_order: 4,
      },
    ];
    const en = buildFacebookPostCopy(drop, items, "en");
    expect(en.firstComment).toBe("https://muy-rico.com/weekly");
    expect(en.facebookLink).toBe("https://muy-rico.com/weekly?utm_source=facebook");
    expect(en.marketplaceLink).toBe("https://muy-rico.com/weekly?utm_source=marketplace");
    expect(en.postText).toContain("🤩Hello, our Lil Sweet Treats!!!🤩");
    expect(en.postText).toContain("blended family of 7");
    expect(en.postText).toContain("🐸As Princess Tiana says “I’m almost there!”🐸");
    expect(en.postText).toContain("\n\n• Conchas (4-pack) — $16.00");
    expect(en.postText).toContain("Limit 3 per customer");
    expect(en.postText).not.toContain("24 available");

    const enNoWelcome = buildFacebookPostCopy(drop, items, "en", 3, false);
    expect(enNoWelcome.postText).not.toContain("Hello, our Lil Sweet Treats");
    expect(enNoWelcome.postText).toContain("• Conchas (4-pack) — $16.00");

    const es = buildFacebookPostCopy(drop, items, "es");
    expect(es.postText).toContain("🤩¡Hola, nuestros Lil Sweet Treats!🤩");
    expect(es.postText).toContain("Princesa Tiana");
    expect(es.postText).toContain("\n\n• Conchas (Paquete de 4) — $16.00");
    expect(es.postText).toContain("Límite de 3 por cliente");
    expect(es.postText).not.toContain("24 disponibles");
  });

  it("creates Dec 14-20 Christmas preset with Jeff-approved prices and Dec 14 Christmas photos", () => {
    const preset = createChristmasDec20Preset(
      [
        {
          id: "prod_cinn",
          name: "Cinnamon Rolls",
          category: "Cinnamon Rolls",
          price: 4,
          cost: 0,
          sku: "",
          emoji: "🥐",
          active: true,
          description: "Fresh rolls",
          ingredients: "",
          allergens: "",
          recipe: [],
          image_url: "https://cdn.example/cinn.jpg",
        },
      ],
      []
    );

    expect(preset.pickup_date).toBe("2026-12-20");
    expect(preset.items).toHaveLength(15);
    const oreoChocReg = preset.items.find((i) => i.name_en === "Dipped Oreos — Chocolate (Regular Oreo)");
    const oreoChocGolden = preset.items.find((i) => i.name_en === "Dipped Oreos — Chocolate (Golden Oreo)");
    const oreoWhiteReg = preset.items.find((i) => i.name_en === "Dipped Oreos — White Chocolate (Regular Oreo)");
    const oreoWhiteGolden = preset.items.find((i) => i.name_en === "Dipped Oreos — White Chocolate (Golden Oreo)");
    const krispies = preset.items.find((i) => i.name_en.includes("Rice Krispies (Chocolate)"));
    const krispiesWhite = preset.items.find((i) => i.name_en.includes("Rice Krispies (White Chocolate)"));
    const cakepops = preset.items.find((i) => i.name_en.includes("Cake Pops — Pack of 6"));
    const coquis = preset.items.find((i) => i.name_en.includes("Chocolate Chip Coquis"));
    const pie = preset.items.find((i) => i.name_en.includes("Cookie Pie"));
    const addon = preset.items.find((i) => i.name_en.includes("Add-On Single"));
    const cinn4 = preset.items.find((i) => i.name_en.includes("Cinnamon Rolls — 4-Pack"));
    expect(oreoChocReg?.price_cents).toBe(800);
    expect(oreoChocReg?.unit_label_en).toBe("Bag of 3 · Regular Chocolate Oreo");
    expect(oreoChocReg?.image_url).toBe(XMAS_2026_PHOTOS.dippedOreoWreath);
    expect(oreoChocGolden?.price_cents).toBe(800);
    expect(oreoChocGolden?.unit_label_en).toBe("Bag of 3 · Vanilla Golden Oreo");
    expect(oreoChocGolden?.image_url).toBe(XMAS_2026_PHOTOS.dippedOreoWreath);
    expect(oreoWhiteReg?.price_cents).toBe(800);
    expect(oreoWhiteReg?.unit_label_en).toBe("Bag of 3 · Regular Chocolate Oreo");
    expect(oreoWhiteReg?.image_url).toBe(XMAS_2026_PHOTOS.dippedOreoPresent);
    expect(oreoWhiteGolden?.price_cents).toBe(800);
    expect(oreoWhiteGolden?.unit_label_en).toBe("Bag of 3 · Vanilla Golden Oreo");
    expect(oreoWhiteGolden?.image_url).toBe(XMAS_2026_PHOTOS.dippedOreoPresent);
    expect(krispies?.price_cents).toBe(900);
    expect(krispies?.image_url).toBe(XMAS_2026_PHOTOS.krispiesChocolate);
    expect(krispiesWhite?.price_cents).toBe(900);
    expect(krispiesWhite?.image_url).toBe(XMAS_2026_PHOTOS.krispiesWhite);
    expect(cakepops?.image_url).toBe(XMAS_2026_PHOTOS.cakePopsCone);
    expect(coquis?.image_url).toBe(XMAS_2026_PHOTOS.coquiCookies);
    expect(pie?.image_url).toBe(XMAS_2026_PHOTOS.cookiePie);
    expect(addon?.image_url).toBe(XMAS_2026_PHOTOS.dippedOreos);
    expect(cinn4?.price_cents).toBe(1200);
    expect(cinn4?.image_url).toBe("https://cdn.example/cinn.jpg");
  });

  it("builds Google Maps query URL for delivery stops", () => {
    expect(buildMapsUrl("100 Monroe Center St NW", "49503")).toBe(
      "https://maps.google.com/?q=100%20Monroe%20Center%20St%20NW%2049503"
    );
    expect(buildMapsUrl("")).toBe("");
  });

  it("splits and recombines local date & time cleanly and formats 12h labels", () => {
    expect(SCHEDULE_TIME_OPTIONS[0]).toEqual({ value: "06:00", label: "6:00 AM" });
    expect(SCHEDULE_TIME_OPTIONS[SCHEDULE_TIME_OPTIONS.length - 1]).toEqual({
      value: "23:30",
      label: "11:30 PM",
    });
    expect(formatTimeLabel("08:00")).toBe("8:00 AM");
    expect(formatTimeLabel("12:30")).toBe("12:30 PM");
    expect(formatTimeLabel("21:00")).toBe("9:00 PM");
    expect(formatTimeLabel("00:15")).toBe("12:15 AM");

    const iso = combineLocalDateTime("2026-12-14", "08:00");
    expect(iso).not.toBeNull();
    expect(splitLocalDateTime(iso!)).toEqual({ date: "2026-12-14", time: "08:00" });

    const roundTrip = combineLocalDateTime("2026-12-17", "21:30");
    expect(roundTrip).not.toBeNull();
    expect(splitLocalDateTime(roundTrip!)).toEqual({ date: "2026-12-17", time: "21:30" });

    expect(splitLocalDateTime("not-a-date")).toEqual({ date: "", time: "08:00" });
    expect(combineLocalDateTime("", "08:00")).toBeNull();
  });

  it("collects deduplicated weekly drop post photos with Christmas hero banner and spread first", () => {
    const preset = createChristmasDec20Preset([], []);
    const photos = collectWeeklyDropPostPhotos(preset, preset.items);

    expect(photos[0]).toEqual({
      label: "Hero Banner (With Title)",
      filename: "01-muy-rico-weekly-banner.jpg",
      url: XMAS_2026_PHOTOS.heroBanner,
    });
    expect(photos[1]).toEqual({
      label: "Full-Bleed Spread",
      filename: "02-muy-rico-weekly-spread.jpg",
      url: XMAS_2026_PHOTOS.hero,
    });
    const urls = photos.map((p) => p.url);
    expect(new Set(urls).size).toBe(urls.length);
    expect(photos.some((p) => p.label.includes("Cookie Pie ($20.00)"))).toBe(true);

    const regularDrop = createBlankWeeklyDrop(new Date(2026, 11, 14, 10, 0, 0));
    const regularPhotos = collectWeeklyDropPostPhotos(regularDrop, [
      {
        id: "a",
        name_en: "Conchas",
        name_es: "Conchas",
        price_cents: 1600,
        image_url: "https://cdn.example/conchas.jpg",
        max_qty: 12,
        max_per_order: 3,
      },
      {
        id: "b",
        name_en: "Conchas Box",
        name_es: "Conchas",
        price_cents: 1600,
        image_url: "https://cdn.example/conchas.jpg",
        max_qty: 12,
        max_per_order: 3,
      },
    ]);
    expect(regularPhotos).toHaveLength(1);
    expect(regularPhotos[0].label).toBe("Conchas ($16.00)");
  });

  it("creates a same-day Flash Sale draft and generates direct ?drop= links + dynamic weekday copy", () => {
    const tuesdayMorning = new Date(2026, 11, 15, 10, 15, 0); // Tue Dec 15, 2026 10:15 AM
    const flash = createFlashSaleDrop(tuesdayMorning);

    expect(flash.id.startsWith("flash_")).toBe(true);
    expect(flash.pickup_date).toBe("2026-12-15");
    expect(flash.delivery_enabled).toBe(false);
    expect(flash.meetup_enabled).toBe(false);
    expect(flash.pickup_slots).toHaveLength(3);
    expect(new Date(flash.closes_at) > new Date(flash.opens_at)).toBe(true);
    expect(splitLocalDateTime(flash.closes_at)).toEqual({ date: "2026-12-15", time: "18:00" });

    const cupcakesItem = {
      id: "it_cup",
      name_en: "National Cupcake Day 6-Pack",
      name_es: "Caja de 6 Cupcakes",
      price_cents: 1200,
      unit_label_en: "Box of 6",
      unit_label_es: "Caja de 6",
      max_qty: 12,
      max_per_order: 3,
    };

    const en = buildFacebookPostCopy(flash, [cupcakesItem], "en", 3, false, true);
    expect(en.firstComment).toBe(`https://muy-rico.com/weekly?drop=${flash.id}`);
    expect(en.facebookLink).toBe(`https://muy-rico.com/weekly?drop=${flash.id}&utm_source=facebook`);
    expect(en.marketplaceLink).toBe(`https://muy-rico.com/weekly?drop=${flash.id}&utm_source=marketplace`);
    expect(en.postText).toContain("📅 Tuesday 2026-12-15");
    expect(en.postText).toContain("⏰ Today only — orders close at 6:00 PM!");

    const es = buildFacebookPostCopy(flash, [cupcakesItem], "es", 3, false, true);
    expect(es.postText).toContain("📅 Martes 2026-12-15");
    expect(es.postText).toContain("⏰ Solo hoy — ¡pedidos cierran a las 6:00 PM!");
  });

  it("DEFAULT_COOKIE_BOX_FLAVORS has the 6 spec flavors with ids, monograms, colors, ES names", () => {
    expect(DEFAULT_COOKIE_BOX_FLAVORS).toHaveLength(6);
    expect(DEFAULT_COOKIE_BOX_FLAVORS.map((f) => [f.id, f.monogram, f.color])).toEqual([
      ["s_mores", "SM", "#C98F5E"],
      ["chocolate_chip", "CC", "#B5793B"],
      ["oreo_style", "OR", "#2B2B35"],
      ["cookies_and_cream", "C&C", "#D9CDB8"],
      ["death_by_chocolate", "DBC", "#4A2C1A"],
      ["peanut_butter_cup", "PBC", "#C88A2E"],
    ]);
    expect(DEFAULT_COOKIE_BOX_FLAVORS.map((f) => f.name_es)).toEqual([
      "S'mores",
      "Galleta de Chispas",
      "Estilo Oreo",
      "Galletas y Crema",
      "Muerte de Chocolate",
      "Taza de Mantequilla de Maní",
    ]);
  });

  it("createCookieBoxItem builds a standard-shape box item", () => {
    const item = createCookieBoxItem({ sortOrder: 2 });
    expect(item.item_type).toBe("cookie_box");
    expect(item.box_size).toBe(4);
    expect(item.price_cents).toBe(1600);
    expect(item.max_qty).toBe(24);
    expect(item.max_per_order).toBe(3);
    expect(item.name_en).toBe("Cookie Set of 4");
    expect(item.name_es).toBe("Set de 4 Galletas");
    expect(item.unit_label_en).toContain("Pick any 4");
    expect(item.sort_order).toBe(2);
    expect(JSON.parse(item.flavors_json!)).toEqual(DEFAULT_COOKIE_BOX_FLAVORS);
    expect(item.packs_json).toBeNull();
  });

  it("formatFlavorSelections joins name ×qty, EN/ES, empty string for none", () => {
    const flavors = [
      { name_en: "S'mores", name_es: "S'mores", qty: 2 },
      { name_en: "Chocolate Chip", name_es: "Galleta de Chispas", qty: 1 },
    ];
    expect(formatFlavorSelections(flavors, "en")).toBe("S'mores ×2, Chocolate Chip ×1");
    expect(formatFlavorSelections(flavors, "es")).toBe("S'mores ×2, Galleta de Chispas ×1");
    expect(formatFlavorSelections([], "en")).toBe("");
    expect(formatFlavorSelections(undefined, "es")).toBe("");
  });

  it("sumFlavorTotals aggregates across lines and sorts desc", () => {
    const totals = sumFlavorTotals(
      [
        {
          flavors: [
            { name_en: "S'mores", name_es: "S'mores", qty: 2 },
            { name_en: "Chocolate Chip", name_es: "Galleta de Chispas", qty: 1 },
          ],
        },
        {
          flavors: [
            { name_en: "Chocolate Chip", name_es: "Galleta de Chispas", qty: 4 },
            { name_en: "Oreo-style", name_es: "Estilo Oreo", qty: 1 },
          ],
        },
      ],
      "en"
    );
    expect(totals).toEqual([
      { name: "Chocolate Chip", qty: 5 },
      { name: "S'mores", qty: 2 },
      { name: "Oreo-style", qty: 1 },
    ]);
  });
});
