import { describe, it, expect } from "vitest";
import { computeBakeDemand, scaleRecipeForDemand, unitMultiplierForOrderItem } from "./bakePrep";
import type { InventoryItem, Order, Product } from "../types";

const products: Product[] = [
  {
    id: "prod_cookie",
    name: "Chocolate Chip Coqui",
    category: "Cookies",
    price: 3,
    cost: 1,
    sku: "CK",
    emoji: "🍪",
    active: true,
    description: "",
    ingredients: "",
    allergens: "",
    batch_yield: 18,
    recipe: [
      { inventoryItemId: "inv_flour", qtyPerUnit: 0.05 },
      { inventoryItemId: "inv_butter", qtyPerUnit: 0.025 },
    ],
  },
  {
    id: "prod_mrwvp8n0",
    name: "Cinnamon Rolls",
    category: "Cinnamon Rolls",
    price: 4,
    cost: 1,
    sku: "CR",
    emoji: "🥐",
    active: true,
    description: "",
    ingredients: "",
    allergens: "",
    batch_yield: 12,
    recipe: [{ inventoryItemId: "inv_flour", qtyPerUnit: 0.1 }],
  },
];

const inventory: InventoryItem[] = [
  { id: "inv_flour", name: "All-Purpose Flour", category: "Dry", quantity: 5, unit: "lb", reorderLevel: 2, costPerUnit: 1, supplier: "" },
  { id: "inv_butter", name: "Butter", category: "Dairy", quantity: 0.2, unit: "lb", reorderLevel: 1, costPerUnit: 4, supplier: "" },
];

describe("bakePrep", () => {
  it("extracts pack multipliers from weekly pack item names", () => {
    expect(unitMultiplierForOrderItem({ name: "Cinnamon Rolls (Pack of 4)", price: 16 })).toBe(4);
    expect(unitMultiplierForOrderItem({ name: "Cinnamon Rolls (Dozen (12))", price: 40 })).toBe(12);
    expect(unitMultiplierForOrderItem({ name: "Conchas", price: 10 })).toBe(1);
  });

  it("expands cookie box flavors and pack sizes into bake demand", () => {
    const orders: Order[] = [
      {
        id: "100",
        orderNumber: "MR-100",
        customerId: null,
        customerName: "Samantha Wieringa",
        phone: "",
        email: "",
        language: "en",
        source: "website",
        status: "pending",
        paymentMethod: "stripe",
        paymentSubMethod: null,
        paymentStatus: "paid",
        subtotal: 32,
        discount: 0,
        total: 32,
        dueDate: "2026-12-24",
        createdAt: "2026-12-21",
        notes: "",
        inventoryDeducted: false,
        foodColoring: null,
        items: [
          { productId: "prod_mrwvp8n0", name: "Cinnamon Rolls (Pack of 4)", emoji: "🥐", qty: 1, price: 16 },
          {
            productId: "drop_xmas_week2_2026_cookies_4",
            name: "Cookie Set of 4",
            emoji: "🍪",
            qty: 2,
            price: 16,
            flavors: [
              { flavor_id: "chocolate_chip", name_en: "Chocolate Chip Coqui", name_es: "Chocolate Chip Coquí", qty: 2 },
              { flavor_id: "s_mores", name_en: "S'mores", name_es: "S'mores", qty: 2 },
            ],
          },
        ],
      },
    ];

    const demand = computeBakeDemand(orders, products);
    expect(demand).toHaveLength(3);
    expect(demand[0]).toMatchObject({ name: "Chocolate Chip Coqui", kind: "cookie_flavor", qtyOrdered: 4, defaultBatchYield: 18 });
    expect(demand[1]).toMatchObject({ name: "S'mores", kind: "cookie_flavor", qtyOrdered: 4, defaultBatchYield: 18 });
    expect(demand[2]).toMatchObject({ name: "Cinnamon Rolls", kind: "product", qtyOrdered: 4, defaultBatchYield: 12 });
  });

  it("scales recipe ingredients and flags shortages against inventory", () => {
    const scaled = scaleRecipeForDemand(products[0].recipe, 18, 18, inventory);
    expect(scaled[0]).toMatchObject({ name: "All-Purpose Flour", totalNeeded: 0.9, perBatch: 0.9, ok: true, short: 0 });
    expect(scaled[1].name).toBe("Butter");
    expect(scaled[1].totalNeeded).toBeCloseTo(0.45, 5);
    expect(scaled[1].ok).toBe(false);
    expect(scaled[1].short).toBeCloseTo(0.25, 5);
  });
});
