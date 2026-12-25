import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChefHat,
  ClipboardList,
  CornerDownLeft,
  Flame,
  Plus,
  Search,
  Store,
  Tag,
  User,
  Cookie,
  ArrowRight,
  X,
} from "lucide-react";
import type { Page } from "../App";
import type { OrderInitialFilter } from "../pages/Orders";
import { useStore } from "../context/StoreContext";
import { TITLES } from "./Topbar";
import { formatFlavorSelections } from "../utils/weeklyDrop";
import { formatCurrency } from "../utils/format";

interface PaletteItem {
  id: string;
  section: "Quick Actions" | "Orders" | "Pages" | "Customers" | "Bakery Menu";
  label: string;
  subtitle?: string;
  keywords: string;
  icon: typeof Search;
  iconTint: string;
  run: () => void;
}

const SECTIONS: PaletteItem["section"][] = [
  "Quick Actions",
  "Orders",
  "Pages",
  "Customers",
  "Bakery Menu",
];

export default function CommandPalette({
  open,
  onClose,
  onNavigate,
  onNewOrder,
  onOpenOrdersWithFilter,
  onOpenLabels,
  onSearchInPage,
}: {
  open: boolean;
  onClose: () => void;
  onNavigate: (page: Page) => void;
  onNewOrder: () => void;
  onOpenOrdersWithFilter: (filter: OrderInitialFilter) => void;
  onOpenLabels: () => void;
  onSearchInPage: (page: Page, query: string) => void;
}) {
  const { orders = [], customers = [], products = [] } = useStore();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (open) {
      setQuery("");
      setActiveIndex(0);
      const t = window.setTimeout(() => inputRef.current?.focus(), 10);
      return () => window.clearTimeout(t);
    }
    setQuery("");
    setActiveIndex(0);
  }, [open]);

  const trimmed = query.trim().toLowerCase();

  const items = useMemo<PaletteItem[]>(() => {
    const out: PaletteItem[] = [];

    const quickActions: PaletteItem[] = [
      {
        id: "action:new-order",
        section: "Quick Actions",
        label: "New Order",
        subtitle: "Create a manual, phone, or custom order",
        keywords: "new order create add manual phone",
        icon: Plus,
        iconTint: "bg-[#FFE3E8] text-palm",
        run: onNewOrder,
      },
      {
        id: "action:market-pos",
        section: "Quick Actions",
        label: "Open Market POS Register",
        subtitle: "Walk-in sales · Bakery & 3D Prints",
        keywords: "market pos register walk in terminal checkout booth",
        icon: Store,
        iconTint: "bg-[#DDF1EC] text-palm",
        run: () => onNavigate("market"),
      },
      {
        id: "action:bake-prep",
        section: "Quick Actions",
        label: "Cookie Bake & Recipe Prep",
        subtitle: "Flavor totals, batch scaler & kitchen tracker",
        keywords: "cookie bake prep recipe dough kitchen flavors batch",
        icon: ChefHat,
        iconTint: "bg-[#F8F0D3] text-palm",
        run: () => onOpenOrdersWithFilter({ view: "prep" }),
      },
      {
        id: "action:weekly-drop",
        section: "Quick Actions",
        label: "Weekly Sale Drop",
        subtitle: "Rotating flavors, pickup waves & delivery",
        keywords: "weekly sale drop schedule menu pickup waves",
        icon: Flame,
        iconTint: "bg-[#EAF6F2] text-palm",
        run: () => onNavigate("weekly"),
      },
      {
        id: "action:labels",
        section: "Quick Actions",
        label: "Label Designer",
        subtitle: "Design & print thermal product labels",
        keywords: "label studio designer print thermal sticker",
        icon: Tag,
        iconTint: "bg-[#F8F0D3] text-palm",
        run: onOpenLabels,
      },
    ];

    for (const action of quickActions) {
      if (
        !trimmed ||
        action.label.toLowerCase().includes(trimmed) ||
        (action.subtitle || "").toLowerCase().includes(trimmed) ||
        action.keywords.includes(trimmed)
      ) {
        out.push(action);
      }
    }

    const orderMatches = [...orders]
      .sort((a, b) => {
        const aActive = a.status !== "completed" && a.status !== "cancelled" ? 0 : 1;
        const bActive = b.status !== "completed" && b.status !== "cancelled" ? 0 : 1;
        if (aActive !== bActive) return aActive - bActive;
        return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      })
      .filter((o) => {
        if (!trimmed) return o.status !== "completed" && o.status !== "cancelled";
        const itemText = o.items
          .map((it) => {
            const fl = formatFlavorSelections(it.flavors, "en");
            return `${it.name} ${fl}`;
          })
          .join(" ")
          .toLowerCase();
        return (
          o.orderNumber.toLowerCase().includes(trimmed) ||
          String(o.id).toLowerCase().includes(trimmed) ||
          (o.customerName || "").toLowerCase().includes(trimmed) ||
          (o.phone || "").toLowerCase().includes(trimmed) ||
          itemText.includes(trimmed)
        );
      })
      .slice(0, 5);

    for (const o of orderMatches) {
      const firstFlavor = o.items.find((it) => it.flavors?.length)?.flavors;
      const summary = firstFlavor
        ? formatFlavorSelections(firstFlavor, "en")
        : o.items.map((it) => `${it.qty}× ${it.name}`).join(", ");
      out.push({
        id: `order:${o.id}`,
        section: "Orders",
        label: `${o.orderNumber} · ${o.customerName}`,
        subtitle: `${formatCurrency(o.total)} · ${o.status}${summary ? ` · ${summary}` : ""}`,
        keywords: "",
        icon: ClipboardList,
        iconTint: "bg-[#DDF1EC]/70 text-palm",
        run: () => onOpenOrdersWithFilter({ orderId: o.id }),
      });
    }

    const pageEntries = (Object.entries(TITLES) as [Page, { title: string; subtitle: string }][]);
    const pageMatches = pageEntries.filter(([id, meta]) => {
      if (!trimmed) return true;
      return (
        id.toLowerCase().includes(trimmed) ||
        meta.title.toLowerCase().includes(trimmed) ||
        meta.subtitle.toLowerCase().includes(trimmed)
      );
    });
    for (const [pageId, meta] of (trimmed ? pageMatches : pageMatches.slice(0, 8))) {
      out.push({
        id: `page:${pageId}`,
        section: "Pages",
        label: meta.title,
        subtitle: meta.subtitle,
        keywords: "",
        icon: ArrowRight,
        iconTint: "bg-sand-100 text-cocoa-muted",
        run: () => onNavigate(pageId),
      });
    }

    if (trimmed) {
      const customerMatches = customers
        .filter(
          (c) =>
            (c.name || "").toLowerCase().includes(trimmed) ||
            (c.phone || "").toLowerCase().includes(trimmed) ||
            (c.email || "").toLowerCase().includes(trimmed),
        )
        .slice(0, 4);
      for (const c of customerMatches) {
        out.push({
          id: `customer:${c.id}`,
          section: "Customers",
          label: c.name,
          subtitle: [c.phone, c.email].filter(Boolean).join(" · ") || "Customer profile",
          keywords: "",
          icon: User,
          iconTint: "bg-[#FFE3E8]/80 text-palm",
          run: () => onSearchInPage("customers", c.name),
        });
      }

      const productMatches = products
        .filter(
          (p) =>
            (p.name || "").toLowerCase().includes(trimmed) ||
            (p.category || "").toLowerCase().includes(trimmed),
        )
        .slice(0, 4);
      for (const p of productMatches) {
        out.push({
          id: `product:${p.id}`,
          section: "Bakery Menu",
          label: p.name,
          subtitle: `${p.category || "Menu item"} · ${formatCurrency(p.price || 0)}`,
          keywords: "",
          icon: Cookie,
          iconTint: "bg-[#F8F0D3]/90 text-palm",
          run: () => onSearchInPage("products", p.name),
        });
      }
    }

    return out;
  }, [orders, customers, products, trimmed, onNewOrder, onNavigate, onOpenOrdersWithFilter, onOpenLabels, onSearchInPage]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmed]);

  useEffect(() => {
    if (!open || items.length === 0) return;
    if (activeIndex >= items.length) {
      setActiveIndex(0);
      return;
    }
    const el = listRef.current?.querySelector(`[data-palette-index="${activeIndex}"]`);
    if (el && "scrollIntoView" in el) {
      el.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, items.length, open]);

  if (!open) return null;

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    onClose();
    item.run();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (items.length === 0) return;
      setActiveIndex((prev) => (prev + 1) % items.length);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (items.length === 0) return;
      setActiveIndex((prev) => (prev - 1 + items.length) % items.length);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      executeItem(items[activeIndex]);
    }
  };

  const grouped = SECTIONS.map((section) => ({
    section,
    entries: items
      .map((item, index) => ({ item, index }))
      .filter((e) => e.item.section === section),
  })).filter((g) => g.entries.length > 0);

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-palm/35 px-4 pt-[10vh] backdrop-blur-sm"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Quick Jump Command Palette"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#b6862c]/45 bg-[#FFFDF8] shadow-[0_24px_70px_rgba(21,58,43,0.22)]"
      >
        <div className="flex items-center gap-3 border-b border-sand-200/80 bg-white/90 px-4 py-3.5">
          <Search size={18} className="shrink-0 text-palm/70" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to orders, flavors, customers, or pages…"
            aria-label="Search commands, orders, pages, customers, or products"
            className="min-w-0 flex-1 bg-transparent text-sm text-cocoa outline-none placeholder:text-cocoa-muted/75"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              aria-label="Clear quick jump search"
              className="rounded-lg p-1 text-cocoa-muted transition hover:bg-sand-100 hover:text-cocoa"
            >
              <X size={15} />
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-sand-200 bg-sand-50 px-2 py-0.5 text-[11px] font-semibold text-cocoa-muted transition hover:bg-sand-100"
          >
            Esc
          </button>
        </div>

        <div ref={listRef} className="max-h-[58vh] overflow-y-auto px-2 py-2">
          {grouped.length === 0 ? (
            <div className="px-4 py-10 text-center">
              <p className="text-sm font-medium text-cocoa">No matches for &ldquo;{query}&rdquo;</p>
              <p className="mt-1 text-xs text-cocoa-muted">
                Try an order number (MR-100), cookie flavor, customer name, or page.
              </p>
            </div>
          ) : (
            grouped.map(({ section, entries }) => (
              <div key={section} className="mb-2 last:mb-0">
                <div className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-[0.14em] text-cocoa-muted/70">
                  {section}
                </div>
                <div className="space-y-0.5">
                  {entries.map(({ item, index }) => {
                    const Icon = item.icon;
                    const active = index === activeIndex;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        data-palette-index={index}
                        onMouseEnter={() => setActiveIndex(index)}
                        onClick={() => executeItem(item)}
                        className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                          active
                            ? "bg-[#DDF1EC]/75 text-palm ring-1 ring-palm/15"
                            : "text-cocoa hover:bg-sand-100/70"
                        }`}
                      >
                        <span
                          className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${item.iconTint}`}
                        >
                          <Icon size={15} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold">{item.label}</span>
                          {item.subtitle && (
                            <span className="block truncate text-xs text-cocoa-muted">
                              {item.subtitle}
                            </span>
                          )}
                        </span>
                        {active && (
                          <CornerDownLeft size={14} className="shrink-0 text-palm/70" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-sand-200/70 bg-sand-50/80 px-4 py-2 text-[11px] text-cocoa-muted">
          <div className="flex items-center gap-3">
            <span>
              <kbd className="rounded border border-sand-200 bg-white px-1.5 py-0.5 font-sans font-semibold text-cocoa">
                ↑↓
              </kbd>{" "}
              Navigate
            </span>
            <span>
              <kbd className="rounded border border-sand-200 bg-white px-1.5 py-0.5 font-sans font-semibold text-cocoa">
                ↵
              </kbd>{" "}
              Open
            </span>
            <span>
              <kbd className="rounded border border-sand-200 bg-white px-1.5 py-0.5 font-sans font-semibold text-cocoa">
                Esc
              </kbd>{" "}
              Close
            </span>
          </div>
          <span className="font-medium text-palm/80">Muy Rico Quick Jump</span>
        </div>
      </div>
    </div>
  );
}
