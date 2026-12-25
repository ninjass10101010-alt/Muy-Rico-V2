import { useEffect, useState } from "react";
import { StoreProvider } from "./context/StoreContext";
import { AuthProvider, useAuth } from "./context/AuthContext";
import Sidebar from "./components/Sidebar";
import Topbar from "./components/Topbar";
import MobileBottomNav from "./components/MobileBottomNav";
import CommandPalette from "./components/CommandPalette";
import OrderModal from "./components/OrderModal";
import LoginScreen from "./components/LoginScreen";
import Dashboard from "./pages/Dashboard";
import Orders, { type OrderInitialFilter } from "./pages/Orders";
import MarketPOS from "./pages/MarketPOS";
import WeeklySale from "./pages/WeeklySale";
import CoquiPrints from "./pages/CoquiPrints";
import Products from "./pages/Products";
import Gallery from "./pages/Gallery";
import Slideshow from "./pages/Slideshow";
import Homepage from "./pages/Homepage";
import Inventory from "./pages/Inventory";
import Customers from "./pages/Customers";
import Payments from "./pages/Payments";
import Receipts from "./pages/Receipts";
import LabelStudio from "./pages/LabelStudio";
import Settings from "./pages/Settings";
import PublicOrder from "./pages/PublicOrder";
import Quotes from "./pages/Quotes";
import Invoices from "./pages/Invoices";
import CalendarView from "./pages/CalendarView";
import Profitability from "./pages/Profitability";
import Messages from "./pages/Messages";
import { fetchPrintRequestsApi, fetchSupportMessagesApi } from "./utils/api";
import { ToastProvider } from "./components/ui/Toast";
import { ConfirmProvider } from "./components/ui/ConfirmDialog";

export type Page =
  | "dashboard"
  | "messages"
  | "orders"
  | "market"
  | "weekly"
  | "coqui_prints"
  | "calendar"
  | "quotes"
  | "invoices"
  | "products"
  | "gallery"
  | "slideshow"
  | "homepage"
  | "inventory"
  | "customers"
  | "payments"
  | "receipts"
  | "profitability"
  | "labels"
  | "settings";

const VALID_PAGES: ReadonlySet<Page> = new Set([
  "dashboard",
  "messages",
  "orders",
  "market",
  "weekly",
  "coqui_prints",
  "calendar",
  "quotes",
  "invoices",
  "products",
  "gallery",
  "slideshow",
  "homepage",
  "inventory",
  "customers",
  "payments",
  "receipts",
  "profitability",
  "labels",
  "settings",
]);

const SEARCHABLE_PAGES: ReadonlySet<Page> = new Set([
  "messages",
  "orders",
  "market",
  "coqui_prints",
  "quotes",
  "invoices",
  "products",
  "inventory",
  "customers",
  "payments",
  "receipts",
  "profitability",
]);

