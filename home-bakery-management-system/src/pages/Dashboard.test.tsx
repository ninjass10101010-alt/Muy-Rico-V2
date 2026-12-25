import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import Dashboard from "./Dashboard";
import { useStore } from "../context/StoreContext";
import { ToastProvider } from "../components/ui/Toast";
import { ConfirmProvider } from "../components/ui/ConfirmDialog";

vi.mock("../context/StoreContext", () => ({ useStore: vi.fn() }));
vi.mock("../hooks/useReminders", () => ({ useReminders: () => ({ reminders: [], unreadCount: 0 }) }));
vi.mock("../utils/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/api")>();
  return {
    ...actual,
    fetchMarketSales: vi.fn(),
  };
});

import { fetchMarketSales } from "../utils/api";

const mockedUseStore = useStore as unknown as ReturnType<typeof vi.fn>;
const mockedFetchMarketSales = fetchMarketSales as unknown as ReturnType<typeof vi.fn>;

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function renderDashboard(opts?: {
  sales?: {
    saleCount: number;
    grossTotalCents: number;
    bakerySubtotalCents: number;
    printsSubtotalCents: number;
    taxCents: number;
  };
  orders?: Record<string, unknown>[];
  products?: Record<string, unknown>[];
  apiUpdateOrder?: ReturnType<typeof vi.fn>;
}) {
  const setPage = vi.fn();
  const onOpenOrdersWithFilter = vi.fn();
  const apiUpdateOrder = opts?.apiUpdateOrder ?? vi.fn().mockResolvedValue(undefined);
  mockedUseStore.mockReturnValue({
    orders: opts?.orders ?? [],
    inventory: [],
    payments: [],
    products: opts?.products ?? [],
    loading: false,
    quotes: [],
    invoices: [],
    apiUpdateInventoryItem: vi.fn(),
    apiUpdateOrder,
  });
  mockedFetchMarketSales.mockResolvedValue({
    sales: [],
    summary: opts?.sales
      ? {
          ...opts.sales,
          subtotalCents: opts.sales.bakerySubtotalCents + opts.sales.printsSubtotalCents,
          tipCents: 0,
          byMethod: {
            stripe_terminal: { count: 0, totalCents: 0 },
            cash: { count: 0, totalCents: 0 },
            venmo: { count: 0, totalCents: 0 },
            cashapp: { count: 0, totalCents: 0 },
            applepay: { count: 0, totalCents: 0 },
          },
          topItems: [],
        }
      : {
          saleCount: 0,
          grossTotalCents: 0,
          subtotalCents: 0,
          bakerySubtotalCents: 0,
          printsSubtotalCents: 0,
          taxCents: 0,
          tipCents: 0,
          byMethod: {
            stripe_terminal: { count: 0, totalCents: 0 },
            cash: { count: 0, totalCents: 0 },
            venmo: { count: 0, totalCents: 0 },
            cashapp: { count: 0, totalCents: 0 },
            applepay: { count: 0, totalCents: 0 },
          },
          topItems: [],
        },
  });

  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ToastProvider>
        <ConfirmProvider>
          <Dashboard setPage={setPage} onOpenOrdersWithFilter={onOpenOrdersWithFilter} />
        </ConfirmProvider>
      </ToastProvider>
    );
  });

  return {
    container,
    setPage,
    onOpenOrdersWithFilter,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
    apiUpdateOrder,
  };
}

const click = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
};

