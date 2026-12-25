import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, CheckCircle2, ChefHat, ChevronDown, ClipboardList, Copy, Printer, RotateCcw, Tag, Trash2, Wallet } from "lucide-react";
import { useStore } from "../context/StoreContext";
import Badge from "../components/ui/Badge";
import ProductIcon from "../components/ProductIcon";
import Modal from "../components/ui/Modal";
import EditOrderModal from "../components/EditOrderModal";
import BakePrepView from "../components/BakePrepView";
import { formatCurrency, formatDate, formatDateTime, PAYMENT_METHOD_LABELS, ONLINE_ONLY, formatPaymentSubMethod, dueTier, urgencyRank, DUE_TIER_LABELS } from "../utils/format";
import { createOrderPayLinkApi, fetchOrders, generateOrderLabels, receiptHtmlUrl, fetchOrder, paidCentsForOrder, remainingBalanceCents, refundOrderApi } from "../utils/api";
import { formatFlavorSelections } from "../utils/weeklyDrop";
import { computeBakeDemand } from "../utils/bakePrep";
import type { ApiOrderEvent, ApiOrderRefund } from "../utils/api";
import type { Order, OrderSource, OrderStatus, PaymentMethod } from "../types";
import type { Page } from "../App";

const STATUS_FLOW: OrderStatus[] = ["pending", "in-progress", "ready", "completed", "cancelled"];

/**
 * The payment row committed but the server omitted the derived status and
 * balance (the order was deleted mid-flight, or a post-commit step failed). The
 * receipt is suppressed in that case: a receipt is a claim that the payment is
 * reconciled, and nothing here can show that.
 */
const UNDETERMINED_PAYMENT =
  "Payment recorded, but its balance could not be confirmed. Check the payment ledger before collecting again.";

// "Could not" is checked alongside "failed" because the payment failures say
// what went wrong in the owner's words, not the word "failed". Matching on
// "failed" alone rendered "Could not confirm the payment." in success green.
const isFailureMsg = (msg: string) => /failed|Could not|could not/.test(msg);

export interface OrderInitialFilter {
  status?: string;
  payment?: string;
  view?: "board" | "prep";
  orderId?: string;
}

