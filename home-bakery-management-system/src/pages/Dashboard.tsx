import { useEffect, useMemo, useState } from "react";
import {
  DollarSign,
  ClipboardList,
  PackageX,
  TrendingUp,
  ArrowUpRight,
  MessageSquareQuote,
  MessageCircle,
  FileText,
  Wallet,
  CalendarClock,
  CheckCircle2,
  AlertCircle,
  Store,
  Flame,
  Printer,
  ChefHat,
  Plus,
  Tag,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useStore } from "../context/StoreContext";
import StatCard from "../components/ui/StatCard";
import DashboardUpcomingWidget from "../components/DashboardUpcomingWidget";
import InventoryLowStockWidget from "../components/InventoryLowStockWidget";
import Badge from "../components/ui/Badge";
import ProductIcon from "../components/ProductIcon";
import { formatCurrency, formatDate, PAYMENT_METHOD_COLORS, PAYMENT_METHOD_LABELS, dueTier, urgencyRank, DUE_TIER_LABELS } from "../utils/format";
import { fetchMarketSales } from "../utils/api";
import { formatCents, localDateYmd } from "../utils/marketPos";
import { computeBakeDemand } from "../utils/bakePrep";
import { formatFlavorSelections } from "../utils/weeklyDrop";
import { useToast } from "../components/ui/Toast";
import type { MarketDaySummary, OrderStatus } from "../types";
import type { OrderInitialFilter } from "./Orders";
import type { Page } from "../App";
import muyRicoLogo from "../assets/muy_rico_logo_transparent.webp";

function nextStageAction(status: OrderStatus): {
  nextStatus: OrderStatus;
  label: string;
  cls: string;
} | null {
  if (status === "pending") {
    return {
      nextStatus: "in-progress",
      label: "Start Baking",
      cls: "bg-[#F8F0D3] text-palm hover:bg-[#efe3b6] border border-[#b6862c]/30",
    };
  }
  if (status === "in-progress") {
    return {
      nextStatus: "ready",
      label: "Mark Ready",
      cls: "bg-[#DDF1EC] text-palm hover:bg-[#c8e7df] border border-palm/20",
    };
  }
  if (status === "ready") {
    return {
      nextStatus: "completed",
      label: "Complete",
      cls: "bg-palm text-white hover:bg-palm-light border border-palm",
    };
  }
  return null;
}

