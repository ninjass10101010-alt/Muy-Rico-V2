import {
  LayoutDashboard,
  ClipboardList,
  Store,
  Flame,
  CalendarDays,
  Cookie,
  GalleryHorizontal,
  Images,
  Home,
  Package,
  Users,
  Wallet,
  Mail,
  Tag,
  Settings,
  MessageSquareQuote,
  MessageCircle,
  FileText,
  TrendingUp,
  Printer,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import { cn } from "../utils/cn";
import type { Page } from "../App";
import { useStore } from "../context/StoreContext";
import { useReminders } from "../hooks/useReminders";
import muyRicoLogo from "../assets/muy_rico_logo_transparent.webp";

const NAV_GROUPS: {
  title: string;
  items: { id: Page; label: string; icon: typeof LayoutDashboard }[];
}[] = [
  {
    title: "Overview & Booth",
    items: [
      { id: "dashboard", label: "Dashboard", icon: LayoutDashboard },
      { id: "messages", label: "Messages", icon: MessageCircle },
      { id: "market", label: "Market POS", icon: Store },
      { id: "calendar", label: "Calendar", icon: CalendarDays },
    ],
  },
  {
    title: "Muy Rico Bakery",
    items: [
      { id: "weekly", label: "Weekly Sale", icon: Flame },
      { id: "orders", label: "Orders", icon: ClipboardList },
      { id: "quotes", label: "Cake Quotes", icon: MessageSquareQuote },
      { id: "products", label: "Bakery Menu", icon: Cookie },
      { id: "homepage", label: "Homepage", icon: Home },
      { id: "gallery", label: "Gallery", icon: Images },
      { id: "slideshow", label: "Slideshow", icon: GalleryHorizontal },
    ],
  },
  {
    title: "Coquí Prints",
    items: [
      { id: "coqui_prints", label: "Coquí Prints", icon: Printer },
    ],
  },
  {
    title: "Shared Ops & Finance",
    items: [
      { id: "inventory", label: "Inventory", icon: Package },
      { id: "labels", label: "Label Designer", icon: Tag },
      { id: "profitability", label: "Profitability", icon: TrendingUp },
      { id: "customers", label: "Customers", icon: Users },
      { id: "invoices", label: "Invoices", icon: FileText },
      { id: "payments", label: "Payments", icon: Wallet },
      { id: "receipts", label: "Receipts", icon: Mail },
      { id: "settings", label: "Settings", icon: Settings },
    ],
  },
];

export default function Sidebar({
  page,
  setPage,
  onNavigate,
  newPrintRequests = 0,
  newSupportMessages = 0,
  collapsed = false,
  onToggleCollapse,
}: {
  page: Page;
  setPage: (p: Page) => void;
  onNavigate?: () => void;
  newPrintRequests?: number;
  newSupportMessages?: number;
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}) {
  const { quotes } = useStore();
  const { unreadCount } = useReminders();
  const pendingCount = quotes.filter((q) => q.status === "new").length;
  return (
    <div
      className={cn(
        "flex h-full flex-col bg-gradient-to-b from-palm via-[#194533] to-palm-700 text-sand-100 shadow-lg transition-[width] duration-200",
        collapsed ? "w-[76px]" : "w-64",
      )}
    >
      <div className="border-b border-[#b6862c]/30 p-3">
        {collapsed ? (
          <div
            className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl border border-[#b6862c]/45 shadow-sm"
            style={{ background: "linear-gradient(135deg, #DDF1EC 0%, #FFFDF8 52%, #FFE3E8 100%)" }}
            title="Muy Rico Bakery & Coquí Prints"
          >
            <span className="font-serif text-lg font-bold tracking-tight text-palm">MR</span>
          </div>
        ) : (
          <div
            className="flex items-center justify-center rounded-2xl border border-[#b6862c]/45 px-4 py-2.5 shadow-sm"
            style={{ background: "linear-gradient(135deg, #DDF1EC 0%, #FFFDF8 52%, #FFE3E8 100%)" }}
          >
            <img
              src={muyRicoLogo}
              alt="Muy Rico"
              className="h-11 w-full max-w-[170px] object-contain"
            />
          </div>
        )}
      </div>
      <nav className={cn("flex-1 overflow-y-auto py-3", collapsed ? "px-2" : "px-3")}>
        {NAV_GROUPS.map((group, idx) => (
          <div key={group.title} className={idx === 0 ? "" : "mt-3 border-t border-white/10 pt-2"}>
            {!collapsed && (
              <div className="px-3 pb-1 pt-1 text-[10px] font-bold uppercase tracking-[0.14em] text-sand-300/60">
                {group.title}
              </div>
            )}
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = page === item.id;
                const badge =
                  item.id === "messages" && newSupportMessages > 0 ? newSupportMessages :
                  item.id === "quotes" && pendingCount > 0 ? pendingCount :
                  item.id === "coqui_prints" && newPrintRequests > 0 ? newPrintRequests :
                  item.id === "calendar" && unreadCount > 0 ? unreadCount : 0;
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    aria-label={item.label}
                    onClick={() => {
                      setPage(item.id);
                      onNavigate?.();
                    }}
                    className={cn(
                      "relative flex w-full items-center rounded-xl py-2 text-sm font-medium transition",
                      collapsed ? "justify-center px-2" : "gap-3 px-3",
                      active
                        ? "bg-[#DDF1EC]/20 text-white ring-1 ring-[#DDF1EC]/30 shadow-sm"
                        : "text-sand-100/75 hover:bg-white/10 hover:text-white",
                    )}
                  >
                    <Icon size={18} className={active ? "text-[#FFE3E8]" : ""} />
                    {!collapsed && <span className="flex-1 text-left">{item.label}</span>}
                    {badge > 0 && (
                      collapsed ? (
                        <span className="absolute right-1.5 top-1 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-coral px-1 text-[9px] font-bold text-white shadow-sm">
                          {badge > 9 ? "9+" : badge}
                        </span>
                      ) : (
                        <span className="rounded-full bg-coral px-2 py-0.5 text-[10px] font-bold text-white">
                          {badge}
                        </span>
                      )
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
      <div className={cn("border-t border-white/10 text-xs text-sand-300", collapsed ? "p-2.5" : "px-4 py-3")}>
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "flex w-full items-center rounded-xl py-2 text-xs font-medium text-sand-100/80 transition hover:bg-white/10 hover:text-white",
              collapsed ? "justify-center px-2" : "gap-2.5 px-2.5",
            )}
          >
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            {!collapsed && <span>Collapse rail</span>}
          </button>
        )}
        {!collapsed && (
          <div className={onToggleCollapse ? "mt-2 px-2 text-sand-300/85" : ""}>
            <p>Hecho con amor · Holland, MI</p>
            <p className="mt-0.5">Muy Rico &amp; Coquí Prints</p>
          </div>
        )}
      </div>
    </div>
  );
}
