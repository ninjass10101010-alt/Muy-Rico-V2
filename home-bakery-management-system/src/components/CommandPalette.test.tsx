import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import CommandPalette from "./CommandPalette";
import { useStore } from "../context/StoreContext";

vi.mock("../context/StoreContext", () => ({ useStore: vi.fn() }));
vi.mock("../hooks/useReminders", () => ({ useReminders: () => ({ reminders: [], unreadCount: 0 }) }));

const mockedUseStore = useStore as unknown as ReturnType<typeof vi.fn>;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_ORDERS = [
  {
    id: "100",
    orderNumber: "MR-100",
    customerId: "c1",
    customerName: "Samantha Wieringa",
    phone: "616-555-0100",
    email: "sam@example.com",
    language: "en",
    items: [
      {
        productId: "box4",
        name: "Cookie Box (4-pack)",
        qty: 1,
        price: 16,
        flavors: [
          { flavor_id: "choco", name_en: "Chocolate Chip Coquí", qty: 2 },
          { flavor_id: "guava", name_en: "Guava Cream Cheese", qty: 2 },
        ],
      },
    ],
    source: "website",
    status: "pending",
    paymentMethod: "stripe",
    paymentStatus: "paid",
    total: 16,
    dueDate: "2026-12-26",
    createdAt: "2026-12-25T10:00:00Z",
    notes: "",
  },
];

const SAMPLE_CUSTOMERS = [
  {
    id: "c1",
    name: "Samantha Wieringa",
    phone: "616-555-0100",
    email: "sam@example.com",
  },
];

const SAMPLE_PRODUCTS = [
  {
    id: "p1",
    name: "Guava Cream Cheese Cookie",
    category: "Cookies",
    price: 4.5,
  },
];

async function renderPalette(open = true) {
  mockedUseStore.mockReturnValue({
    orders: SAMPLE_ORDERS,
    customers: SAMPLE_CUSTOMERS,
    products: SAMPLE_PRODUCTS,
  });

  const onClose = vi.fn();
  const onNavigate = vi.fn();
  const onNewOrder = vi.fn();
  const onOpenOrdersWithFilter = vi.fn();
  const onOpenLabels = vi.fn();
  const onSearchInPage = vi.fn();

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <CommandPalette
        open={open}
        onClose={onClose}
        onNavigate={onNavigate}
        onNewOrder={onNewOrder}
        onOpenOrdersWithFilter={onOpenOrdersWithFilter}
        onOpenLabels={onOpenLabels}
        onSearchInPage={onSearchInPage}
      />
    );
  });

  return {
    container,
    onClose,
    onNavigate,
    onNewOrder,
    onOpenOrdersWithFilter,
    onOpenLabels,
    onSearchInPage,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

async function typeQuery(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    nativeSetter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

afterEach(() => {
  vi.clearAllMocks();
});

describe("CommandPalette", () => {
  it("renders Quick Actions when open and routes Cookie Bake & Recipe Prep", async () => {
    const { container, onOpenOrdersWithFilter, onClose, unmount } = await renderPalette(true);

    const prepBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent || "").includes("Cookie Bake & Recipe Prep")
    );
    expect(prepBtn).toBeTruthy();
    await click(prepBtn!);

    expect(onClose).toHaveBeenCalled();
    expect(onOpenOrdersWithFilter).toHaveBeenCalledWith({ view: "prep" });
    unmount();
  });

  it("filters orders by cookie flavor and opens matching order on click", async () => {
    const { container, onOpenOrdersWithFilter, onClose, unmount } = await renderPalette(true);
    const input = container.querySelector("input") as HTMLInputElement;

    await typeQuery(input, "Guava");
    const orderBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent || "").includes("MR-100 · Samantha Wieringa")
    );
    expect(orderBtn).toBeTruthy();
    await click(orderBtn!);

    expect(onClose).toHaveBeenCalled();
    expect(onOpenOrdersWithFilter).toHaveBeenCalledWith({ orderId: "100" });
    unmount();
  });

  it("surfaces customers when typing a name and searches in the Customers page", async () => {
    const { container, onSearchInPage, onClose, unmount } = await renderPalette(true);
    const input = container.querySelector("input") as HTMLInputElement;

    await typeQuery(input, "Wieringa");
    const customerBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      (b.textContent || "").includes("616-555-0100") && (b.textContent || "").includes("sam@example.com")
    );
    expect(customerBtn).toBeTruthy();
    await click(customerBtn!);

    expect(onClose).toHaveBeenCalled();
    expect(onSearchInPage).toHaveBeenCalledWith("customers", "Samantha Wieringa");
    unmount();
  });

  it("closes when pressing Escape", async () => {
    const { container, onClose, unmount } = await renderPalette(true);
    const input = container.querySelector("input") as HTMLInputElement;

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onClose).toHaveBeenCalled();
    unmount();
  });

  it("renders nothing when closed", async () => {
    const { container, unmount } = await renderPalette(false);
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    unmount();
  });
});