export default function Dashboard({
  setPage,
  onOpenOrdersWithFilter,
  onNewOrder,
  onOpenLabels,
  newPrintRequests = 0,
  newSupportMessages = 0,
}: {
  setPage: (p: Page) => void;
  onOpenOrdersWithFilter?: (filter: OrderInitialFilter) => void;
  onNewOrder?: () => void;
  onOpenLabels?: () => void;
  newPrintRequests?: number;
  newSupportMessages?: number;
}) {
  const { orders, inventory, payments, products, loading, quotes, invoices, apiUpdateOrder } = useStore();
  const toast = useToast();
  const [marketSummary, setMarketSummary] = useState<MarketDaySummary | null>(null);
  const [revenueRange, setRevenueRange] = useState<7 | 14 | 30>(7);
  const [advancingId, setAdvancingId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetchMarketSales({ date: localDateYmd(), include_test: false })
      .then((res) => {
        if (active && res?.summary) setMarketSummary(res.summary);
      })
      .catch(() => {
        // Offline or local DB without market sales fails silently
      });
    return () => {
      active = false;
    };
  }, []);

  const stats = useMemo(() => {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfPrevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const monthPayments = payments.filter((p) => new Date(p.date) >= startOfMonth);
    const prevMonthPayments = payments.filter((p) => {
      const d = new Date(p.date);
      return d >= startOfPrevMonth && d < startOfMonth;
    });
    const revenueMonth = monthPayments.reduce((s, p) => s + p.amount, 0);
    const revenuePrevMonth = prevMonthPayments.reduce((s, p) => s + p.amount, 0);
    const bookedMonth = orders
      .filter((o) => new Date(o.createdAt) >= startOfMonth)
      .reduce((s, o) => s + o.total, 0);
    const pendingOrders = orders.filter((o) => o.status === "pending" || o.status === "in-progress");
    const lowStock = inventory.filter((i) => i.quantity <= i.reorderLevel);
    const lowStockCritical = lowStock.filter((i) => i.quantity <= 0).length;
    const avgOrder = orders.length ? orders.reduce((s, o) => s + o.total, 0) / orders.length : 0;
    const pendingQuotes = quotes.filter((q) => q.status === "new").length;
    const outstandingInvoices = invoices.filter((i) => i.status === "sent").length;
    const active = orders.filter((o) => o.status !== "completed" && o.status !== "cancelled");
    const awaitingPayment = active.filter((o) => o.paymentStatus === "unpaid" || o.paymentStatus === "partial");
    const owedTotal = awaitingPayment.reduce((sum, o) => {
      const paid = payments.filter((p) => p.orderId === o.id).reduce((s, p) => s + p.amount, 0);
      return sum + Math.max(0, o.total - paid);
    }, 0);
    const dueToday = active.filter((o) => dueTier(o.dueDate, o.status) === "today").length;
    const due48h = active.filter((o) => {
      const t = dueTier(o.dueDate, o.status);
      return t === "overdue" || t === "today" || t === "tomorrow";
    }).length;
    const pctDelta = revenuePrevMonth > 0 ? ((revenueMonth - revenuePrevMonth) / revenuePrevMonth) * 100 : 0;
    return {
      revenueMonth,
      revenuePrevMonth,
      pctDelta,
      bookedMonth,
      pendingOrders,
      lowStock,
      lowStockCritical,
      avgOrder,
      pendingQuotes,
      outstandingInvoices,
      awaitingPayment: awaitingPayment.length,
      owedTotal,
      dueToday,
      due48h,
    };
  }, [orders, inventory, payments, quotes, invoices]);

  const paymentBreakdown = useMemo(() => {
    const map: Record<string, number> = {};
    payments.forEach((p) => {
      map[p.method] = (map[p.method] || 0) + p.amount;
    });
    return Object.entries(map).map(([method, value]) => ({
      name: PAYMENT_METHOD_LABELS[method] || method,
      value,
      method,
    }));
  }, [payments]);

  const collectedTotal = paymentBreakdown.reduce((s, p) => s + p.value, 0);

  const bakeDemand = useMemo(() => computeBakeDemand(orders, products), [orders, products]);
  const totalBakePieces = useMemo(
    () => bakeDemand.reduce((s, d) => s + d.qtyOrdered, 0),
    [bakeDemand],
  );
  const bakeFlavorsCount = bakeDemand.length;

  const todayOnlineRevenue = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return payments.reduce((sum, p) => {
      const d = new Date(p.date);
      d.setHours(0, 0, 0, 0);
      return d.getTime() === today.getTime() ? sum + p.amount : sum;
    }, 0);
  }, [payments]);

  const todayCombinedRevenue = todayOnlineRevenue + ((marketSummary?.grossTotalCents || 0) / 100);

  const revenueSeries = useMemo(() => {
    const days: { key: string; label: string; date: Date; revenue: number; isToday: boolean }[] = [];
    for (let i = revenueRange - 1; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      d.setHours(0, 0, 0, 0);
      const label =
        revenueRange === 7
          ? d.toLocaleDateString("en-US", { weekday: "short" })
          : `${d.getMonth() + 1}/${d.getDate()}`;
      days.push({
        key: `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`,
        label,
        date: d,
        revenue: 0,
        isToday: i === 0,
      });
    }
    payments.forEach((p) => {
      const d = new Date(p.date);
      d.setHours(0, 0, 0, 0);
      const bucket = days.find((day) => day.date.getTime() === d.getTime());
      if (bucket) bucket.revenue += p.amount;
    });
    return days;
  }, [payments, revenueRange]);

  const revenueSpark = useMemo(() => revenueSeries.slice(-7).map((d) => d.revenue), [revenueSeries]);

  const revenuePeriodTotal = useMemo(
    () => revenueSeries.reduce((s, d) => s + d.revenue, 0),
    [revenueSeries],
  );

  const revenueAvg = useMemo(
    () => revenuePeriodTotal / Math.max(1, revenueSeries.length || 1),
    [revenuePeriodTotal, revenueSeries.length],
  );

  const handleAdvanceOrder = async (orderId: string, orderNumber: string, nextStatus: OrderStatus, label: string) => {
    if (!apiUpdateOrder || advancingId === orderId) return;
    setAdvancingId(orderId);
    try {
      await apiUpdateOrder(Number(orderId), { status: nextStatus });
      toast.success(`${orderNumber}: ${label}`);
    } catch {
      toast.error(`Could not update ${orderNumber}. Please try again.`);
    } finally {
      setAdvancingId(null);
    }
  };

  const bestSellers = useMemo(() => {
    const counts: Record<string, number> = {};
    orders.forEach((o) => o.items.forEach((i) => (counts[i.productId] = (counts[i.productId] || 0) + i.qty)));
    return Object.entries(counts)
      .map(([id, qty]) => ({ product: products.find((p) => p.id === id), qty }))
      .filter((x) => x.product)
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 4);
  }, [orders, products]);

  const maxQty = Math.max(...bestSellers.map((b) => b.qty), 1);

  const attentionOrders = useMemo(() => {
    return [...orders]
      .filter((o) => o.status !== "completed" && o.status !== "cancelled")
      .sort((a, b) => urgencyRank(a) - urgencyRank(b))
      .slice(0, 6);
  }, [orders]);

  const nowHour = new Date().getHours();
  const greeting = nowHour < 12 ? "Buenos días" : nowHour < 19 ? "Buenas tardes" : "Buenas noches";
  const todayLabel = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="h-32 animate-pulse rounded-xl bg-sand-200/50" />
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-2xl border border-sand-200 bg-white" />
          ))}
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <div className="h-72 animate-pulse rounded-xl border border-sand-200 bg-white lg:col-span-2" />
          <div className="h-72 animate-pulse rounded-xl border border-sand-200 bg-white" />
        </div>
        <div className="h-36 animate-pulse rounded-xl border border-sand-200 bg-white" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Welcome banner — Tropical Pastel Deep Palm command header */}
      <div
        className="relative overflow-hidden rounded-2xl border border-[#b6862c]/35 bg-palm p-6 shadow-lg"
        style={{
          background: "linear-gradient(135deg, #153a2b 0%, #1f523d 55%, #153a2b 100%)",
        }}
      >
        {/* Subtle Tropical Pastel ambient glows */}
        <div
          className="pointer-events-none absolute -right-16 -top-16 h-48 w-48 rounded-full opacity-20 blur-3xl"
          style={{ backgroundColor: "#FFE3E8" }}
        />
        <div
          className="pointer-events-none absolute -bottom-20 left-10 h-44 w-44 rounded-full opacity-20 blur-3xl"
          style={{ backgroundColor: "#DDF1EC" }}
        />
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.04]"
          style={{
            backgroundImage: "radial-gradient(circle, #faf5ef 1px, transparent 1px)",
            backgroundSize: "24px 24px",
          }}
        />
        <div className="relative flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-center gap-4">
            <div
              className="flex shrink-0 items-center justify-center rounded-xl border border-[#b6862c]/45 px-3 py-2 shadow-md"
              style={{ background: "linear-gradient(135deg, #DDF1EC 0%, #FFFDF8 55%, #FFE3E8 100%)" }}
            >
              <img src={muyRicoLogo} alt="Muy Rico" className="h-11 w-auto max-w-[140px] object-contain" />
            </div>
            <div>
              <p className="text-sm font-medium text-sand-50/80">{greeting} · {todayLabel}</p>
              <h2 className="mt-0.5 font-serif text-2xl font-semibold text-sand-50">Here's how your bakery is doing</h2>
              <p className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-sand-50/85">
                <span className="flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-coral" />
                  {stats.pendingOrders.length} orders need attention · {stats.lowStock.length} items low on stock
                </span>
                <span className="rounded-full bg-[#DDF1EC]/20 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[#DDF1EC] ring-1 ring-inset ring-[#DDF1EC]/30">
                  Today: {formatCurrency(todayCombinedRevenue)}
                </span>
                <span className="rounded-full bg-sand-50/15 px-2.5 py-0.5 text-xs tabular-nums text-sand-50/90 ring-1 ring-inset ring-sand-50/20">
                  Booked this month: {formatCurrency(stats.bookedMonth)}
                </span>
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-center">
            <button
              type="button"
              onClick={() => (onNewOrder ? onNewOrder() : setPage("orders"))}
              className="flex items-center gap-1.5 rounded-xl bg-[#FFE3E8] px-3.5 py-2 text-sm font-semibold text-palm shadow-sm transition hover:bg-white"
            >
              <Plus size={15} /> Add Order
            </button>
            <button
              onClick={() => setPage("market")}
              className="flex items-center gap-1.5 rounded-xl bg-coral px-4 py-2 text-sm font-semibold text-white shadow-sm transition hover:opacity-95"
            >
              <Store size={16} /> Open Market POS
            </button>
            <button
              onClick={() => setPage("weekly")}
              className="flex items-center gap-1.5 rounded-xl bg-sand-50/15 px-4 py-2 text-sm font-semibold text-sand-50 ring-1 ring-inset ring-sand-50/30 shadow-sm transition hover:bg-sand-50/25"
            >
              <Flame size={16} /> Weekly Sale
            </button>
            <button
              onClick={() => setPage("coqui_prints")}
              className="flex items-center gap-1.5 rounded-xl bg-sand-50/15 px-4 py-2 text-sm font-semibold text-sand-50 ring-1 ring-inset ring-sand-50/30 shadow-sm transition hover:bg-sand-50/25"
            >
              <Printer size={16} /> Coquí Prints
              {newPrintRequests > 0 && (
                <span className="rounded-full bg-coral px-1.5 py-0.5 text-[10px] font-bold text-white">
                  {newPrintRequests}
                </span>
              )}
            </button>
            <button
              onClick={() => setPage("orders")}
              className="flex items-center gap-1.5 rounded-xl bg-sand-50 px-4 py-2 text-sm font-semibold text-palm shadow-sm transition hover:bg-sand-100"
            >
              View Orders <ArrowUpRight size={16} />
            </button>
          </div>
        </div>
      </div>

      {/* POS Quick Actions Smart Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <QuickActionTile
          icon={Plus}
          iconCls="bg-[#FFE3E8] text-palm"
          label="New Order"
          subtitle="Manual or phone"
          onClick={() => (onNewOrder ? onNewOrder() : setPage("orders"))}
        />
        <QuickActionTile
          icon={ChefHat}
          iconCls="bg-[#F8F0D3] text-palm"
          label="Bake & Prep"
          subtitle={
            totalBakePieces > 0
              ? `${totalBakePieces} pcs · ${bakeFlavorsCount} item${bakeFlavorsCount === 1 ? "" : "s"}`
              : "No active bakes"
          }
          badge={totalBakePieces > 0 ? totalBakePieces : undefined}
          onClick={() =>
            onOpenOrdersWithFilter
              ? onOpenOrdersWithFilter({ view: "prep" })
              : setPage("orders")
          }
        />
        <QuickActionTile
          icon={Store}
          iconCls="bg-[#DDF1EC] text-palm"
          label="Market POS"
          subtitle={
            marketSummary?.saleCount
              ? `${marketSummary.saleCount} sale${marketSummary.saleCount === 1 ? "" : "s"} today`
              : "Walk-in register"
          }
          onClick={() => setPage("market")}
        />
        <QuickActionTile
          icon={Flame}
          iconCls="bg-[#EAF6F2] text-palm"
          label="Weekly Drop"
          subtitle="Menu & pickup waves"
          onClick={() => setPage("weekly")}
        />
        <QuickActionTile
          icon={MessageCircle}
          iconCls="bg-[#EDE4F8] text-palm"
          label="Messages"
          subtitle={newSupportMessages > 0 ? `${newSupportMessages} waiting` : "Inbox clear"}
          badge={newSupportMessages > 0 ? newSupportMessages : undefined}
          onClick={() => setPage("messages")}
        />
        <QuickActionTile
          icon={Tag}
          iconCls="bg-[#F8F0D3] text-palm"
          label="Label Studio"
          subtitle="Print thermal labels"
          onClick={() => (onOpenLabels ? onOpenLabels() : setPage("labels"))}
        />
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard
          label="Revenue this month"
          value={formatCurrency(stats.revenueMonth)}
          icon={DollarSign}
          tone="mid-green"
          trend={{ pctDelta: stats.pctDelta, spark: revenueSpark }}
          onClick={() => setPage("payments")}
        />
        <StatCard
          label="Awaiting payment"
          value={formatCurrency(stats.owedTotal)}
          sub={`${stats.awaitingPayment} order${stats.awaitingPayment === 1 ? "" : "s"}`}
          icon={Wallet}
          tone="coral"
          onClick={() =>
            onOpenOrdersWithFilter
              ? onOpenOrdersWithFilter({ payment: "unpaid_partial" })
              : setPage("orders")
          }
        />
        <StatCard
          label="Due next 48h"
          value={String(stats.due48h)}
          sub={`${stats.dueToday} today`}
          icon={CalendarClock}
          tone="palm"
          onClick={() => setPage("calendar")}
        />
        <StatCard
          label="Orders in progress"
          value={String(stats.pendingOrders.length)}
          icon={ClipboardList}
          tone="palm"
          onClick={() =>
            onOpenOrdersWithFilter
              ? onOpenOrdersWithFilter({ status: "active" })
              : setPage("orders")
          }
        />
      </div>

      {/* Also tracking */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-sand-200 bg-white px-5 py-3 shadow-sm">
        <span className="text-[11px] font-semibold uppercase tracking-wider text-cocoa-muted/70">Also tracking</span>
        <MiniStat icon={TrendingUp} tone="text-coral" label="Avg order" value={formatCurrency(stats.avgOrder)} onClick={() => setPage("orders")} />
        <MiniStat icon={PackageX} tone="text-hibiscus" label={`Low stock${stats.lowStockCritical ? ` · ${stats.lowStockCritical} critical` : ""}`} value={String(stats.lowStock.length)} onClick={() => setPage("inventory")} />
        <MiniStat icon={MessageCircle} tone="text-coral" label="Messages waiting" value={String(newSupportMessages)} onClick={() => setPage("messages")} />
        <MiniStat icon={MessageSquareQuote} tone="text-coral" label="Quotes pending" value={String(stats.pendingQuotes)} onClick={() => setPage("quotes")} />
        <MiniStat icon={FileText} tone="text-coral" label="Invoices outstanding" value={String(stats.outstandingInvoices)} onClick={() => setPage("invoices")} />
      </div>

      {/* Market Day Booth & Coquí Prints Launchpads */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <div className="rounded-xl border border-sand-200 bg-white px-5 py-4 shadow-sm">
          {marketSummary && marketSummary.saleCount > 0 ? (
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-palm/10 text-palm">
                  <Store size={19} />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-serif text-base font-semibold text-cocoa">
                      Market Day Today
                    </span>
                    <span className="rounded-full bg-mid-green-light/20 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-palm">
                      {formatCents(marketSummary.grossTotalCents)} · {marketSummary.saleCount} sale{marketSummary.saleCount === 1 ? "" : "s"}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-cocoa-muted tabular-nums">
                    <span>🥐 Bakery: <strong className="text-cocoa">{formatCents(marketSummary.bakerySubtotalCents)}</strong></span>
                    <span>🖨️ 3D Prints: <strong className="text-cocoa">{formatCents(marketSummary.printsSubtotalCents)}</strong></span>
                    {marketSummary.taxCents > 0 && (
                      <span>MI Tax: <strong className="text-cocoa">{formatCents(marketSummary.taxCents)}</strong></span>
                    )}
                  </div>
                </div>
              </div>
              <button
                onClick={() => setPage("market")}
                className="btn-primary shrink-0 self-start sm:self-center"
              >
                Open Register <ArrowUpRight size={15} />
              </button>
            </div>
          ) : (
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-palm/10 text-palm">
                  <Store size={19} />
                </div>
                <div>
                  <p className="font-serif text-base font-semibold text-cocoa">Market Day Booth</p>
                  <p className="text-xs text-cocoa-muted">
                    Ready for walk-ins? Ring up bakery items &amp; 3D prints with WisePOS E, Cash, or Venmo.
                  </p>
                </div>
              </div>
              <button
                onClick={() => setPage("market")}
                className="btn-secondary shrink-0 self-start font-semibold text-palm sm:self-center"
              >
                Open Market POS <ArrowUpRight size={15} />
              </button>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-sand-200 bg-white px-5 py-4 shadow-sm">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-palm/10 text-palm">
                <Printer size={19} />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-serif text-base font-semibold text-cocoa">Coquí Prints Studio</p>
                  {newPrintRequests > 0 && (
                    <span className="rounded-full bg-coral px-2 py-0.5 text-[11px] font-bold text-white">
                      {newPrintRequests} new request{newPrintRequests === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                <p className="text-xs text-cocoa-muted">
                  Manage your 3D flexi catalog, custom print &amp; cake topper requests, stock, and 3D profit.
                </p>
              </div>
            </div>
            <button
              onClick={() => setPage("coqui_prints")}
              className="btn-secondary shrink-0 self-start font-semibold text-palm sm:self-center"
            >
              Open Studio <ArrowUpRight size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Charts row */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-2xl border border-sand-200/90 bg-white/95 p-5 shadow-[0_6px_22px_-14px_rgba(21,58,43,0.14)] lg:col-span-2">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-serif text-base font-semibold text-cocoa">
                Revenue collected — last {revenueRange} days
              </h3>
              <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-cocoa-muted">
                <span>
                  <span className="font-semibold tabular-nums text-cocoa">{formatCurrency(revenuePeriodTotal)}</span> in period
                </span>
                <span className="rounded-full bg-[#DDF1EC]/75 px-2 py-0.5 font-semibold tabular-nums text-palm">
                  Today: {formatCurrency(todayCombinedRevenue)}
                </span>
              </p>
            </div>
            <div className="inline-flex rounded-xl border border-sand-200 bg-sand-50 p-0.5" role="group" aria-label="Revenue timeframe">
              {([7, 14, 30] as const).map((days) => (
                <button
                  key={days}
                  type="button"
                  aria-pressed={revenueRange === days}
                  onClick={() => setRevenueRange(days)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                    revenueRange === days
                      ? "bg-palm text-white shadow-sm"
                      : "text-cocoa-muted hover:text-cocoa"
                  }`}
                >
                  {days}D
                </button>
              ))}
            </div>
          </div>
          <ResponsiveContainer width="100%" height={220}>
            <BarChart data={revenueSeries}>
              <CartesianGrid vertical={false} stroke="#efe7d8" />
              <XAxis
                dataKey="label"
                tick={{ fontSize: revenueRange === 30 ? 10 : 12, fill: "#5a7066" }}
                axisLine={false}
                tickLine={false}
                interval={revenueRange === 30 ? 3 : revenueRange === 14 ? 1 : 0}
              />
              <YAxis tick={{ fontSize: 12, fill: "#5a7066" }} axisLine={false} tickLine={false} width={44} tickFormatter={(v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}k` : `$${v}`)} />
              <Tooltip
                formatter={(v) => formatCurrency(Number(v))}
                contentStyle={{ borderRadius: 12, border: "1px solid #e4d7c5", fontSize: 13, backgroundColor: "#fffdf8" }}
              />
              <ReferenceLine
                y={revenueAvg}
                stroke="#b6862c"
                strokeDasharray="4 4"
                strokeLinecap="round"
                label={{ value: "avg", position: "right", fill: "#b6862c", fontSize: 10 }}
              />
              <Bar dataKey="revenue" radius={[6, 6, 0, 0]}>
                {revenueSeries.map((d) => (
                  <Cell key={d.key} fill={d.isToday ? "#153a2b" : "#89ccb9"} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>

        <div className="rounded-xl border border-sand-200 bg-white p-5 shadow-sm">
          <h3 className="mb-4 font-serif text-base font-semibold text-cocoa">Payment methods</h3>
          {paymentBreakdown.length === 0 ? (
            <p className="py-10 text-center text-sm text-cocoa-muted">No payments recorded yet.</p>
          ) : (
            <div className="relative">
              <ResponsiveContainer width="100%" height={200}>
                <PieChart>
                  <Pie data={paymentBreakdown} dataKey="value" nameKey="name" innerRadius={45} outerRadius={75} paddingAngle={3}>
                    {paymentBreakdown.map((entry) => (
                      <Cell key={entry.method} fill={PAYMENT_METHOD_COLORS[entry.method]} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(v) => formatCurrency(Number(v))} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-[10px] font-semibold uppercase tracking-wider text-cocoa-muted/70">Collected</span>
                <span className="font-serif text-xl font-semibold tabular-nums text-cocoa">{formatCurrency(collectedTotal)}</span>
              </div>
            </div>
          )}
          <div className="mt-2 space-y-1.5">
            {paymentBreakdown.map((p) => (
              <div key={p.method} className="flex items-center justify-between gap-2 text-xs">
                <span className="flex items-center gap-1.5 text-cocoa-muted">
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ backgroundColor: PAYMENT_METHOD_COLORS[p.method] }}
                  />
                  {p.name}
                </span>
                <span className="font-medium tabular-nums text-cocoa">{formatCurrency(p.value)}</span>
                {collectedTotal > 0 && <span className="w-8 text-right text-cocoa-muted/70">{Math.round((p.value / collectedTotal) * 100)}%</span>}
              </div>
            ))}
          </div>
        </div>
      </div>

      <DashboardUpcomingWidget
        onOpenCalendar={() => setPage("calendar")}
        onOpenDate={(iso) => {
          window.location.hash = `calendar/${iso}`;
          setPage("calendar");
        }}
      />

      {/* Recent orders + Best sellers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="rounded-xl border border-sand-200 bg-white shadow-sm lg:col-span-2">
          <div className="flex items-center justify-between border-b border-sand-100 px-5 py-4">
            <h3 className="font-serif text-base font-semibold text-cocoa">Orders needing attention</h3>
            <button onClick={() => setPage("orders")} className="text-xs font-medium text-coral hover:underline">
              View all
            </button>
          </div>
          {attentionOrders.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 px-5 py-10 text-center">
              <p className="text-sm text-cocoa-muted">All caught up — no orders need attention.</p>
              <button onClick={() => setPage("orders")} className="text-xs font-medium text-coral hover:underline">
                View all orders →
              </button>
            </div>
          ) : (
            <div className="divide-y divide-sand-100">
              {attentionOrders.map((o) => {
                const tier = dueTier(o.dueDate, o.status);
                const next = nextStageAction(o.status);
                const chips = o.items.slice(0, 2).map((it) => {
                  const fl = formatFlavorSelections(it.flavors, "en");
                  return fl ? `${it.qty}× ${it.name} (${fl})` : `${it.qty}× ${it.name}`;
                });
                const extraItems = Math.max(0, o.items.length - chips.length);
                return (
                  <div
                    key={o.id}
                    className="flex flex-col justify-between gap-3 px-5 py-3.5 transition hover:bg-[#DDF1EC]/18 sm:flex-row sm:items-center"
                  >
                    <button
                      type="button"
                      onClick={() =>
                        onOpenOrdersWithFilter
                          ? onOpenOrdersWithFilter({ orderId: o.id })
                          : setPage("orders")
                      }
                      className="min-w-0 flex-1 cursor-pointer text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-palm/35 focus-visible:ring-offset-2 rounded-lg"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="truncate text-sm font-semibold text-cocoa">
                          {o.orderNumber} · {o.customerName}
                        </p>
                        <span className="rounded-full bg-sand-100 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-cocoa-muted">
                          {o.status}
                        </span>
                        {tier === "overdue" || tier === "today" || tier === "tomorrow" || tier === "this-week" ? (
                          <Badge tone={tier}>
                            {tier === "this-week" ? formatDate(o.dueDate) : DUE_TIER_LABELS[tier]}
                          </Badge>
                        ) : null}
                      </div>
                      <p className="mt-0.5 text-xs text-cocoa-muted">
                        {formatDate(o.createdAt)} · {o.items.length} item{o.items.length === 1 ? "" : "s"}
                      </p>
                      {chips.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          {chips.map((label, idx) => (
                            <span
                              key={`${o.id}-chip-${idx}`}
                              className="max-w-full truncate rounded-full bg-[#DDF1EC]/65 px-2.5 py-0.5 text-[11px] font-medium text-palm"
                            >
                              {label}
                            </span>
                          ))}
                          {extraItems > 0 && (
                            <span className="rounded-full bg-sand-100 px-2 py-0.5 text-[11px] font-medium text-cocoa-muted">
                              +{extraItems} more
                            </span>
                          )}
                        </div>
                      )}
                    </button>
                    <div className="flex shrink-0 items-center justify-end gap-2.5">
                      {o.paymentStatus === "paid" ? (
                        <span title="Paid in full" className="flex text-mid-green"><CheckCircle2 size={14} /></span>
                      ) : o.paymentStatus === "partial" ? (
                        <span title="Partial payment" className="flex text-coral"><Wallet size={14} /></span>
                      ) : (
                        <span title="Payment outstanding" className="flex text-hibiscus"><AlertCircle size={14} /></span>
                      )}
                      <span className="text-sm font-semibold tabular-nums text-cocoa">{formatCurrency(o.total)}</span>
                      {next && typeof apiUpdateOrder === "function" && (
                        <button
                          type="button"
                          disabled={advancingId === o.id}
                          onClick={() => handleAdvanceOrder(o.id, o.orderNumber, next.nextStatus, next.label)}
                          className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition disabled:opacity-50 ${next.cls}`}
                        >
                          {advancingId === o.id ? "Saving…" : next.label}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-sand-200 bg-white shadow-sm">
          <div className="border-b border-sand-100 px-5 py-4">
            <h3 className="font-serif text-base font-semibold text-cocoa">Best sellers</h3>
          </div>
          <div className="divide-y divide-sand-100">
            {bestSellers.map(({ product, qty }) => (
              <div key={product!.id} className="px-5 py-3">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-2 text-sm text-cocoa">
                    <ProductIcon emoji={product!.emoji} imageUrl={product!.image_url} size={28} /> {product!.name}
                  </span>
                  <span className="text-xs font-semibold tabular-nums text-cocoa-muted">{qty} sold</span>
                </div>
                <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-sand-100">
                  <div className="h-full rounded-full bg-coral/70" style={{ width: `${Math.max(6, Math.round((qty / maxQty) * 100))}%` }} />
                </div>
              </div>
            ))}
            {bestSellers.length === 0 && (
              <div className="flex flex-col items-center justify-center gap-2 px-5 py-8 text-center">
                <p className="text-sm text-cocoa-muted">No sales yet.</p>
                <button onClick={() => setPage("products")} className="text-xs font-medium text-coral hover:underline">
                  Set up your menu →
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      <InventoryLowStockWidget onManageInventory={() => setPage("inventory")} />
    </div>
  );
}

function MiniStat({ icon: Icon, tone, label, value, onClick }: {
  icon: typeof TrendingUp; tone: string; label: string; value: string; onClick: () => void;
}) {
  return (
    <button type="button" onClick={onClick} className="group flex items-center gap-2 text-left transition hover:opacity-80 active:scale-[0.98]">
      <Icon size={14} className={tone} />
      <span className="text-xs text-cocoa-muted">{label}</span>
      <span className="font-serif text-lg font-semibold tabular-nums text-cocoa">{value}</span>
    </button>
  );
}

function QuickActionTile({
  icon: Icon,
  iconCls,
  label,
  subtitle,
  badge,
  onClick,
}: {
  icon: typeof Plus;
  iconCls: string;
  label: string;
  subtitle: string;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group relative flex flex-col items-start gap-2 rounded-2xl border border-sand-200/90 bg-white/95 p-3.5 text-left shadow-[0_4px_16px_-10px_rgba(21,58,43,0.14)] transition hover:-translate-y-0.5 hover:border-[#b6862c]/55 hover:shadow-md active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-palm/40 focus-visible:ring-offset-2"
    >
      <div className="flex w-full items-center justify-between gap-2">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition group-hover:scale-105 ${iconCls}`}>
          <Icon size={18} />
        </span>
        {badge !== undefined && badge > 0 && (
          <span className="rounded-full bg-coral px-2 py-0.5 text-[10px] font-bold tabular-nums text-white shadow-sm">
            {badge}
          </span>
        )}
      </div>
      <div className="min-w-0 w-full">
        <p className="truncate text-sm font-semibold text-cocoa">{label}</p>
        <p className="truncate text-[11px] text-cocoa-muted">{subtitle}</p>
      </div>
    </button>
  );
}
