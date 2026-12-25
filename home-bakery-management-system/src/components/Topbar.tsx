import { LogOut, Menu, Plus, RefreshCw, Search, X } from "lucide-react";
import type { Page } from "../App";
import { useAuth } from "../context/AuthContext";
import { useConfirm } from "./ui/ConfirmDialog";
import ReminderBell from "./ReminderBell";

const SEARCH_PLACEHOLDERS: Partial<Record<Page, string>> = {
  messages: "Search customer messages...",
  orders: "Search orders...",
  market: "Search market items...",
  coqui_prints: "Search 3D prints...",
  products: "Search products...",
  customers: "Search customers...",
  inventory: "Search inventory...",
  profitability: "Search items...",
};

export const TITLES: Record<Page, { title: string; subtitle: string }> = {
  dashboard: { title: "Dashboard", subtitle: "Muy Rico Bakery & Coquí Prints at a glance" },
  messages: { title: "Customer Messages", subtitle: "AI chat handoffs & @muy-rico.com email replies" },
  orders: { title: "Orders", subtitle: "Track website & in-person orders" },
  market: { title: "Market Day POS", subtitle: "Walk-in sales · Bakery & 3D Prints" },
  weekly: { title: "Weekly Sale", subtitle: "Rotating drops, pickup waves, delivery & FB post kit" },
  coqui_prints: { title: "Coquí Prints", subtitle: "3D print catalog, custom requests, stock & profit" },
  calendar: { title: "Calendar", subtitle: "Upcoming orders, reminders & prep" },
  quotes: { title: "Cake Quotes", subtitle: "Custom cake quote requests" },
  invoices: { title: "Invoices", subtitle: "Send & track customer invoices" },
  products: { title: "Bakery Menu", subtitle: "Manage baked goods, recipes & pricing" },
  gallery: { title: "Gallery", subtitle: "Portfolio photos & customer showcases" },
  slideshow: { title: "Slideshow", subtitle: "Homepage carousel photos" },
  homepage: { title: "Homepage", subtitle: "Photos, visit info & customer reviews on muy-rico.com" },
  inventory: { title: "Inventory", subtitle: "Ingredients & supplies on hand" },
  customers: { title: "Customers", subtitle: "Your regulars & their history" },
  payments: { title: "Payments", subtitle: "Venmo, Cash App, Apple Pay & cash" },
  receipts: { title: "Receipts", subtitle: "Customer receipt email history & resend" },
  profitability: { title: "Profitability", subtitle: "True unit costs, margins & Keep / Drop decisions" },
  labels: { title: "Label Designer", subtitle: "Design & print product labels" },
  settings: { title: "Settings", subtitle: "Business profile & payment setup" },
};

export default function Topbar({
  page,
  onMenuClick,
  onNewOrder,
  hideNewOrder = false,
  onOpenCalendar,
  onOpenDate,
  onOpenCommandPalette,
  search,
  setSearch,
}: {
  page: Page;
  onMenuClick: () => void;
  onNewOrder: () => void;
  hideNewOrder?: boolean;
  onOpenCalendar: () => void;
  onOpenDate: (isoDate: string) => void;
  onOpenCommandPalette?: () => void;
  search?: string;
  setSearch?: (v: string) => void;
}) {
  const meta = TITLES[page];
  const { signOut } = useAuth();
  const confirm = useConfirm();

  const handleSignOutClick = async () => {
    const ok = await confirm({
      title: "Sign out of this device?",
      message: "You'll need an email PIN to sign back in on this device.",
      confirmLabel: "Sign out",
      danger: true,
    });
    if (ok) await signOut();
  };
  return (
    <div className="sticky top-0 z-30 flex items-center justify-between gap-3 border-b border-sand-200/80 bg-[#FFFDF8]/88 px-4 py-4 backdrop-blur-md sm:px-6">
      <div className="flex items-center gap-3">
        <button
          onClick={onMenuClick}
          className="rounded-lg p-2 text-cocoa-muted hover:bg-sand-100 lg:hidden"
        >
          <Menu size={20} />
        </button>
        <div>
          <h1 className="font-serif text-lg font-semibold text-cocoa sm:text-xl">{meta.title}</h1>
          <p className="hidden text-xs text-cocoa-muted sm:block">{meta.subtitle}</p>
        </div>
      </div>
      <div className="flex items-center gap-2">
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Quick jump (Command K)"
            title="Quick jump (⌘K / Ctrl+K)"
            className="flex items-center gap-2 rounded-xl border border-sand-200 bg-white/95 px-2.5 py-2 text-xs font-medium text-cocoa-muted shadow-sm transition hover:border-[#b6862c]/50 hover:bg-[#DDF1EC]/30 hover:text-palm sm:px-3"
          >
            <Search size={15} className="shrink-0 text-palm/75" />
            {!setSearch && <span className="hidden md:inline">Quick jump…</span>}
            <kbd className="hidden rounded border border-sand-200 bg-sand-50 px-1.5 py-0.5 font-sans text-[10px] font-semibold text-cocoa-muted sm:inline">
              ⌘K
            </kbd>
          </button>
        )}
        {setSearch && (
          <div className="hidden items-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3 py-2 sm:flex">
            <Search size={16} className="shrink-0 text-cocoa-muted" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={SEARCH_PLACEHOLDERS[page] || "Search..."}
              className="w-40 bg-transparent text-sm text-cocoa outline-none placeholder:text-cocoa-muted"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                aria-label="Clear search"
                className="rounded-full p-0.5 text-cocoa-muted transition hover:bg-sand-100 hover:text-cocoa"
              >
                <X size={14} />
              </button>
            )}
          </div>
        )}
        <ReminderBell onOpenCalendar={onOpenCalendar} onOpenDate={onOpenDate} />
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg p-2 text-cocoa-muted hover:bg-sand-100"
          aria-label="Refresh app"
          title="Refresh app"
        >
          <RefreshCw size={18} />
        </button>
        <button
          onClick={handleSignOutClick}
          className="rounded-lg p-2 text-cocoa-muted hover:bg-sand-100"
          aria-label="Sign out"
          title="Sign out"
        >
          <LogOut size={18} />
        </button>
        {!hideNewOrder && (
          <button
            onClick={onNewOrder}
            className="btn-primary px-3.5 py-2.5 sm:px-4"
          >
            <Plus size={16} />
            <span className="hidden sm:inline">New Order</span>
          </button>
        )}
      </div>
    </div>
  );
}
