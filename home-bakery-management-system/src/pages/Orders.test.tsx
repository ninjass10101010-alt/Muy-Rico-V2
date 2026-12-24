import { describe, expect, it, vi, beforeEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import Orders from "./Orders";
import type { Order } from "../types";

const store = {
  orders: [] as Order[],
  products: [
    { id: "prod_cupcakes", name: "Cupcakes", emoji: "🧁", active: true, price: 3, flavor_groups: [], pack_sizes: [] },
  ],
  payments: [] as { id: string; orderId: string; amount: number; method: string; date: string; methodDetails?: string }[],
  customers: [],
  profile: { acceptedMethods: { cash: true } },
  receipts: [],
  apiDeductInventory: vi.fn(),
  recordPayment: vi.fn(),
  apiUpdateOrder: vi.fn(),
  apiDeleteOrder: vi.fn(),
  handleRelinkOrder: vi.fn(),
  refreshOrders: vi.fn(async () => {}),
  refreshPayments: vi.fn(async () => {}),
  refreshLabelTemplates: vi.fn(async () => {}),
  resendReceipt: vi.fn(),
  generateReceipt: vi.fn(),
  handleSendOrderStatement: vi.fn(async () => ({ ok: true })),
  handleSendOverdueStatements: vi.fn(async () => ({ ok: true, sent: 0, failed: 0, skipped: {} })),
};

vi.mock("../context/StoreContext", () => ({
  useStore: () => store,
}));

vi.mock("../utils/api", () => ({
  createOrderPayLinkApi: vi.fn(async () => ({ ok: true, url: "https://muy-rico.com/pay-order.html?o=68&t=abc" })),
  fetchOrders: vi.fn(async () => []),
  generateOrderLabels: vi.fn(async () => ({ ok: true })),
  receiptHtmlUrl: () => "",
  fetchOrder: vi.fn(async () => ({ order: {}, events: [], refunds: [] })),
  paidCentsForOrder: () => 0,
  remainingBalanceCents: () => 0,
  refundOrderApi: vi.fn(async () => ({
    ok: true,
    refund: {
      id: "ref_1",
      order_id: 102,
      provider: "stripe",
      provider_refund_id: "re_test_123",
      amount_cents: 1600,
      is_full_refund: true,
      cancelled_order: true,
      status: "succeeded",
    },
    remaining_refundable_cents: 0,
  })),
}));

const mkOrder = (partial: Partial<Order>): Order => ({
  id: "68", orderNumber: "MR-68", customerId: null, customerName: "Laney Nelson", phone: "", email: "", language: "es",
  items: [{ productId: "prod_cupcakes", name: "Cupcakes", emoji: "🧁", qty: 4, price: 10 }],
  source: "in-person", status: "pending", paymentMethod: null, paymentSubMethod: null, paymentStatus: "unpaid",
  subtotal: 40, discount: 0, total: 40, dueDate: "2026-10-19", createdAt: "2026-10-13", notes: "",
  inventoryDeducted: false, foodColoring: null, ...partial,
});

function render() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <Orders
        search=""
        setPage={() => {}}
        setLabelFilter={() => {}}
      />
    );
  });
  return { text: container.textContent ?? "", container, root };
}

function clickByText(container: HTMLElement, label: string) {
  const btn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  expect(btn, `button "${label}"`).toBeTruthy();
  act(() => { btn!.click(); });
}

describe("Orders unpaid filter", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    store.orders = [
      mkOrder({}),                                                            // unpaid, pending
      mkOrder({ id: "62", orderNumber: "MR-62", customerName: "Jeff Garcia", paymentStatus: "paid" }),
    ];
  });

  it("shows the '1 Unpaid' badge for unpaid orders", () => {
    const { text } = render();
    expect(text).toContain("1 Unpaid");
  });

  it("filters the table to unpaid orders when the badge is clicked", () => {
    const { container } = render();
    clickByText(container, "1 Unpaid");
    const rows = Array.from(container.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("MR-68");
    expect(rows[0].textContent).toContain("Laney Nelson");
    expect(rows[0].textContent).not.toContain("MR-62");
  });

  it("exposes a payment filter that reaches unpaid orders directly", () => {
    const { container } = render();
    const paySelect = Array.from(container.querySelectorAll<HTMLSelectElement>("select"))
      .find((s) => Array.from(s.options).some((o) => o.value === "unpaid"));
    expect(paySelect, "payment filter exists").toBeTruthy();
    const setter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")!.set!;
    act(() => { setter.call(paySelect!, "unpaid"); paySelect!.dispatchEvent(new Event("change", { bubbles: true })); });
    const rows = Array.from(container.querySelectorAll("tbody tr"));
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("MR-68");
  });
});