function pageFromHash(hash: string): Page {
  if (/^#calendar\/\d{4}-\d{2}-\d{2}$/.test(hash)) return "calendar";
  const raw = hash.replace(/^#/, "").split("/")[0];
  if (raw === "coqui-prints") return "coqui_prints";
  const slug = raw as Page;
  return VALID_PAGES.has(slug) ? slug : "dashboard";
}

function initialPageFromUrl(): Page {
  try {
    const qs = new URLSearchParams(window.location.search);
    if (qs.get("pv_sale_id")) return "market";
    const qPage = qs.get("page") as Page | null;
    if (qPage && VALID_PAGES.has(qPage)) return qPage;
  } catch {
    // Ignore URL search parse errors
  }
  return pageFromHash(window.location.hash);
}

function AdminApp() {
  const { status, connectionError, retryAuth, signIn } = useAuth();
  const [page, setPage] = useState<Page>(() => initialPageFromUrl());
  const [returnTo, setReturnTo] = useState<Page>("dashboard");
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [boothFocus, setBoothFocus] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem("mr_sidebar_collapsed_v1") === "1";
    } catch {
      return false;
    }
  });
  const [search, setSearch] = useState("");
  const [orderPreset, setOrderPreset] = useState<OrderInitialFilter | null>(null);
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [labelProductFilter, setLabelProductFilter] = useState<string | null>(null);
  const [inventoryHighlightId, setInventoryHighlightId] = useState<string | null>(null);
  const [newPrintCount, setNewPrintCount] = useState<number>(0);
  const [newSupportCount, setNewSupportCount] = useState<number>(0);

  useEffect(() => {
    if (status !== "authenticated") return;
    let active = true;
    fetchPrintRequestsApi()
      .then((res) => {
        if (active && res) setNewPrintCount(res.new_count || 0);
      })
      .catch(() => {});
    fetchSupportMessagesApi()
      .then((res) => {
        if (active && res) setNewSupportCount(res.new_count || 0);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [status]);

  const navigate = (nextPage: Page) => {
    setSearch("");
    if (nextPage !== "market") setBoothFocus(false);
    setPage(nextPage);
  };

  // Keep page synced with browser hash edits / Back-Forward navigation.
  useEffect(() => {
    const onHashChange = () => navigate(pageFromHash(window.location.hash));
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  // Persist current tab in URL hash (preserving #calendar/YYYY-MM-DD deep links and PocketVendor callbacks).
  useEffect(() => {
    const keepCalendarDate =
      page === "calendar" && /^#calendar\/\d{4}-\d{2}-\d{2}$/.test(window.location.hash);
    if (!keepCalendarDate && window.location.hash !== `#${page}`) {
      const keepSearch = window.location.search.includes("pv_sale_id") ? window.location.search : "";
      window.history.replaceState(null, "", `${keepSearch}#${page}`);
    }
  }, [page]);

  // Global Command Palette shortcut (⌘K / Ctrl+K).
  useEffect(() => {
    if (status !== "authenticated") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [status]);

  const toggleSidebarCollapse = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem("mr_sidebar_collapsed_v1", next ? "1" : "0");
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  // Product/order label filters only apply while the Labels page is open, and
  // any non-studio page is remembered as the Back target for the studio.
  useEffect(() => {
    if (page !== "labels") {
      setLabelFilter(null);
      setLabelProductFilter(null);
      setReturnTo(page);
    }
  }, [page]);

  // Shared entry point for the full-screen Label Studio; keeps track of where
  // to return when the studio's Back button is used.
  const openLabels = (opts?: { order?: string | null; product?: string | null }) => {
    setReturnTo(page === "labels" ? returnTo : (page as Page));
    setLabelFilter(opts?.order ?? null);
    setLabelProductFilter(opts?.product ?? null);
    setPage("labels");
  };

  // Full-screen studio: renders without the admin chrome (Sidebar/Topbar).
  if (connectionError) {
    return (
      <div className="flex h-screen items-center justify-center bg-sand-50 px-6">
        <div className="w-full max-w-sm rounded-2xl border border-sand-200 bg-white p-6 text-center shadow-sm">
          <h2 className="font-serif text-lg font-semibold text-cocoa">Connection issue</h2>
          <p className="mt-2 text-sm leading-relaxed text-cocoa-muted">{connectionError}</p>
          <button
            onClick={retryAuth}
            className="mt-5 w-full rounded-lg bg-palm px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-95"
          >
            Retry connection
          </button>
          <button
            onClick={() => signIn()}
            className="mt-2.5 w-full rounded-lg border border-sand-200 bg-white px-4 py-2 text-xs font-medium text-cocoa-muted hover:bg-sand-50 hover:text-cocoa"
          >
            Sign in with email PIN
          </button>
        </div>
      </div>
    );
  }
  if (status === "checking") {
    return (
      <div className="flex h-screen items-center justify-center bg-sand-50">
        <div className="animate-pulse text-cocoa/60">Loading…</div>
      </div>
    );
  }
  if (status === "unauthenticated") return <LoginScreen />;

  if (page === "labels") {
    return (
      <LabelStudio
        filterByOrder={labelFilter}
        filterByProduct={labelProductFilter}
        returnToLabel={returnTo}
        onBack={() => setPage(returnTo || "dashboard")}
      />
    );
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-sand-50 text-cocoa">
      <div className={page === "market" && boothFocus ? "hidden" : "hidden lg:block"}>
        <Sidebar
          page={page}
          setPage={navigate}
          newPrintRequests={newPrintCount}
          newSupportMessages={newSupportCount}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapse}
        />
      </div>

      {mobileNavOpen && (
        <div className="fixed inset-0 z-40 flex lg:hidden">
          <Sidebar
            page={page}
            setPage={navigate}
            newPrintRequests={newPrintCount}
            newSupportMessages={newSupportCount}
            onNavigate={() => setMobileNavOpen(false)}
          />
          <div className="flex-1 bg-palm/40 backdrop-blur-sm" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        {!(page === "market" && boothFocus) && (
          <Topbar
            page={page}
            onMenuClick={() => setMobileNavOpen(true)}
            onNewOrder={() => setNewOrderOpen(true)}
            hideNewOrder={page === "market"}
            onOpenCalendar={() => navigate("calendar")}
            onOpenDate={(isoDate) => {
              navigate("calendar");
              window.location.hash = `calendar/${isoDate}`;
            }}
            onOpenCommandPalette={() => setCommandOpen(true)}
            search={search}
            setSearch={SEARCHABLE_PAGES.has(page) ? setSearch : undefined}
          />
        )}
        <main
          className={
            page === "market" && boothFocus
              ? "flex-1 overflow-y-auto px-3 py-3 sm:px-5 sm:py-3.5"
              : "flex-1 overflow-y-auto px-4 pb-24 pt-6 sm:px-6 lg:pb-6"
          }
        >
          {page === "dashboard" && (
            <Dashboard
              setPage={navigate}
              newPrintRequests={newPrintCount}
              newSupportMessages={newSupportCount}
              onNewOrder={() => setNewOrderOpen(true)}
              onOpenLabels={() => openLabels({})}
              onOpenOrdersWithFilter={(filter) => {
                setOrderPreset(filter);
                navigate("orders");
              }}
            />
          )}
          {page === "messages" && (
            <Messages search={search} onNewCountChange={setNewSupportCount} />
          )}
          {page === "orders" && (
            <Orders
              search={search}
              setPage={navigate}
              initialFilter={orderPreset}
              onInitialFilterApplied={() => setOrderPreset(null)}
              setLabelFilter={(orderId) => openLabels({ order: orderId })}
            />
          )}
          {page === "market" && (
            <MarketPOS
              search={search}
              boothFocus={boothFocus}
              onToggleBoothFocus={() => setBoothFocus((v) => !v)}
            />
          )}
          {page === "weekly" && <WeeklySale />}
          {page === "coqui_prints" && (
            <CoquiPrints
              search={search}
              setPage={navigate}
              onOpenLabels={() => openLabels({})}
              onNewCountChange={setNewPrintCount}
            />
          )}
          {page === "calendar" && (
            <CalendarView
              onOpenInventory={(id) => {
                setInventoryHighlightId(id);
                navigate("inventory");
              }}
            />
          )}
          {page === "quotes" && <Quotes search={search} setPage={navigate} />}
          {page === "invoices" && <Invoices search={search} />}
          {page === "products" && (
            <Products
              search={search}
              onOpenLabels={(productId) => openLabels({ product: productId })}
            />
          )}
          {page === "gallery" && <Gallery />}
          {page === "slideshow" && <Slideshow />}
          {page === "homepage" && <Homepage />}
          {page === "inventory" && (
            <Inventory search={search} highlightId={inventoryHighlightId} onGoToCalendar={() => setPage("calendar")} />
          )}
          {page === "customers" && <Customers search={search} />}
          {page === "payments" && <Payments search={search} />}
          {page === "receipts" && <Receipts search={search} />}
          {page === "profitability" && <Profitability search={search} setPage={navigate} />}
          {page === "settings" && <Settings />}
        </main>
      </div>

      {!(page === "market" && boothFocus) && (
        <MobileBottomNav
          page={page}
          onNavigate={navigate}
          onOpenMore={() => setMobileNavOpen(true)}
          newPrintRequests={newPrintCount}
          newSupportMessages={newSupportCount}
        />
      )}

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onNavigate={navigate}
        onNewOrder={() => setNewOrderOpen(true)}
        onOpenOrdersWithFilter={(filter) => {
          setOrderPreset(filter);
          navigate("orders");
        }}
        onOpenLabels={() => openLabels({})}
        onSearchInPage={(targetPage, q) => {
          if (targetPage !== "market") setBoothFocus(false);
          setPage(targetPage);
          setSearch(q);
        }}
      />

      <OrderModal open={newOrderOpen} onClose={() => setNewOrderOpen(false)} />
    </div>
  );
}

function AppRouter() {
  const path = window.location.pathname;
  if (path === "/admin/order" || path === "/admin/order/") {
    return <PublicOrder />;
  }
  return <AdminApp />;
}

export default function App() {
  return (
    <AuthProvider>
      <StoreProvider>
        <ToastProvider>
          <ConfirmProvider>
            <AppRouter />
          </ConfirmProvider>
        </ToastProvider>
      </StoreProvider>
    </AuthProvider>
  );
}