function buttonByText(root: ParentNode, re: RegExp): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll("button")).find((b) =>
    re.test((b.textContent || "").trim())
  );
  if (!found) throw new Error(`No button matching ${re}`);
  return found as HTMLButtonElement;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("Dashboard KPI routing & Market Day Launchpad", () => {
  it("renders hero Market POS & View Orders buttons and routes each KPI card to the matching page/filter", async () => {
    const { container, setPage, onOpenOrdersWithFilter, unmount } = await renderDashboard();

    await click(buttonByText(container, /Open Market POS/));
    expect(setPage).toHaveBeenCalledWith("market");

    await click(buttonByText(container, /View Orders/));
    expect(setPage).toHaveBeenCalledWith("orders");

    await click(buttonByText(container, /Revenue this month/));
    expect(setPage).toHaveBeenCalledWith("payments");

    await click(buttonByText(container, /Due next 48h/));
    expect(setPage).toHaveBeenCalledWith("calendar");

    await click(buttonByText(container, /Awaiting payment/));
    expect(onOpenOrdersWithFilter).toHaveBeenCalledWith({ payment: "unpaid_partial" });

    await click(buttonByText(container, /Orders in progress/));
    expect(onOpenOrdersWithFilter).toHaveBeenCalledWith({ status: "active" });

    unmount();
  });

  it("displays live Market Day Today walk-in total and Bakery vs. 3D Prints split when sales exist", async () => {
    const { container, setPage, unmount } = await renderDashboard({
      sales: {
        saleCount: 4,
        grossTotalCents: 6180,
        bakerySubtotalCents: 4000,
        printsSubtotalCents: 2000,
        taxCents: 180,
      },
    });

    expect(container.textContent).toContain("Market Day Today");
    expect(container.textContent).toContain("$61.80");
    expect(container.textContent).toContain("4 sales");
    expect(container.textContent).toContain("$40.00");
    expect(container.textContent).toContain("$20.00");
    expect(container.textContent).toContain("$1.80");

    await click(buttonByText(container, /Open Register/));
    expect(setPage).toHaveBeenCalledWith("market");

    unmount();
  });

  it("navigates to Weekly Sale when the Weekly Sale button is clicked", async () => {
    const { container, setPage, unmount } = await renderDashboard();
    await click(buttonByText(container, /Weekly Sale/));
    expect(setPage).toHaveBeenCalledWith("weekly");
    unmount();
  });

  it("shows live cookie piece count on Bake & Prep tile and routes to prep view", async () => {
    const { container, onOpenOrdersWithFilter, unmount } = await renderDashboard({
      orders: [
        {
          id: "201",
          orderNumber: "MR-201",
          customerName: "Elena Cruz",
          phone: "",
          email: "",
          language: "en",
          items: [
            {
              productId: "box4",
              name: "Cookie Box",
              qty: 2,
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
          total: 32,
          dueDate: "2026-12-26",
          createdAt: "2026-12-25T10:00:00Z",
          notes: "",
        },
      ],
    });

    const bakeBtn = buttonByText(container, /Bake & Prep/);
    expect(bakeBtn.textContent).toContain("8 pcs");
    await click(bakeBtn);
    expect(onOpenOrdersWithFilter).toHaveBeenCalledWith({ view: "prep" });
    unmount();
  });

  it("toggles Revenue chart timeframe between 7D, 14D, and 30D", async () => {
    const { container, unmount } = await renderDashboard();

    expect(container.textContent).toContain("Revenue collected — last 7 days");
    const btn14 = buttonByText(container, /^14D$/);
    expect(btn14.getAttribute("aria-pressed")).toBe("false");
    await click(btn14);
    expect(btn14.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Revenue collected — last 14 days");

    const btn30 = buttonByText(container, /^30D$/);
    await click(btn30);
    expect(btn30.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Revenue collected — last 30 days");

    unmount();
  });

  it("renders flavor chips in Orders needing attention and advances order status in 1 tap", async () => {
    const apiUpdateOrder = vi.fn().mockResolvedValue(undefined);
    const { container, onOpenOrdersWithFilter, unmount } = await renderDashboard({
      apiUpdateOrder,
      orders: [
        {
          id: "301",
          orderNumber: "MR-301",
          customerName: "Mateo Rivera",
          phone: "",
          email: "",
          language: "en",
          items: [
            {
              productId: "box4",
              name: "Cookie Box",
              qty: 1,
              price: 16,
              flavors: [
                { flavor_id: "choco", name_en: "Chocolate Chip Coquí", qty: 2 },
                { flavor_id: "oreo", name_en: "Cookies & Cream", qty: 2 },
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
      ],
    });

    expect(container.textContent).toContain("Chocolate Chip Coquí ×2");
    expect(container.textContent).toContain("Cookies & Cream ×2");

    await click(buttonByText(container, /^Start Baking$/));
    expect(apiUpdateOrder).toHaveBeenCalledWith(301, { status: "in-progress" });
    expect(onOpenOrdersWithFilter).not.toHaveBeenCalled();
    unmount();
  });
});
