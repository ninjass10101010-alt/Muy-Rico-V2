import type { InventoryItem, Order, Product, RecipeLine } from "../types";

export interface BakeItemDemand {
  key: string;
  name: string;
  kind: "cookie_flavor" | "product";
  productId: string;
  qtyOrdered: number;
  orderNumbers: string[];
  defaultBatchYield: number;
}

export interface ScaledIngredientRow {
  inventoryItemId: string;
  name: string;
  unit: string;
  perUnit: number;
  perBatch: number;
  totalNeeded: number;
  onHand: number;
  short: number;
  ok: boolean;
}

/**
 * Extracts unit multiplier for pack-named items like "Cinnamon Rolls (Pack of 4)" -> 4,
 * "(Pack of 6)" -> 6, "(Dozen (12))" -> 12, or product pack_sizes price match.
 */
export function unitMultiplierForOrderItem(
  item: { name: string; price: number },
  product?: Product,
): number {
  const m = item.name.match(/\(?\b(?:Pack of|Paquete de)\s+(\d+)\)?/i);
  if (m) return Math.max(1, Number(m[1]) || 1);
  if (/\b(?:Dozen|Docena)\s*\(12\)/i.test(item.name)) return 12;
  if (/\bHalf Dozen\s*\(6\)/i.test(item.name)) return 6;
  if (product?.pack_sizes && product.pack_sizes.length > 0) {
    const match = product.pack_sizes.find((p) => Number(p.price) === Number(item.price));
    if (match && match.qty > 0) return match.qty;
  }
  return 1;
}

/**
 * Aggregates active orders into per-cookie-flavor and per-product bake counts.
 */
export function computeBakeDemand(
  orders: Order[],
  products: Product[],
  {
    pickupDateFilter = "all",
    includeReady = true,
  }: { pickupDateFilter?: string; includeReady?: boolean } = {},
): BakeItemDemand[] {
  const map = new Map<string, BakeItemDemand>();
  const prodById = new Map(products.map((p) => [p.id, p]));
  const prodByName = new Map(products.map((p) => [(p.name || "").toLowerCase().trim(), p]));
  const defaultCookieYield =
    prodByName.get("chocolate chip coqui")?.batch_yield ||
    products.find((p) => (p.category || "").toLowerCase() === "cookies")?.batch_yield ||
    18;

  const activeOrders = orders.filter((o) => {
    if (o.status === "cancelled" || o.status === "completed" || o.status === "awaiting_payment") {
      return false;
    }
    if (!includeReady && o.status === "ready") return false;
    if (pickupDateFilter !== "all" && o.dueDate.slice(0, 10) !== pickupDateFilter) {
      return false;
    }
    return true;
  });

  const addDemand = (
    key: string,
    name: string,
    kind: "cookie_flavor" | "product",
    productId: string,
    qty: number,
    orderNumber: string,
    defaultBatchYield: number,
  ) => {
    if (qty <= 0) return;
    const existing = map.get(key);
    if (existing) {
      existing.qtyOrdered += qty;
      if (!existing.orderNumbers.includes(orderNumber)) {
        existing.orderNumbers.push(orderNumber);
      }
    } else {
      map.set(key, {
        key,
        name,
        kind,
        productId,
        qtyOrdered: qty,
        orderNumbers: [orderNumber],
        defaultBatchYield: Math.max(1, defaultBatchYield),
      });
    }
  };

  for (const o of activeOrders) {
    for (const item of o.items) {
      if (Array.isArray(item.flavors) && item.flavors.length > 0) {
        const boxMultiplier = Math.max(1, Number(item.qty) || 1);
        for (const fl of item.flavors) {
          const flName = (fl.name_en || fl.name_es || fl.flavor_id || "Cookie").trim();
          const flQty = Math.max(0, Number(fl.qty) || 0) * boxMultiplier;
          const matchedProd = prodByName.get(flName.toLowerCase());
          addDemand(
            `flavor:${fl.flavor_id || flName.toLowerCase()}`,
            flName,
            "cookie_flavor",
            matchedProd?.id || item.productId,
            flQty,
            o.orderNumber,
            matchedProd?.batch_yield || defaultCookieYield,
          );
        }
      } else {
        const prod = prodById.get(item.productId) || prodByName.get(item.name.toLowerCase().trim());
        const mult = unitMultiplierForOrderItem(item, prod);
        const totalUnits = Math.max(0, Number(item.qty) || 0) * mult;
        const cleanName = item.name.replace(/\s*\((?:Pack of \d+|Paquete de \d+|Dozen \(12\)|Half Dozen \(6\))\)/i, "").trim();
        addDemand(
          `prod:${prod?.id || cleanName.toLowerCase()}`,
          cleanName || item.name,
          "product",
          prod?.id || item.productId,
          totalUnits,
          o.orderNumber,
          prod?.batch_yield || 12,
        );
      }
    }
  }

  return [...map.values()].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "cookie_flavor" ? -1 : 1;
    return b.qtyOrdered - a.qtyOrdered || a.name.localeCompare(b.name);
  });
}

/**
 * Scales a recipe for `totalUnits` (and `batchYield` for per-batch reference)
 * against current inventory on hand.
 */
export function scaleRecipeForDemand(
  recipe: RecipeLine[],
  totalUnits: number,
  batchYield: number,
  inventory: InventoryItem[],
): ScaledIngredientRow[] {
  const invById = new Map(inventory.map((i) => [i.id, i]));
  return (recipe || []).map((line) => {
    const inv = invById.get(line.inventoryItemId);
    const perUnit = Number(line.qtyPerUnit) || 0;
    const perBatch = perUnit * Math.max(1, batchYield);
    const totalNeeded = perUnit * Math.max(0, totalUnits);
    const onHand = Number(inv?.quantity ?? 0);
    const short = Math.max(0, totalNeeded - onHand);
    return {
      inventoryItemId: line.inventoryItemId,
      name: inv?.name ?? line.inventoryItemId,
      unit: inv?.unit ?? "",
      perUnit,
      perBatch,
      totalNeeded,
      onHand,
      short,
      ok: totalNeeded <= onHand + 1e-6,
    };
  });
}