export default function Orders({
  search,
  setPage,
  setLabelFilter,
  initialFilter,
  onInitialFilterApplied,
}: {
  search: string;
  setPage: (p: Page) => void;
  setLabelFilter: (filter: string | null) => void;
  initialFilter?: OrderInitialFilter | null;
  onInitialFilterApplied?: () => void;
}) {
  const { orders, products, inventory = [], payments, customers, apiDeductInventory, recordPayment, profile, apiUpdateOrder, apiDeleteOrder, handleRelinkOrder, refreshOrders, refreshPayments, refreshLabelTemplates, receipts, resendReceipt, generateReceipt, handleSendOrderStatement, handleSendOverdueStatements } = useStore();
  const [viewMode, setViewMode] = useState<"board" | "prep">("board");
  const [packedChecks, setPackedChecks] = useState<Record<string, Record<string, boolean>>>(() => {
    try {
      const raw = localStorage.getItem("mr_order_pack_checks_v1");
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });
  const togglePackCheck = (orderId: string, key: string) => {
    setPackedChecks((prev) => {
      const nextOrder = { ...(prev[orderId] || {}), [key]: !prev[orderId]?.[key] };
      const next = { ...prev, [orderId]: nextOrder };
      try { localStorage.setItem("mr_order_pack_checks_v1", JSON.stringify(next)); } catch {}
      return next;
    });
  };
  const totalBakePieces = useMemo(
    () => computeBakeDemand(orders, products).reduce((s, d) => s + d.qtyOrdered, 0),
    [orders, products],
  );
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [payFilter, setPayFilter] = useState<string>("all");

  useEffect(() => {
    if (!initialFilter) return;
    if (initialFilter.status !== undefined) setStatusFilter(initialFilter.status);
    if (initialFilter.payment !== undefined) setPayFilter(initialFilter.payment);
    if (initialFilter.view !== undefined) setViewMode(initialFilter.view);
    if (initialFilter.orderId !== undefined) {
      if (orders.length === 0) return;
      setViewMode("board");
      const found = orders.find((o) => String(o.id) === String(initialFilter.orderId));
      if (found) setSelected(found);
    }
    onInitialFilterApplied?.();
  }, [initialFilter, orders, onInitialFilterApplied]);
  const [selected, setSelected] = useState<Order | null>(null);
  const [payFor, setPayFor] = useState<Order | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>("cash");
  const [payBusy, setPayBusy] = useState(false);
  const [payError, setPayError] = useState("");
  const [markPayFor, setMarkPayFor] = useState<Order | null>(null);
  const [markPayMethod, setMarkPayMethod] = useState<PaymentMethod>("cash");
  const [markPayBusy, setMarkPayBusy] = useState(false);
  // Rendered inside the order modal: the page-level receiptMsg banner sits
  // behind the modal's blurred backdrop, so a failure raised while the modal is
  // open must be shown in the modal to be seen at all.
  const [markPayError, setMarkPayError] = useState("");
  const [editPayFor, setEditPayFor] = useState<Order | null>(null);
  const [editPayMethod, setEditPayMethod] = useState<PaymentMethod>("cash");
  const [editPaySub, setEditPaySub] = useState("");
  const [generatingLabels, setGeneratingLabels] = useState(false);
  const [labelGenResult, setLabelGenResult] = useState<string | null>(null);
  const [relinkOrderId, setRelinkOrderId] = useState<string | null>(null);
  const [relinkSearch, setRelinkSearch] = useState("");
  const [orderEvents, setOrderEvents] = useState<ApiOrderEvent[]>([]);
  const [orderRefunds, setOrderRefunds] = useState<ApiOrderRefund[]>([]);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundMode, setRefundMode] = useState<"full" | "partial">("full");
  const [refundAmountDraft, setRefundAmountDraft] = useState("");
  const [refundReason, setRefundReason] = useState("requested_by_customer");
  const [refundNote, setRefundNote] = useState("");
  const [refundCancelOrder, setRefundCancelOrder] = useState(true);
  const [refundSendEmail, setRefundSendEmail] = useState(true);
  const [refundBusy, setRefundBusy] = useState(false);
  const [refundError, setRefundError] = useState("");
  const [refundMsg, setRefundMsg] = useState("");
  const [stmtBusy, setStmtBusy] = useState(false);
  const [stmtMsg, setStmtMsg] = useState("");
  const [stmtEmailDraft, setStmtEmailDraft] = useState("");
  const [dueEdit, setDueEdit] = useState<string | null>(null);
  const [dueError, setDueError] = useState<string | null>(null);
  const [editOrder, setEditOrder] = useState<Order | null>(null);
  const eventsFetchId = useRef<number | null>(null);

  const lastStatementAt = useMemo(() => {
    const sent = orderEvents.filter((e) => e.event === "statement:sent");
    return sent.length ? sent[sent.length - 1].created_at : null;
  }, [orderEvents]);

  const overdueStatementCandidates = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10);
    return orders.filter((o) => {
      if (o.status === "cancelled") return false;
      if (o.paymentStatus === "paid") return false;
      if (!o.dueDate || o.dueDate >= today) return false;
      if (!o.email) return false;
      const paid = paidCentsForOrder(payments, o.id) / 100;
      return o.total - paid > 0.005;
    });
  }, [orders, payments]);

  const [bulkStmtBusy, setBulkStmtBusy] = useState(false);
  const [bulkStmtMsg, setBulkStmtMsg] = useState("");
  const [awaitingOrders, setAwaitingOrders] = useState<Order[]>([]);
  const [payLinkBusy, setPayLinkBusy] = useState(false);

  useEffect(() => {
    let active = true;
    fetchOrders({ status: "awaiting_payment" })
      .then((rows) => {
        if (!active || !Array.isArray(rows)) return;
        const mapped: Order[] = rows.map((r) => {
          let items: Order["items"] = [];
          try { items = JSON.parse(r.items_json); } catch { /* ignore */ }
          return {
            id: String(r.id),
            orderNumber: `MR-${r.id}`,
            customerId: r.customer_id || null,
            customerName: r.customer_name,
            phone: r.phone || "",
            email: r.email || "",
            language: (r.language === "en" ? "en" : "es") as Order["language"],
            items,
            source: (r.source === "in-person" ? "in-person" : "website") as OrderSource,
            status: (r.status === "done" ? "completed" : r.status) as Order["status"],
            paymentMethod: r.payment_method as Order["paymentMethod"],
            paymentSubMethod: r.payment_sub_method || null,
            paymentStatus: r.payment_status as Order["paymentStatus"],
            subtotal: (r.subtotal_cents ?? r.total_cents) / 100,
            discount: (r.discount_cents ?? 0) / 100,
            total: r.total_cents / 100,
            dueDate: r.pickup_date,
            createdAt: r.created_at,
            notes: r.notes || "",
            inventoryDeducted: Number(r.inventory_deducted) === 1,
            foodColoring: r.food_coloring || null,
            weeklyDropId: r.weekly_drop_id || null,
            fulfillmentType: r.fulfillment_type || null,
            fulfillmentLabel: r.fulfillment_label || null,
            deliveryAddress: r.delivery_address || null,
            deliveryZip: r.delivery_zip || null,
            deliveryZoneName: r.delivery_zone_name || null,
            deliveryFeeCents: r.delivery_fee_cents || 0,
          };
        });
        setAwaitingOrders(mapped);
      })
      .catch(() => {
        if (active) setAwaitingOrders([]);
      });
    return () => { active = false; };
  }, [orders, statusFilter]);

  const filtered = useMemo(() => {
    const baseList = statusFilter === "awaiting_payment" ? awaitingOrders : orders;
    return baseList
      .filter((o) => {
        if (statusFilter === "all") return true;
        if (statusFilter === "active") return o.status === "pending" || o.status === "in-progress";
        return o.status === statusFilter;
      })
      .filter((o) => (sourceFilter === "all" ? true : o.source === sourceFilter))
      .filter((o) => {
        if (payFilter === "all") return true;
        if (payFilter === "unpaid_partial") {
          return o.paymentStatus === "unpaid" || o.paymentStatus === "partial";
        }
        return o.paymentStatus === payFilter;
      })
      .filter((o) =>
        search
          ? o.customerName.toLowerCase().includes(search.toLowerCase()) ||
            o.orderNumber.toLowerCase().includes(search.toLowerCase())
          : true,
      )
      .sort((a, b) => urgencyRank(a) - urgencyRank(b));
  }, [orders, awaitingOrders, statusFilter, sourceFilter, payFilter, search]);

  async function updateStatus(order: Order, status: OrderStatus) {
    try {
      await apiUpdateOrder(Number(order.id), { status });
      if (status === "completed" && !order.inventoryDeducted) {
        await apiDeductInventory(Number(order.id));
      }
    } catch (err) {
      console.error("Failed to update order:", err);
    }
  }

  async function saveDueDate() {
    if (!selected || !dueEdit) return;
    try {
      await apiUpdateOrder(Number(selected.id), { pickup_date: dueEdit });
      setDueError(null);
      await refreshOrders();
      setSelected((prev) => (prev && prev.id === selected.id ? { ...prev, dueDate: dueEdit } : prev));
      setDueEdit(null);
      eventsFetchId.current = Number(selected.id);
      fetchOrder(Number(selected.id)).then((r) => {
        if (eventsFetchId.current !== Number(selected.id)) return;
        setOrderEvents(r.events);
      }).catch(() => {});
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setDueError(
        msg.includes("past")
          ? "Pickup date cannot be in the past."
          : "Could not save the date. Please try again."
      );
      setDueEdit(null);
    }
  }

  async function handleDelete(id: string) {
    if (!window.confirm("Permanently delete this order? This cannot be undone.")) return;
    try {
      await apiDeleteOrder(Number(id));
      setSelected(null);
    } catch (err) {
      console.error("Failed to delete order:", err);
      alert("Failed to delete order. Please try again.");
    }
  }

  const [receiptMsg, setReceiptMsg] = useState("");

  async function confirmPayment() {
    if (!payFor || payBusy) return;
    setPayBusy(true);
    setPayError("");
    const orderId = Number(payFor.id);
    try {
      const outcome = await recordPayment({
        orderId,
        orderNumber: payFor.orderNumber,
        customerName: payFor.customerName,
        amountCents: Math.round(payFor.total * 100),
        method: payMethod,
        replace: true,
      });
      if (!outcome.determined) {
        setPayError(UNDETERMINED_PAYMENT);
        return;
      }
      setPayFor(null);
      setReceiptMsg("");
      try {
        await generateReceipt(orderId);
        setReceiptMsg("Receipt created successfully.");
      } catch (err) {
        console.error("Receipt generation failed:", err);
        setReceiptMsg("Receipt generation failed. Check console for details.");
      }
      await refreshOrders();
    } catch (err) {
      console.error("Failed to record payment:", err);
      setPayError("Could not record the payment. Check your connection and try again.");
    } finally {
      setPayBusy(false);
    }
  }

  const enabledMethods = (Object.keys(profile.acceptedMethods) as PaymentMethod[]).filter(
    (m) => profile.acceptedMethods[m] && !ONLINE_ONLY.includes(m),
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex rounded-xl border border-sand-200 bg-sand-50 p-1">
          <button
            type="button"
            onClick={() => setViewMode("board")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "board" ? "bg-white text-palm shadow-sm" : "text-cocoa-muted hover:text-cocoa"
            }`}
          >
            <ClipboardList size={14} /> Orders &amp; Pack Board
          </button>
          <button
            type="button"
            onClick={() => setViewMode("prep")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              viewMode === "prep" ? "bg-white text-palm shadow-sm" : "text-cocoa-muted hover:text-cocoa"
            }`}
          >
            <ChefHat size={14} /> Cookie Bake &amp; Recipe Prep
            {totalBakePieces > 0 && (
              <span className="rounded-full bg-palm px-1.5 py-0.5 text-[10px] font-bold text-white">
                {totalBakePieces}
              </span>
            )}
          </button>
        </div>
      </div>

      {viewMode === "prep" ? (
        <BakePrepView orders={orders} products={products} inventory={inventory} />
      ) : (
        <>
      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect
          value={statusFilter}
          onChange={setStatusFilter}
          options={["all", "active", ...STATUS_FLOW, "awaiting_payment"]}
          label="Status"
        />
        <FilterSelect
          value={sourceFilter}
          onChange={setSourceFilter}
          options={["all", "website", "in-person"]}
          label="Source"
        />
        <FilterSelect
          value={payFilter}
          onChange={setPayFilter}
          options={["all", "unpaid_partial", "unpaid", "partial", "paid"]}
          label="Payment"
        />
        <span className="ml-auto text-sm text-cocoa-muted">{filtered.length} orders</span>
      </div>

      {receiptMsg && (
        <div className={`rounded-xl p-3 text-sm ${isFailureMsg(receiptMsg) ? "bg-hibiscus-light/10 text-hibiscus" : "bg-mid-green-light/10 text-mid-green"}`}>
          {receiptMsg}
          <button onClick={() => setReceiptMsg("")} className="ml-2 text-xs underline">Dismiss</button>
        </div>
      )}

      {(() => {
        const active = orders.filter((o) => o.status !== "completed" && o.status !== "cancelled");
        const overdue = active.filter((o) => dueTier(o.dueDate, o.status) === "overdue").length;
        const today = active.filter((o) => dueTier(o.dueDate, o.status) === "today").length;
        const unpaid = active.filter((o) => o.paymentStatus === "unpaid").length;
        const stuck = awaitingOrders.length;
        if (!overdue && !today && !unpaid && !stuck && overdueStatementCandidates.length === 0) return null;
        return (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-cocoa-muted">Needs attention:</span>
            {stuck > 0 && (
              <button
                onClick={() => { setStatusFilter("awaiting_payment"); setPayFilter("all"); }}
                className="rounded-full bg-amber-100 px-2.5 py-1 font-semibold text-amber-900 ring-1 ring-inset ring-amber-300 transition hover:bg-amber-200"
              >
                {stuck} Stuck in Checkout
              </button>
            )}
            {overdue > 0 && (
              <button
                onClick={() => setStatusFilter("all")}
                className="rounded-full bg-hibiscus/10 px-2.5 py-1 font-semibold text-hibiscus ring-1 ring-inset ring-hibiscus/30 transition hover:bg-hibiscus/20"
              >
                {overdue} Overdue
              </button>
            )}
            {unpaid > 0 && (
              <button
                // "Unpaid" is a PAYMENT status, not an order status — filtering
                // on status 'awaiting_payment' here matched nothing and left the
                // table empty next to a "1 Unpaid" badge.
                onClick={() => { setStatusFilter("all"); setPayFilter("unpaid"); }}
                className="rounded-full bg-coral-light/30 px-2.5 py-1 font-semibold text-coral ring-1 ring-inset ring-coral/30 transition hover:bg-coral-light/40"
              >
                {unpaid} Unpaid
              </button>
            )}
            {today > 0 && (
              <button
                onClick={() => setStatusFilter("all")}
                className="rounded-full bg-coral-light/20 px-2.5 py-1 font-semibold text-coral ring-1 ring-inset ring-coral/20 transition hover:bg-coral-light/30"
              >
                {today} Due Today
              </button>
            )}
            {overdueStatementCandidates.length > 0 && (
              <button
                disabled={bulkStmtBusy}
                onClick={async () => {
                  const total = overdueStatementCandidates.reduce((s, o) => {
                    const paid = paidCentsForOrder(payments, o.id) / 100;
                    return s + Math.max(0, o.total - paid);
                  }, 0);
                  if (!window.confirm(`Send balance statements to ${overdueStatementCandidates.length} overdue order(s) (${formatCurrency(total)} owed)?`)) return;
                  setBulkStmtBusy(true);
                  setBulkStmtMsg("");
                  try {
                    const r = await handleSendOverdueStatements();
                    const skipped = Object.entries(r.skipped || {})
                      .filter(([k, v]) => v > 0 && k !== "cancelled")
                      .map(([k, v]) => `${v} ${k}`)
                      .join(", ");
                    setBulkStmtMsg(`Sent ${r.sent} · Failed ${r.failed}${skipped ? ` · Skipped: ${skipped}` : ""}`);
                  } catch (err: any) {
                    setBulkStmtMsg(err?.message || "Could not send statements.");
                  } finally {
                    setBulkStmtBusy(false);
                  }
                }}
                className="rounded-full bg-coral px-2.5 py-1 font-semibold text-white ring-1 ring-inset ring-coral transition hover:opacity-90 disabled:opacity-60"
              >
                {bulkStmtBusy ? "Sending…" : `Remind all overdue (${overdueStatementCandidates.length})`}
              </button>
            )}
          </div>
        );
      })()}
      {bulkStmtMsg && (
        <div className="w-full text-xs text-cocoa-muted">{bulkStmtMsg}</div>
      )}

      <div className="overflow-hidden rounded-xl border border-sand-200 bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="border-b border-sand-100 bg-sand-50 text-left text-xs uppercase tracking-wide text-cocoa-muted">
                <th className="px-4 py-3">Order</th>
                <th className="px-4 py-3">Customer</th>
                <th className="px-4 py-3">Items &amp; Flavors</th>
                <th className="px-4 py-3">Source</th>
                <th className="px-4 py-3">Due</th>
                <th className="px-4 py-3">Payment</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-sand-100">
              {filtered.map((o) => {
                const tier = dueTier(o.dueDate, o.status);
                const borderColor =
                  tier === "overdue" ? "#c0573a" :
                  tier === "today" ? "#f7a8a4" :
                  tier === "tomorrow" ? "#fad9d4" :
                  "transparent";
                return (
                <tr key={o.id} className="cursor-pointer hover:bg-sand-50" style={{ borderLeft: `3px solid ${borderColor}` }} onClick={() => { setSelected(o); setLabelGenResult(null); setDueEdit(null); setDueError(null); setMarkPayError(""); setStmtMsg(""); setStmtEmailDraft(""); setRefundOpen(false); setRefundError(""); setRefundMsg(""); setOrderEvents([]); setOrderRefunds([]); eventsFetchId.current = Number(o.id); fetchOrder(Number(o.id)).then((r) => { if (eventsFetchId.current !== Number(o.id)) return; setOrderEvents(r.events); setOrderRefunds(r.refunds || []); }).catch(() => {}); }}>
                  <td className="px-4 py-3 font-medium text-cocoa">{o.orderNumber}</td>
                  <td className="px-4 py-3 text-cocoa-muted">
                    {o.customerName}
                    {o.email && <span className="block text-[10px] text-cocoa-muted/70">{o.email}</span>}
                  </td>
                  <td className="px-4 py-3 max-w-xs">
                    <div className="space-y-1">
                      {o.items.map((it, idx) => {
                        const flText = formatFlavorSelections(it.flavors, "en");
                        return (
                          <div key={`${o.id}-it-${idx}`} className="text-xs leading-snug">
                            <span className="font-semibold text-cocoa">
                              {it.qty}× {it.name}
                            </span>
                            {flText && (
                              <div className="mt-0.5 flex flex-wrap gap-1">
                                {(it.flavors || []).filter((f) => f.qty > 0).map((f) => (
                                  <span
                                    key={f.flavor_id}
                                    className="inline-flex items-center rounded-full border border-sand-200 bg-sand-50 px-2 py-0.5 text-[10px] font-medium text-cocoa"
                                  >
                                    {f.qty * Math.max(1, it.qty)}× {f.name_en || f.name_es}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge tone={o.source}>{o.source}</Badge>
                      {o.weeklyDropId && (
                        <span className="rounded-full bg-palm/10 px-2 py-0.5 text-[10px] font-semibold text-palm">
                          Weekly
                        </span>
                      )}
                    </div>
                    {o.fulfillmentLabel && (
                      <span className="mt-0.5 block text-[10px] text-cocoa-muted">{o.fulfillmentLabel}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    {tier === "overdue" || tier === "today" || tier === "tomorrow" || tier === "this-week" ? (
                      <Badge tone={tier}>
                        {tier === "this-week" ? formatDate(o.dueDate) : DUE_TIER_LABELS[tier]}
                      </Badge>
                    ) : (
                      <span className="text-cocoa-muted">{formatDate(o.dueDate)}</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1.5">
                      {o.paymentStatus === "paid" ? (
                        <CheckCircle2 size={14} className="text-mid-green" />
                      ) : o.paymentStatus === "partial" ? (
                        <Wallet size={14} className="text-coral" />
                      ) : (
                        <AlertCircle size={14} className="text-hibiscus" />
                      )}
                      <Badge tone={o.paymentStatus}>
                        {o.paymentStatus === "paid" && o.paymentMethod
                          ? PAYMENT_METHOD_LABELS[o.paymentMethod]
                          : o.paymentStatus}
                      </Badge>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={o.status}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => updateStatus(o, e.target.value as OrderStatus)}
                      className="rounded-lg border border-sand-200 bg-white px-2 py-1 text-xs capitalize outline-none focus:border-palm"
                    >
                      {STATUS_FLOW.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-4 py-3 text-right font-semibold text-cocoa">{formatCurrency(o.total)}</td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex items-center justify-end gap-1">
                      {o.paymentStatus !== "paid" && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            setPayFor(o);
                            setPayMethod(o.paymentMethod || "cash");
                            setPayError("");
                          }}
                          className="rounded-lg p-1.5 text-mid-green hover:bg-mid-green-light/10"
                          title="Record payment"
                        >
                          <Wallet size={16} />
                        </button>
                      )}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDelete(o.id);
                        }}
                        className="rounded-lg p-1.5 text-hibiscus hover:bg-hibiscus-light/10"
                        title="Delete order"
                      >
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-cocoa-muted">
                    No orders match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <Modal open={!!selected} onClose={() => { setSelected(null); setLabelGenResult(null); setRelinkOrderId(null); setRelinkSearch(""); setMarkPayError(""); }} title={selected ? `Order ${selected.orderNumber}` : ""}>
        {selected && (
          <div className="space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="font-medium text-cocoa">{selected.customerName}</p>
                <p className="text-xs text-cocoa-muted">{selected.phone}</p>
                <p className="text-xs text-cocoa-muted">{selected.email || "No email"}</p>
                <button
                  title="Email language — used for statements, receipts and reminders"
                  onClick={async () => {
                    const next = selected.language === "en" ? "es" : "en";
                    try {
                      await apiUpdateOrder(Number(selected.id), { language: next });
                      setSelected((prev) => (prev && prev.id === selected.id ? { ...prev, language: next } : prev));
                      void refreshOrders();
                    } catch (err: any) {
                      console.error("Failed to update language:", err);
                    }
                  }}
                  className="mt-1 inline-flex items-center gap-1 rounded-full border border-sand-200 px-2 py-0.5 text-[10px] font-semibold uppercase text-cocoa-muted hover:border-palm hover:text-palm"
                >
                  Email language: {selected.language === "en" ? "English" : "Español"} ✎
                </button>
                {relinkOrderId === selected.id ? (
                  <div className="flex items-center gap-2 mt-1">
                    <input
                      type="text"
                      value={relinkSearch}
                      onChange={(e) => setRelinkSearch(e.target.value)}
                      placeholder="Search customer..."
                      className="input text-xs"
                      autoFocus
                    />
                    <select
                      onChange={(e) => {
                        if (e.target.value) {
                          handleRelinkOrder(Number(selected.id), e.target.value);
                          setRelinkOrderId(null);
                          setRelinkSearch("");
                        }
                      }}
                      className="input text-xs"
                    >
                      <option value="">Select...</option>
                      {customers
                        .filter((c) => c.name.toLowerCase().includes(relinkSearch.toLowerCase()))
                        .map((c) => (
                          <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                    </select>
                    <button
                      onClick={() => { setRelinkOrderId(null); setRelinkSearch(""); }}
                      className="text-xs text-cocoa-muted hover:text-cocoa"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => setRelinkOrderId(selected.id)}
                    className="text-xs text-palm hover:underline"
                  >
                    Change
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => { setEditOrder(selected); setSelected(null); }}
                  className="rounded-lg border border-sand-200 px-2.5 py-1 text-xs font-semibold text-cocoa transition hover:bg-sand-50"
                >
                  Edit
                </button>
                <Badge tone={selected.source}>{selected.source}</Badge>
                <Badge tone={selected.status}>{selected.status}</Badge>
              </div>
            </div>
            {(() => {
              const ordChecks = packedChecks[selected.id] || {};
              const checkKeys: string[] = [];
              selected.items.forEach((it, idx) => {
                if (Array.isArray(it.flavors) && it.flavors.length > 0) {
                  it.flavors.filter((f) => f.qty > 0).forEach((f) => {
                    checkKeys.push(`box-${idx}-${f.flavor_id}`);
                  });
                } else {
                  checkKeys.push(`item-${idx}`);
                }
              });
              const checkedCount = checkKeys.filter((k) => ordChecks[k]).length;
              return (
                <div className="rounded-xl border border-palm/25 bg-palm/[0.03] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-palm">
                        Pack Station Checklist
                      </span>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                        checkedCount === checkKeys.length && checkKeys.length > 0
                          ? "bg-mid-green-light/25 text-mid-green"
                          : "bg-white text-cocoa border border-sand-200"
                      }`}>
                        {checkedCount} / {checkKeys.length} packed
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1 rounded-lg border border-sand-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-cocoa hover:bg-sand-50"
                    >
                      <Printer size={12} /> Print Ticket
                    </button>
                  </div>
                  <div className="space-y-2">
                    {selected.items.map((i, idx) => {
                      const img = products.find((p) => p.id === i.productId)?.image_url;
                      const activeFlavors = (i.flavors || []).filter((f) => f.qty > 0);
                      if (activeFlavors.length > 0) {
                        return (
                          <div key={`${i.productId}-${idx}`} className="rounded-xl border border-sand-200 bg-white p-3 space-y-2">
                            <div className="flex items-center justify-between gap-2">
                              <span className="flex items-center gap-1.5 text-sm font-bold text-cocoa">
                                <ProductIcon emoji={i.emoji} imageUrl={img} size={18} /> {i.qty}× {i.name}
                              </span>
                              <span className="text-sm font-semibold text-cocoa">{formatCurrency(i.qty * i.price)}</span>
                            </div>
                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                              {activeFlavors.map((fl) => {
                                const ck = `box-${idx}-${fl.flavor_id}`;
                                const isDone = Boolean(ordChecks[ck]);
                                return (
                                  <label
                                    key={ck}
                                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition ${
                                      isDone
                                        ? "border-mid-green/40 bg-mid-green-light/15 text-mid-green line-through"
                                        : "border-sand-200 bg-sand-50/70 text-cocoa hover:border-palm/40"
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      checked={isDone}
                                      onChange={() => togglePackCheck(selected.id, ck)}
                                      className="accent-palm"
                                    />
                                    <span className="font-bold">{fl.qty * Math.max(1, i.qty)}×</span>
                                    <span className="font-medium">{fl.name_en || fl.name_es}</span>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      }
                      const ck = `item-${idx}`;
                      const isDone = Boolean(ordChecks[ck]);
                      return (
                        <label
                          key={`${i.productId}-${idx}`}
                          className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-sm transition ${
                            isDone
                              ? "border-mid-green/40 bg-mid-green-light/15 text-mid-green line-through"
                              : "border-sand-200 bg-white text-cocoa hover:border-palm/40"
                          }`}
                        >
                          <span className="flex items-center gap-2 font-medium">
                            <input
                              type="checkbox"
                              checked={isDone}
                              onChange={() => togglePackCheck(selected.id, ck)}
                              className="accent-palm"
                            />
                            <ProductIcon emoji={i.emoji} imageUrl={img} size={18} /> {i.qty}× {i.name}
                          </span>
                          <span className="font-semibold shrink-0">{formatCurrency(i.qty * i.price)}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
            <div className="space-y-1 rounded-xl bg-sand-50 p-3 text-sm">
              <div className="flex justify-between text-cocoa-muted">
                <span>Subtotal</span>
                <span>{formatCurrency(selected.subtotal)}</span>
              </div>
              {Number(selected.deliveryFeeCents) > 0 && (
                <div className="flex justify-between text-cocoa-muted">
                  <span>{selected.fulfillmentType === "meetup" ? "GR Meetup Fee" : "Delivery Fee"}</span>
                  <span>{formatCurrency(Number(selected.deliveryFeeCents) / 100)}</span>
                </div>
              )}
              {selected.discount > 0 && (
                <div className="flex justify-between text-cocoa-muted">
                  <span>Discount</span>
                  <span>-{formatCurrency(selected.discount)}</span>
                </div>
              )}
              <div className="flex justify-between border-t border-sand-200 pt-1 font-semibold text-cocoa">
                <span>Total</span>
                <span>{formatCurrency(selected.total)}</span>
              </div>
            </div>
            {(selected.fulfillmentLabel || selected.deliveryAddress) && (
              <div className="rounded-xl border border-sand-200 bg-sand-50 p-3 text-xs text-cocoa space-y-1">
                {selected.fulfillmentLabel && (
                  <div className="font-semibold text-palm">
                    {selected.weeklyDropId ? "Weekly Drop · " : ""}
                    {selected.fulfillmentLabel}
                  </div>
                )}
                {selected.deliveryAddress && (
                  <div className="text-cocoa-muted">
                    📍 {selected.deliveryAddress} {selected.deliveryZip || ""}
                    {selected.deliveryZoneName ? ` (${selected.deliveryZoneName})` : ""}
                  </div>
                )}
              </div>
            )}
            {selected.notes && (
              <div className="rounded-xl bg-coral-light/20 p-3 text-sm text-cocoa">{selected.notes}</div>
            )}
            {selected.foodColoring && (
              <div className="flex items-center gap-1.5 rounded-xl bg-violet-100 p-3 text-sm font-medium text-violet-800">
                <span>🎨 Food coloring:</span>
                <span>{selected.foodColoring}</span>
              </div>
            )}
            {/* Payment panel */}
            {(() => {
              const ordPays = payments.filter((p) => p.orderId === selected.id && p.active);
              const grossFromRows = ordPays
                .filter((p) => p.amount > 0)
                .reduce((s, p) => s + Math.round(p.amount * 100), 0);
              const negFromRows = ordPays
                .filter((p) => p.amount < 0)
                .reduce((s, p) => s + Math.round(Math.abs(p.amount) * 100), 0);
              const refundTableCents = orderRefunds.reduce((s, r) => s + (Number(r.amount_cents) || 0), 0);
              const refundedCents = Math.max(refundTableCents, negFromRows);
              const grossCents = grossFromRows > 0
                ? grossFromRows
                : (selected.paymentStatus === "paid" ? Math.round(selected.total * 100) : 0);
              const refundableCents = Math.max(0, grossCents - refundedCents);
              const isOnlineMethod = selected.paymentMethod === "stripe" || selected.paymentMethod === "paypal";
              const canRefund = isOnlineMethod && refundableCents > 0 && (selected.paymentStatus === "paid" || selected.paymentStatus === "partial");
              const parsedPartialCents = Math.round(parseFloat(refundAmountDraft || "0") * 100);
              const effectiveRefundCents = refundMode === "full" ? refundableCents : parsedPartialCents;
              const refundButtonValid = Number.isFinite(effectiveRefundCents) && effectiveRefundCents > 0 && effectiveRefundCents <= refundableCents;

              return (
            <div className="rounded-xl border border-sand-200 bg-white p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase text-cocoa-muted/60">Payment</span>
                <div className="flex items-center gap-2">
                  {refundedCents > 0 && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-900">
                      Refunded {formatCurrency(refundedCents / 100)}
                    </span>
                  )}
                  <Badge tone={selected.paymentStatus}>{selected.paymentStatus}</Badge>
                </div>
              </div>
              {selected.paymentStatus === "paid" ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-cocoa">
                      {selected.paymentMethod ? PAYMENT_METHOD_LABELS[selected.paymentMethod] : "Paid"}
                      {selected.paymentSubMethod && formatPaymentSubMethod(selected.paymentSubMethod) && (
                        <span className="ml-1 text-cocoa-muted/60">({formatPaymentSubMethod(selected.paymentSubMethod)})</span>
                      )}
                    </span>
                    <div className="flex flex-wrap gap-3">
                      {canRefund && (
                        <button
                          type="button"
                          onClick={() => {
                            const next = !refundOpen;
                            setRefundOpen(next);
                            setRefundError("");
                            setRefundMsg("");
                            if (next) {
                              setRefundMode("full");
                              setRefundAmountDraft((refundableCents / 100).toFixed(2));
                              setRefundReason("requested_by_customer");
                              setRefundNote("");
                              setRefundCancelOrder(true);
                              setRefundSendEmail(Boolean(selected.email));
                            }
                          }}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-hibiscus hover:underline"
                        >
                          <RotateCcw size={12} /> Refund Payment
                        </button>
                      )}
                      <button
                        onClick={() => { setEditPayFor(selected); setEditPayMethod(selected.paymentMethod || "cash"); setEditPaySub(selected.paymentSubMethod || ""); }}
                        className="text-xs font-semibold text-coral hover:underline"
                      >
                        Edit method
                      </button>
                       <button
                        onClick={async () => {
                          if (!window.confirm("This will void every payment recorded for this order. They stay in the database but will no longer count toward revenue. Continue?")) return;
                          await apiUpdateOrder(Number(selected.id), { payment_status: "unpaid" });
                          await Promise.all([refreshOrders(), refreshPayments()]);
                          setSelected(null);
                        }}
                        className="text-xs font-semibold text-hibiscus hover:underline"
                      >
                        Undo payment
                      </button>
                    </div>
                  </div>
                  {canRefund && refundOpen && (
                    <div className="mt-2 rounded-xl border border-hibiscus/25 bg-hibiscus/5 p-3 space-y-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-hibiscus">
                          Refund via {selected.paymentMethod === "paypal" ? "PayPal" : "Stripe"} (up to {formatCurrency(refundableCents / 100)})
                        </span>
                        <button
                          type="button"
                          onClick={() => setRefundOpen(false)}
                          className="text-cocoa-muted hover:text-cocoa"
                        >
                          Close
                        </button>
                      </div>
                      <div className="flex gap-3">
                        <label className="inline-flex items-center gap-1.5 font-medium text-cocoa">
                          <input
                            type="radio"
                            name={`refmode-${selected.id}`}
                            checked={refundMode === "full"}
                            onChange={() => {
                              setRefundMode("full");
                              setRefundAmountDraft((refundableCents / 100).toFixed(2));
                              setRefundCancelOrder(true);
                            }}
                          />
                          Full ({formatCurrency(refundableCents / 100)})
                        </label>
                        <label className="inline-flex items-center gap-1.5 font-medium text-cocoa">
                          <input
                            type="radio"
                            name={`refmode-${selected.id}`}
                            checked={refundMode === "partial"}
                            onChange={() => {
                              setRefundMode("partial");
                              setRefundCancelOrder(false);
                            }}
                          />
                          Partial
                        </label>
                      </div>
                      {refundMode === "partial" && (
                        <div className="flex items-center gap-2">
                          <span className="text-cocoa-muted font-semibold">$</span>
                          <input
                            type="number"
                            min="0.01"
                            max={(refundableCents / 100).toFixed(2)}
                            step="0.01"
                            value={refundAmountDraft}
                            onChange={(e) => setRefundAmountDraft(e.target.value)}
                            className="w-28 rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-sm outline-none focus:border-hibiscus"
                            placeholder="0.00"
                          />
                          <span className="text-cocoa-muted">max {formatCurrency(refundableCents / 100)}</span>
                        </div>
                      )}
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                        <select
                          value={refundReason}
                          onChange={(e) => setRefundReason(e.target.value)}
                          className="rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-hibiscus"
                        >
                          <option value="requested_by_customer">Customer requested</option>
                          <option value="bakery_issue">Bakery / order issue</option>
                          <option value="duplicate">Duplicate charge</option>
                          <option value="fraudulent">Fraudulent</option>
                        </select>
                        <input
                          type="text"
                          value={refundNote}
                          onChange={(e) => setRefundNote(e.target.value)}
                          placeholder="Optional note (internal / PayPal)"
                          className="rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-hibiscus"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="flex items-center gap-2 text-cocoa">
                          <input
                            type="checkbox"
                            checked={refundCancelOrder}
                            onChange={(e) => setRefundCancelOrder(e.target.checked)}
                          />
                          <span>Cancel order &amp; release weekly drop stock</span>
                        </label>
                        {selected.email && (
                          <label className="flex items-center gap-2 text-cocoa">
                            <input
                              type="checkbox"
                              checked={refundSendEmail}
                              onChange={(e) => setRefundSendEmail(e.target.checked)}
                            />
                            <span>Email refund confirmation to {selected.email}</span>
                          </label>
                        )}
                      </div>
                      {refundError && (
                        <div className="rounded-lg bg-hibiscus/10 px-2.5 py-1.5 text-xs font-medium text-hibiscus">
                          {refundError}
                        </div>
                      )}
                      <div className="flex gap-2 pt-1">
                        <button
                          type="button"
                          disabled={refundBusy || !refundButtonValid}
                          onClick={async () => {
                            if (refundBusy || !refundButtonValid) return;
                            const labelAmt = formatCurrency(effectiveRefundCents / 100);
                            const confirmMsg = `Issue a ${refundMode === "full" ? "FULL" : "PARTIAL"} refund of ${labelAmt} to ${selected.customerName} (${selected.orderNumber}) via ${selected.paymentMethod === "paypal" ? "PayPal" : "Stripe"}?${refundCancelOrder ? "\n\nThis will also cancel the order and release stock." : ""}`;
                            if (!window.confirm(confirmMsg)) return;
                            setRefundBusy(true);
                            setRefundError("");
                            setRefundMsg("");
                            try {
                              const res = await refundOrderApi(Number(selected.id), {
                                amount_cents: effectiveRefundCents,
                                reason: refundReason,
                                note: refundNote,
                                cancel_order: refundCancelOrder,
                                send_email: refundSendEmail,
                              });
                              setRefundMsg(
                                `Refunded ${formatCurrency(res.refund.amount_cents / 100)} (${res.refund.provider_refund_id})${res.refund.cancelled_order ? " · Order cancelled" : ""}`
                              );
                              setRefundOpen(false);
                              await Promise.all([refreshOrders(), refreshPayments()]);
                              const fresh = await fetchOrder(Number(selected.id));
                              if (eventsFetchId.current === Number(selected.id)) {
                                setOrderEvents(fresh.events);
                                setOrderRefunds(fresh.refunds || []);
                              }
                              setSelected((prev) =>
                                prev && prev.id === selected.id
                                  ? {
                                      ...prev,
                                      paymentStatus: res.refund.is_full_refund ? "unpaid" : prev.paymentStatus,
                                      status: res.refund.cancelled_order ? "cancelled" : prev.status,
                                    }
                                  : prev
                              );
                            } catch (err: any) {
                              setRefundError(err?.message || "Could not issue refund.");
                            } finally {
                              setRefundBusy(false);
                            }
                          }}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-hibiscus py-2 text-xs font-bold text-white transition hover:opacity-95 disabled:opacity-50"
                        >
                          <RotateCcw size={13} />
                          {refundBusy ? "Issuing Refund…" : `Issue Refund (${refundButtonValid ? formatCurrency(effectiveRefundCents / 100) : "$0.00"})`}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ) : selected.paymentStatus === "partial" ? (
                <div className="space-y-2">
                  {(() => {
                    // Display only, and deliberately not the source of the
                    // charge: this is the render-time `payments` array, which the
                    // handler below re-reads strictly at click time. The two can
                    // differ for the few hundred ms before that refresh lands, so
                    // the figure below is advisory and the charged amount is not.
                    const totalPaid = paidCentsForOrder(payments, selected.id) / 100;
                    const remaining = Math.max(0, selected.total - totalPaid);
                    return (
                      <>
                        <div className="flex justify-between text-sm">
                          <span className="text-cocoa-muted">Deposit paid</span>
                          <span className="font-medium text-mid-green">{formatCurrency(totalPaid)}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                          <span className="text-cocoa-muted">Remaining balance</span>
                          <span className="font-semibold text-cocoa">{formatCurrency(remaining)}</span>
                        </div>
                      </>
                    );
                  })()}
                  {markPayFor?.id === selected.id ? (
                    <div className="space-y-2">
                      <select
                        value={markPayMethod}
                        onChange={(e) => setMarkPayMethod(e.target.value as PaymentMethod)}
                        className="w-full rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
                      >
                        {enabledMethods.map((m) => (
                          <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                        ))}
                      </select>
                      <div className="flex gap-2">
                        <button
                          disabled={markPayBusy}
                          onClick={async () => {
                            // replace:false appends, so a second click would
                            // commit the same balance twice. The guard must cover
                            // the POST and the receipt round-trip, not just the POST.
                            if (markPayBusy) return;
                            setMarkPayBusy(true);
                            setMarkPayError("");
                            try {
                              // Read the balance from a fresh ledger fetch, never
                              // from the render-time `payments` array: the deposit
                              // is recorded by OrderModal after
                              // handleApiCreateOrder's refresh has already run, so
                              // that array is missing it and `total - 0` would
                              // charge the full order on top of the deposit.
                              //
                              // strict, because a FAILED read is the same shape:
                              // the default refreshPayments answers one with [],
                              // which totals to `total - 0` and posts the whole
                              // order. Any 5xx, offline blip or post-token-clear
                              // 401 does it. Rethrowing lands in the catch below,
                              // which leaves the modal open and collects nothing.
                              const amountCents = await remainingBalanceCents(
                                () => refreshPayments({ strict: true }),
                                selected.id,
                                Math.round(selected.total * 100),
                              );
                              const outcome = await recordPayment({
                                orderId: Number(selected.id),
                                orderNumber: selected.orderNumber,
                                customerName: selected.customerName,
                                amountCents,
                                method: markPayMethod,
                                replace: false,
                              });
                              if (!outcome.determined) {
                                // The ledger row landed; the derived balance did
                                // not come back. Collapse the panel rather than
                                // leave a live "Collect Balance" button next to
                                // an unverified collection.
                                setMarkPayError(UNDETERMINED_PAYMENT);
                                setMarkPayFor(null);
                                return;
                              }
                              setReceiptMsg("");
                              try {
                                await generateReceipt(Number(selected.id));
                                setReceiptMsg("Receipt created successfully.");
                              } catch (err) {
                                console.error("Receipt generation failed:", err);
                                setReceiptMsg("Receipt generation failed.");
                              }
                              setMarkPayFor(null);
                              setSelected(null);
                              await refreshOrders();
                            } catch (err) {
                              // recordPayment rethrows, so a failure must not fall
                              // through to a receipt and a closed modal as if the
                              // money had been taken. Leave the modal open.
                              console.error("Failed to record payment:", err);
                              setMarkPayError("Could not confirm the payment. Check the payment ledger before trying again.");
                            } finally {
                              setMarkPayBusy(false);
                            }
                          }}
                          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md disabled:opacity-60"
                        >
                          <CheckCircle2 size={16} /> {markPayBusy ? "Collecting…" : "Collect Balance"}
                        </button>
                        <button
                          disabled={markPayBusy}
                          onClick={() => setMarkPayFor(null)}
                          className="rounded-xl border border-sand-200 px-4 py-2.5 text-sm text-cocoa-muted hover:bg-sand-50 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setMarkPayFor(selected); setMarkPayMethod(selected.paymentMethod || "cash"); setMarkPayError(""); void refreshPayments(); }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md"
                    >
                      <CheckCircle2 size={16} /> Collect Balance
                    </button>
                  )}
                  <button
                    onClick={async () => {
                      if (!window.confirm("This will void every payment recorded for this order. They stay in the database but will no longer count toward revenue. Continue?")) return;
                      await apiUpdateOrder(Number(selected.id), { payment_status: "unpaid" });
                      await Promise.all([refreshOrders(), refreshPayments()]);
                      setSelected(null);
                    }}
                    className="text-xs font-semibold text-hibiscus hover:underline"
                  >
                    Undo payment
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  <p className="text-sm text-cocoa-muted">This order is unpaid. Mark it as paid once you collect payment.</p>
                  {markPayFor?.id === selected.id ? (
                    <div className="space-y-2">
                      <select
                        value={markPayMethod}
                        onChange={(e) => setMarkPayMethod(e.target.value as PaymentMethod)}
                        className="w-full rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
                      >
                        {enabledMethods.map((m) => (
                          <option key={m} value={m}>{PAYMENT_METHOD_LABELS[m]}</option>
                        ))}
                      </select>
                      <div className="flex gap-2">
                        <button
                          disabled={markPayBusy}
                          onClick={async () => {
                            // Guarded like Collect Balance: replace:true makes a
                            // duplicate safe on the ledger, but it would still
                            // generate a second receipt and re-bill nothing.
                            if (markPayBusy) return;
                            setMarkPayBusy(true);
                            setMarkPayError("");
                            try {
                              const outcome = await recordPayment({
                                orderId: Number(selected.id),
                                orderNumber: selected.orderNumber,
                                customerName: selected.customerName,
                                amountCents: Math.round(selected.total * 100),
                                method: markPayMethod,
                                replace: true,
                              });
                              if (!outcome.determined) {
                                setMarkPayError(UNDETERMINED_PAYMENT);
                                setMarkPayFor(null);
                                return;
                              }
                              setReceiptMsg("");
                              try {
                                await generateReceipt(Number(selected.id));
                                setReceiptMsg("Receipt created successfully.");
                              } catch (err) {
                                console.error("Receipt generation failed:", err);
                                setReceiptMsg("Receipt generation failed.");
                              }
                              setMarkPayFor(null);
                              setSelected(null);
                              await refreshOrders();
                            } catch (err) {
                              console.error("Failed to record payment:", err);
                              setMarkPayError("Could not confirm the payment. Check the payment ledger before trying again.");
                            } finally {
                              setMarkPayBusy(false);
                            }
                          }}
                          className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md disabled:opacity-60"
                        >
                          <CheckCircle2 size={16} /> {markPayBusy ? "Collecting…" : "Confirm Payment"}
                        </button>
                        <button
                          disabled={markPayBusy}
                          onClick={() => setMarkPayFor(null)}
                          className="rounded-xl border border-sand-200 px-4 py-2.5 text-sm text-cocoa-muted hover:bg-sand-50 disabled:opacity-60"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={() => { setMarkPayFor(selected); setMarkPayMethod(selected.paymentMethod || "cash"); setMarkPayError(""); void refreshPayments(); }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md"
                    >
                      <CheckCircle2 size={16} /> Mark as Paid
                    </button>
                  )}
                </div>
              )}
              {(() => {
                const canSend = selected.paymentStatus !== "paid" && !!selected.email && selected.status !== "cancelled";
                if (selected.paymentStatus === "paid") return null;
                return (
                  <div className="space-y-2 pt-2 border-t border-sand-100">
                    <button
                      disabled={!canSend || stmtBusy}
                      title={!selected.email ? "Add an email to send a statement" : undefined}
                      onClick={async () => {
                        if (stmtBusy) return;
                        if (lastStatementAt) {
                          const sentMs = new Date(lastStatementAt.replace(" ", "T") + "Z").getTime();
                          const hours = (Date.now() - sentMs) / 3600000;
                          if (hours < 24 && !window.confirm(`Reminded ${hours < 1 ? "just now" : Math.round(hours) + " hours ago"}. Send again?`)) return;
                        }
                        setStmtBusy(true);
                        setStmtMsg("");
                        try {
                          const r = await handleSendOrderStatement(Number(selected.id));
                          setStmtMsg(r.lastSentAt ? `Statement sent — balance $${((r.balanceCents || 0) / 100).toFixed(2)}` : "Statement sent.");
                          const fresh = await fetchOrder(Number(selected.id));
                          if (eventsFetchId.current === Number(selected.id)) setOrderEvents(fresh.events);
                        } catch (err: any) {
                          setStmtMsg(err?.message || "Could not send the statement.");
                        } finally {
                          setStmtBusy(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-coral/40 bg-coral-light/20 py-2.5 text-sm font-semibold text-coral transition hover:bg-coral-light/40 disabled:opacity-50"
                    >
                      <Wallet size={16} /> {stmtBusy ? "Sending…" : "Send balance statement"}
                    </button>
                    <button
                      disabled={selected.status === "cancelled" || payLinkBusy}
                      onClick={async () => {
                        if (payLinkBusy) return;
                        setPayLinkBusy(true);
                        setStmtMsg("");
                        try {
                          const r = await createOrderPayLinkApi(Number(selected.id));
                          await navigator.clipboard.writeText(r.url);
                          setStmtMsg("Pay link copied — ready to text or email!");
                        } catch (err: any) {
                          setStmtMsg(err?.message || "Could not create pay link.");
                        } finally {
                          setPayLinkBusy(false);
                        }
                      }}
                      className="flex w-full items-center justify-center gap-2 rounded-xl border border-palm/35 bg-palm/5 py-2 text-sm font-semibold text-palm transition hover:bg-palm/10 disabled:opacity-50"
                    >
                      <Copy size={15} /> {payLinkBusy ? "Generating…" : "Copy Pay Link"}
                    </button>
                    {!selected.email && (
                      <div className="flex gap-2 items-center">
                        <input
                          type="email"
                          placeholder="Customer email"
                          value={stmtEmailDraft}
                          onChange={(e) => setStmtEmailDraft(e.target.value)}
                          className="flex-1 rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
                        />
                        <button
                          disabled={!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(stmtEmailDraft)}
                          onClick={async () => {
                            try {
                              await apiUpdateOrder(Number(selected.id), { email: stmtEmailDraft });
                              await refreshOrders();
                              const fresh = await fetchOrder(Number(selected.id));
                              if (eventsFetchId.current === Number(selected.id)) setOrderEvents(fresh.events);
                              setSelected((prev) => (prev && prev.id === selected.id ? { ...prev, email: stmtEmailDraft } : prev));
                              setStmtMsg("Email saved. You can send the statement now.");
                            } catch (err: any) {
                              setStmtMsg(err?.message || "Could not save email.");
                            }
                          }}
                          className="rounded-xl bg-palm px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
                        >
                          Save email
                        </button>
                      </div>
                    )}
                    {lastStatementAt && (
                      <p className="text-xs text-cocoa-muted">Last reminder: {formatDateTime(lastStatementAt.replace(" ", "T") + "Z")}</p>
                    )}
                    {stmtMsg && (
                      <p className={`text-xs ${/Could not|could not|failed/i.test(stmtMsg) ? "text-hibiscus" : "text-mid-green"}`}>{stmtMsg}</p>
                    )}
                  </div>
                );
              })()}
              {/* Inside the modal on purpose: the page-level receiptMsg banner
                  renders behind this modal's blurred backdrop, and every failure
                  on this path leaves the modal open. */}
              {markPayError && (
                <p className="rounded-xl bg-hibiscus-light/10 p-3 text-sm text-hibiscus">{markPayError}</p>
              )}
              {refundMsg && (
                <div className="rounded-lg bg-mid-green-light/15 px-3 py-2 text-xs font-medium text-mid-green">
                  {refundMsg}
                </div>
              )}
              {orderRefunds.length > 0 && (
                <div className="space-y-1.5 border-t border-sand-100 pt-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-cocoa-muted">
                    Refund History
                  </div>
                  {orderRefunds.map((rf) => (
                    <div key={rf.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sand-50 px-2.5 py-1.5 text-xs">
                      <div>
                        <span className="font-bold text-hibiscus">-{formatCurrency(rf.amount_cents / 100)}</span>
                        <span className="ml-1.5 text-cocoa-muted">via {rf.provider}</span>
                        {rf.reason && <span className="ml-1.5 text-cocoa-muted">· {rf.reason.replace(/_/g, " ")}</span>}
                        <span className="ml-1.5 font-mono text-[10px] text-cocoa-muted/80">{rf.provider_refund_id}</span>
                      </div>
                      <span className="text-[10px] text-cocoa-muted">
                        {formatDateTime(rf.created_at)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
              {/* Payment history */}
              {payments.filter((p) => p.orderId === selected.id).length > 0 && (
                <div className="border-t border-sand-100 pt-2">
                  <p className="mb-1 text-[10px] font-semibold uppercase text-cocoa-muted/50">Payment history</p>
                  {payments
                    .filter((p) => p.orderId === selected.id)
                    .map((p) => {
                      const sub = formatPaymentSubMethod(p.methodDetails) || p.methodDetails || "";
                      return (
                        <div key={p.id} className="flex justify-between text-xs text-cocoa-muted">
                          <span>{PAYMENT_METHOD_LABELS[p.method] || p.method}{sub ? ` (${sub})` : ""}</span>
                          <span>{formatCurrency(p.amount)} &middot; {formatDate(p.date)}</span>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
            );
            })()}
            <div className="border-t border-sand-200 pt-3">
              <p className="mb-2 text-xs font-semibold uppercase text-cocoa-muted/60">Receipts</p>
              {receipts.filter((r) => r.orderId === selected.id).length === 0 ? (
                <p className="text-sm text-cocoa-muted/50">No receipts sent for this order.</p>
              ) : (
                <ul className="space-y-1 text-sm">
                  {receipts
                    .filter((r) => r.orderId === selected.id)
                    .map((r) => (
                      <li key={r.id} className="flex items-center justify-between">
                        <span>
                          {r.status === "sent" ? "✓" : r.status === "printed" ? "🖨" : "✗"} {formatDateTime(r.sentAt)}
                        </span>
                        <div className="flex gap-2">
                          <button
                            onClick={() => window.open(receiptHtmlUrl(r.id))}
                            className="text-xs text-cocoa-muted hover:underline"
                          >
                            Print
                          </button>
                          <button
                            onClick={() => resendReceipt(r.id)}
                            className="text-xs text-coral hover:underline"
                          >
                            Resend
                          </button>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </div>
            {orderEvents.length > 0 && (
              <div className="space-y-1 rounded-xl border border-sand-100 p-3">
                <p className="text-xs font-semibold uppercase text-cocoa-muted/60">History</p>
                <ul className="space-y-1">
                  {orderEvents.slice(-8).reverse().map((e) => (
                    <li key={e.id} className="flex items-start justify-between gap-2 text-xs text-cocoa-muted">
                      <span className="break-all">{e.event}</span>
                      <span className="shrink-0">{formatDateTime(e.created_at)}{e.actor ? ` · ${e.actor}` : ""}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs text-cocoa-muted">
                <span>Ordered {formatDate(selected.createdAt)}</span>
                <span className="flex items-center gap-1.5">
                  Due{" "}
                  {selected.status === "cancelled" ? (
                    formatDate(selected.dueDate)
                  ) : (
                    <input
                      type="date"
                      min={new Date().toISOString().slice(0, 10)}
                      value={dueEdit ?? selected.dueDate.slice(0, 10)}
                      onChange={(e) => { setDueEdit(e.target.value); setDueError(null); }}
                      className="input text-xs"
                    />
                  )}
                  {dueEdit !== null && dueEdit !== "" && dueEdit !== selected.dueDate.slice(0, 10) && (
                    <button onClick={saveDueDate} className="text-xs font-semibold text-palm hover:underline">
                      Save
                    </button>
                  )}
                </span>
              </div>
              {dueError && <p className="text-xs text-hibiscus">{dueError}</p>}
            </div>
            <button
              onClick={() => {
                setLabelFilter(String(selected.id));
                setPage("labels");
                setSelected(null);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-coral/40 bg-coral/5 py-2.5 text-sm font-semibold text-coral transition hover:bg-coral/10"
            >
              <Tag size={15} />
              View Labels for {selected.orderNumber}
            </button>
            <button
              disabled={generatingLabels}
              onClick={async () => {
                setGeneratingLabels(true);
                setLabelGenResult(null);
                try {
                  const result = await generateOrderLabels(Number(selected.id));
                  const count = result.generated || 0;
                  setLabelGenResult(
                    count > 0
                      ? `${count} label${count !== 1 ? 's' : ''} generated! Click "View Labels" to open them.`
                      : "No labels generated — all items already have labels or no matching products found."
                  );
                  await refreshOrders();
                  await refreshLabelTemplates();
                } catch {
                  setLabelGenResult("Could not generate labels — try again.");
                } finally {
                  setGeneratingLabels(false);
                }
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl border border-sand-200 bg-sand-50 py-2.5 text-sm font-semibold text-cocoa-muted transition hover:bg-sand-100 disabled:opacity-50"
            >
              {generatingLabels ? "Generating..." : "🔄 (Re)Generate Labels"}
            </button>
            {labelGenResult && (
              <p className="text-center text-xs text-mid-green">{labelGenResult}</p>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!payFor} onClose={() => setPayFor(null)} title="Record Payment">
        {payFor && (
          <div className="space-y-4">
            <p className="text-sm text-cocoa-muted">
              Confirm how <span className="font-medium text-cocoa">{payFor.customerName}</span> paid for order{" "}
              {payFor.orderNumber} ({formatCurrency(payFor.total)}).
            </p>
            <select
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
              className="w-full rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
            >
              {enabledMethods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
            <button
              onClick={confirmPayment}
              disabled={payBusy}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md disabled:opacity-60"
            >
              <CheckCircle2 size={16} /> {payBusy ? "Recording…" : "Mark as Paid"}
            </button>
            {payError && (
              <p className="rounded-xl bg-hibiscus-light/10 p-3 text-sm text-hibiscus">{payError}</p>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!editPayFor} onClose={() => setEditPayFor(null)} title="Edit Payment Method">
        {editPayFor && (
          <div className="space-y-4">
            <p className="text-sm text-cocoa-muted">
              Correct how order {editPayFor.orderNumber} was paid. Records only; does not charge or refund. Already-sent receipts are not resent.
            </p>
            <select
              value={editPayMethod}
              onChange={(e) => setEditPayMethod(e.target.value as PaymentMethod)}
              className="w-full rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
            >
              {enabledMethods.map((m) => (
                <option key={m} value={m}>
                  {PAYMENT_METHOD_LABELS[m]}
                </option>
              ))}
            </select>
            <input
              value={editPaySub}
              onChange={(e) => setEditPaySub(e.target.value)}
              placeholder="Sub-method (optional, e.g. card brand or handle)"
              className="w-full rounded-xl border border-sand-200 px-3 py-2 text-sm outline-none focus:border-palm"
            />
            <button
              onClick={async () => {
                await apiUpdateOrder(Number(editPayFor.id), { payment_method: editPayMethod, payment_sub_method: editPaySub.trim() || null });
                await refreshOrders();
                setEditPayFor(null);
                setSelected(null);
              }}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-palm py-2.5 text-sm font-semibold text-white transition hover:shadow-md"
            >
              <CheckCircle2 size={16} /> Save Payment Method
            </button>
          </div>
        )}
      </Modal>

      <EditOrderModal
        open={!!editOrder}
        order={editOrder}
        onClose={() => setEditOrder(null)}
        onSaved={async () => {
          const id = editOrder?.id;
          setEditOrder(null);
          const fresh = await refreshOrders();
          const next = fresh.find((o) => o.id === id) ?? null;
          setSelected(next);
          if (next) {
            setLabelGenResult(null);
            setDueEdit(null);
            setDueError(null);
            setMarkPayError("");
            setOrderEvents([]);
            eventsFetchId.current = Number(next.id);
            fetchOrder(Number(next.id)).then((r) => {
              if (eventsFetchId.current !== Number(next.id)) return;
              setOrderEvents(r.events);
            }).catch(() => {});
          }
        }}
      />
        </>
      )}
    </div>
  );
}

const FILTER_OPTION_LABELS: Record<string, string> = {
  active: "Active (In Progress)",
  unpaid_partial: "Unpaid & Partial",
  awaiting_payment: "Awaiting Payment",
};

function FilterSelect({
  value,
  onChange,
  options,
  label,
}: {
  value: string;
  onChange: (v: string) => void;
  options: string[];
  label: string;
}) {
  return (
    <div className="relative">
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="appearance-none rounded-xl border border-sand-200 bg-white py-2 pl-3 pr-8 text-sm capitalize text-cocoa-muted outline-none focus:border-palm"
      >
        {options.map((o) => (
          <option key={o} value={o}>
            {o === "all" ? `All ${label}` : (FILTER_OPTION_LABELS[o] || o)}
          </option>
        ))}
      </select>
      <ChevronDown size={14} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-cocoa-muted" />
    </div>
  );
}
