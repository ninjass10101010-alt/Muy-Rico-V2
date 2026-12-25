import { ClipboardList, Flame, LayoutDashboard, Menu, Store } from "lucide-react";
import type { Page } from "../App";
import { useStore } from "../context/StoreContext";
import { cn } from "../utils/cn";

export default function MobileBottomNav({
  page,
  onNavigate,
  onOpenMore,
  newPrintRequests = 0,
  newSupportMessages = 0,
}: {
  page: Page;
  onNavigate: (p: Page) => void;
  onOpenMore: () => void;
  newPrintRequests?: number;
  newSupportMessages?: number;
}) {
  const { orders = [], quotes = [] } = useStore();
  const activeOrdersCount = orders.filter(
    (o) =>
      o.status !== "completed" &&
      o.status !== "cancelled" &&
      o.status !== "awaiting_payment",
  ).length;
  const pendingQuotesCount = quotes.filter((q) => q.status === "new").length;
  const moreBadge = newSupportMessages + newPrintRequests + pendingQuotesCount;

  const navBtnClass = (active: boolean) =>
    cn(
      "relative flex flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-semibold transition active:scale-95",
      active ? "text-palm" : "text-cocoa-muted hover:text-cocoa",
    );

  return (
    <nav
      aria-label="Mobile quick navigation"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-sand-200/90 bg-[#FFFDF8]/95 px-1.5 pb-[max(0.4rem,env(safe-area-inset-bottom))] pt-1.5 backdrop-blur-md shadow-[0_-6px_24px_rgba(21,58,43,0.08)] lg:hidden"
    >
      <div className="mx-auto grid max-w-lg grid-cols-5 items-center gap-1">
        <button
          type="button"
          onClick={() => onNavigate("dashboard")}
          aria-current={page === "dashboard" ? "page" : undefined}
          className={navBtnClass(page === "dashboard")}
        >
          <span
            className={cn(
              "flex h-7 w-10 items-center justify-center rounded-full transition",
              page === "dashboard" && "bg-[#DDF1EC] text-palm",
            )}
          >
            <LayoutDashboard size={18} />
          </span>
          <span>Home</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("orders")}
          aria-current={page === "orders" ? "page" : undefined}
          className={navBtnClass(page === "orders")}
        >
          <span
            className={cn(
              "relative flex h-7 w-10 items-center justify-center rounded-full transition",
              page === "orders" && "bg-[#DDF1EC] text-palm",
            )}
          >
            <ClipboardList size={18} />
            {activeOrdersCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-coral px-1 text-[9px] font-bold text-white">
                {activeOrdersCount > 9 ? "9+" : activeOrdersCount}
              </span>
            )}
          </span>
          <span>Orders</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("market")}
          aria-current={page === "market" ? "page" : undefined}
          className="flex flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[11px] font-bold text-palm transition active:scale-95"
        >
          <span
            className={cn(
              "flex h-9 w-12 items-center justify-center rounded-2xl border border-[#b6862c]/45 shadow-sm transition",
              page === "market"
                ? "bg-palm text-[#FFE3E8] shadow-md"
                : "bg-palm/90 text-white",
            )}
          >
            <Store size={19} />
          </span>
          <span>POS</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate("weekly")}
          aria-current={page === "weekly" ? "page" : undefined}
          className={navBtnClass(page === "weekly")}
        >
          <span
            className={cn(
              "flex h-7 w-10 items-center justify-center rounded-full transition",
              page === "weekly" && "bg-[#F8F0D3] text-palm",
            )}
          >
            <Flame size={18} />
          </span>
          <span>Weekly</span>
        </button>

        <button
          type="button"
          onClick={onOpenMore}
          aria-label="Open full navigation menu"
          className={navBtnClass(false)}
        >
          <span className="relative flex h-7 w-10 items-center justify-center rounded-full">
            <Menu size={18} />
            {moreBadge > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-coral px-1 text-[9px] font-bold text-white">
                {moreBadge > 9 ? "9+" : moreBadge}
              </span>
            )}
          </span>
          <span>More</span>
        </button>
      </div>
    </nav>
  );
}