describe("Orders stuck-in-checkout filter", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    store.orders = [mkOrder({})];
  });

  it("loads awaiting_payment orders and surfaces the Stuck in Checkout badge", async () => {
    const { fetchOrders } = await import("../utils/api");
    const awaitingRow = {
      id: 95,
      customer_name: "Samantha Wieringa",
      phone: "616-555-0101",
      email: "sam@example.com",
      language: "en",
      items_json: "[]",
      source: "website",
      status: "awaiting_payment",
      payment_method: "paypal",
      payment_sub_method: null,
      payment_status: "unpaid",
      total_cents: 1600,
      subtotal_cents: 1600,
      discount_cents: 0,
      pickup_date: "2026-12-24",
      created_at: "2026-12-21 20:00:00",
      notes: "",
      inventory_deducted: 0,
      food_coloring: null,
    } as any;
    vi.mocked(fetchOrders).mockReset();
    vi.mocked(fetchOrders).mockResolvedValue([awaitingRow]);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(<Orders search="" setPage={() => {}} setLabelFilter={() => {}} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toContain("1 Stuck in Checkout");
    await act(async () => {
      clickByText(container, "1 Stuck in Checkout");
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.textContent).toContain("MR-95");
    expect(container.textContent).toContain("Samantha Wieringa");
  });
});

describe("Orders refund UI", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    store.orders = [
      mkOrder({
        id: "102",
        orderNumber: "MR-102",
        customerName: "Jeffery Garcia",
        email: "jgarcia@example.com",
        items: [
          {
            productId: "drop_xmas_week2_2026_cookies_4",
            name: "Cookie Set of 4",
            emoji: "🍪",
            qty: 1,
            price: 16,
            flavors: [
              { flavor_id: "chocolate_chip", name_en: "Chocolate Chip Coqui", name_es: "Chocolate Chip Coquí", qty: 2 },
              { flavor_id: "s_mores", name_en: "S'mores", name_es: "S'mores", qty: 2 },
            ],
          },
        ],
        total: 16,
        subtotal: 16,
        paymentMethod: "stripe",
        paymentStatus: "paid",
        status: "pending",
      }),
    ];
    store.payments = [
      { id: "pay_102", orderId: "102", amount: 16, method: "stripe", date: "2026-12-21" },
    ];
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  it("opens Refund Payment panel on a paid Stripe order and calls refundOrderApi", async () => {
    const { refundOrderApi, fetchOrders } = await import("../utils/api");
    vi.mocked(fetchOrders).mockResolvedValue([]);
    const { container } = render();
    const row = container.querySelector("tbody tr") as HTMLElement;
    expect(row).toBeTruthy();
    await act(async () => { row.click(); });
    await act(async () => { await Promise.resolve(); });
    expect(container.textContent).toContain("Pack Station Checklist");
    expect(container.textContent).toContain("2×Chocolate Chip Coqui");
    expect(container.textContent).toContain("2×S'mores");
    expect(container.textContent).toContain("Refund Payment");
    clickByText(container, "Refund Payment");
    expect(container.textContent).toContain("Refund via Stripe");
    await act(async () => {
      clickByText(container, "Issue Refund ($16.00)");
    });
    expect(refundOrderApi).toHaveBeenCalledWith(102, expect.objectContaining({
      amount_cents: 1600,
      reason: "requested_by_customer",
      cancel_order: true,
    }));
  });
});
