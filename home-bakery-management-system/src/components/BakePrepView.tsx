import { useEffect, useMemo, useState } from "react";
import { CheckCircle2, ChefHat, Copy, Plus, Printer, Scale, Trash2, AlertTriangle } from "lucide-react";
import type { InventoryItem, Order, Product, RecipeLine } from "../types";
import { computeBakeDemand, scaleRecipeForDemand, type BakeItemDemand } from "../utils/bakePrep";
import { formatDate } from "../utils/format";

type BakeStage = "to_mix" | "scooped" | "baked" | "dressed";

const STAGES: { id: BakeStage; label: string; badgeClass: string }[] = [
  { id: "to_mix", label: "To Mix", badgeClass: "bg-sand-100 text-cocoa-muted border-sand-200" },
  { id: "scooped", label: "Scooped / Chilled", badgeClass: "bg-amber-100 text-amber-900 border-amber-300" },
  { id: "baked", label: "Baked", badgeClass: "bg-coral-light/30 text-coral border-coral/30" },
  { id: "dressed", label: "Dressed / Ready", badgeClass: "bg-mid-green-light/20 text-mid-green border-mid-green/30" },
];

const STORAGE_RECIPES_KEY = "mr_custom_bake_recipes_v1";
const STORAGE_STAGES_KEY = "mr_bake_stages_v1";
const STORAGE_YIELDS_KEY = "mr_bake_yields_v1";

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function fmtAmount(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "0";
  if (n >= 10) return n.toFixed(1).replace(/\.0$/, "");
  if (n >= 1) return n.toFixed(2).replace(/\.?0+$/, "");
  return n.toFixed(3).replace(/\.?0+$/, "");
}

export default function BakePrepView({
  orders,
  products,
  inventory,
}: {
  orders: Order[];
  products: Product[];
  inventory: InventoryItem[];
}) {
  const [dateFilter, setDateFilter] = useState<string>("all");
  const [includeReady, setIncludeReady] = useState<boolean>(true);
  const [customRecipes, setCustomRecipes] = useState<Record<string, RecipeLine[]>>(() =>
    loadJson(STORAGE_RECIPES_KEY, {}),
  );
  const [stageByKey, setStageByKey] = useState<Record<string, BakeStage>>(() =>
    loadJson(STORAGE_STAGES_KEY, {}),
  );
  const [yieldByKey, setYieldByKey] = useState<Record<string, number>>(() =>
    loadJson(STORAGE_YIELDS_KEY, {}),
  );
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [scaleMode, setScaleMode] = useState<"batches" | "exact">("batches");
  const [editingRecipe, setEditingRecipe] = useState(false);
  const [newIngId, setNewIngId] = useState("");
  const [newIngQty, setNewIngQty] = useState("0.05");

  useEffect(() => {
    try { localStorage.setItem(STORAGE_RECIPES_KEY, JSON.stringify(customRecipes)); } catch {}
  }, [customRecipes]);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_STAGES_KEY, JSON.stringify(stageByKey)); } catch {}
  }, [stageByKey]);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_YIELDS_KEY, JSON.stringify(yieldByKey)); } catch {}
  }, [yieldByKey]);

  const activePickupDates = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      if (o.status === "cancelled" || o.status === "completed" || o.status === "awaiting_payment") continue;
      if (o.dueDate) set.add(o.dueDate.slice(0, 10));
    }
    return [...set].sort();
  }, [orders]);

  const demand = useMemo(
    () => computeBakeDemand(orders, products, { pickupDateFilter: dateFilter, includeReady }),
    [orders, products, dateFilter, includeReady],
  );

  useEffect(() => {
    if (demand.length === 0) {
      setSelectedKey(null);
    } else if (!selectedKey || !demand.some((d) => d.key === selectedKey)) {
      setSelectedKey(demand[0].key);
    }
  }, [demand, selectedKey]);

  const prodById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const prodByName = useMemo(
    () => new Map(products.map((p) => [(p.name || "").toLowerCase().trim(), p])),
    [products],
  );

  const baseCookieProduct = useMemo(
    () =>
      prodByName.get("chocolate chip coqui") ||
      products.find((p) => (p.category || "").toLowerCase() === "cookies" && (p.recipe?.length ?? 0) > 0) ||
      null,
    [prodByName, products],
  );

  const websiteInventory = useMemo(
    () => inventory.filter((i) => i.active !== false && i.scope !== "market_day"),
    [inventory],
  );

  const resolveRecipe = (item: BakeItemDemand): { recipe: RecipeLine[]; source: "custom" | "product" | "none" } => {
    if (customRecipes[item.key] && customRecipes[item.key].length > 0) {
      return { recipe: customRecipes[item.key], source: "custom" };
    }
    const exactProd = prodByName.get(item.name.toLowerCase().trim()) || prodById.get(item.productId);
    if (exactProd && exactProd.recipe && exactProd.recipe.length > 0) {
      return { recipe: exactProd.recipe, source: "product" };
    }
    return { recipe: [], source: "none" };
  };

  const selectedItem = demand.find((d) => d.key === selectedKey) || null;
  const selectedYield = selectedItem
    ? Math.max(1, yieldByKey[selectedItem.key] || selectedItem.defaultBatchYield)
    : 18;
  const selectedBatches = selectedItem ? Math.ceil(selectedItem.qtyOrdered / selectedYield) : 0;
  const selectedTargetUnits = selectedItem
    ? scaleMode === "batches"
      ? selectedBatches * selectedYield
      : selectedItem.qtyOrdered
    : 0;

  const selectedRecipeInfo = selectedItem ? resolveRecipe(selectedItem) : { recipe: [], source: "none" as const };
  const scaledIngredients = useMemo(() => {
    if (!selectedItem || selectedRecipeInfo.recipe.length === 0) return [];
    return scaleRecipeForDemand(selectedRecipeInfo.recipe, selectedTargetUnits, selectedYield, websiteInventory);
  }, [selectedItem, selectedRecipeInfo.recipe, selectedTargetUnits, selectedYield, websiteInventory]);

  const totalCookies = demand.filter((d) => d.kind === "cookie_flavor").reduce((s, d) => s + d.qtyOrdered, 0);
  const totalOther = demand.filter((d) => d.kind === "product").reduce((s, d) => s + d.qtyOrdered, 0);
  const totalBatches = demand.reduce((s, d) => {
    const y = Math.max(1, yieldByKey[d.key] || d.defaultBatchYield);
    return s + Math.ceil(d.qtyOrdered / y);
  }, 0);

  return (
    <div className="space-y-4">
      {/* Top Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-cocoa-muted">Pickup Date:</span>
          <button
            type="button"
            onClick={() => setDateFilter("all")}
            className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
              dateFilter === "all" ? "bg-palm text-white" : "bg-sand-100 text-cocoa hover:bg-sand-200"
            }`}
          >
            All Active
          </button>
          {activePickupDates.map((iso) => (
            <button
              key={iso}
              type="button"
              onClick={() => setDateFilter(iso)}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                dateFilter === iso ? "bg-palm text-white" : "bg-sand-100 text-cocoa hover:bg-sand-200"
              }`}
            >
              {formatDate(iso)}
            </button>
          ))}
          <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-cocoa-muted">
            <input
              type="checkbox"
              checked={includeReady}
              onChange={(e) => setIncludeReady(e.target.checked)}
            />
            Include Ready orders
          </label>
        </div>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3 py-1.5 text-xs font-semibold text-cocoa hover:bg-sand-50"
        >
          <Printer size={14} /> Print Bake Sheet
        </button>
      </div>

      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-xl border border-sand-200 bg-white p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-cocoa-muted">Cookies to Bake</div>
          <div className="mt-1 font-serif text-2xl font-bold text-palm">{totalCookies}</div>
        </div>
        <div className="rounded-xl border border-sand-200 bg-white p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-cocoa-muted">Other Items</div>
          <div className="mt-1 font-serif text-2xl font-bold text-cocoa">{totalOther}</div>
        </div>
        <div className="rounded-xl border border-sand-200 bg-white p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-cocoa-muted">Total Batches</div>
          <div className="mt-1 font-serif text-2xl font-bold text-coral">{totalBatches}</div>
        </div>
        <div className="rounded-xl border border-sand-200 bg-white p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-cocoa-muted">Flavors / Items</div>
          <div className="mt-1 font-serif text-2xl font-bold text-cocoa">{demand.length}</div>
        </div>
      </div>

      {demand.length === 0 ? (
        <div className="rounded-2xl border border-sand-200 bg-white p-8 text-center text-sm text-cocoa-muted">
          No pending or in-progress orders for this selection.
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Left: Crumbl-Style Flavor & Bake Station Cards */}
          <div className="space-y-3 lg:col-span-6">
            <h3 className="flex items-center gap-2 font-serif text-base font-bold text-cocoa">
              <ChefHat size={18} className="text-palm" /> Bake &amp; Flavor Stations
            </h3>
            {demand.map((item) => {
              const stage = stageByKey[item.key] || "to_mix";
              const batchYield = Math.max(1, yieldByKey[item.key] || item.defaultBatchYield);
              const batches = Math.ceil(item.qtyOrdered / batchYield);
              const isSelected = selectedKey === item.key;
              const recInfo = resolveRecipe(item);

              return (
                <div
                  key={item.key}
                  onClick={() => { setSelectedKey(item.key); setEditingRecipe(false); }}
                  className={`cursor-pointer rounded-2xl border p-4 transition ${
                    isSelected
                      ? "border-palm bg-palm/[0.03] shadow-sm ring-1 ring-palm/30"
                      : "border-sand-200 bg-white hover:border-palm/40"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="rounded-full bg-palm px-2.5 py-0.5 text-sm font-bold text-white">
                          {item.qtyOrdered}×
                        </span>
                        <span className="font-serif text-base font-bold text-cocoa">{item.name}</span>
                        <span className="rounded-full bg-sand-100 px-2 py-0.5 text-[10px] font-semibold uppercase text-cocoa-muted">
                          {item.kind === "cookie_flavor" ? "Cookie" : "Bake Item"}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-cocoa-muted">
                        Orders: {item.orderNumbers.join(", ")} ·{" "}
                        {recInfo.source === "none" ? (
                          <span className="font-semibold text-amber-700">Needs recipe</span>
                        ) : (
                          <span className="font-semibold text-mid-green">Recipe ready</span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 text-xs" onClick={(e) => e.stopPropagation()}>
                      <div className="rounded-lg border border-sand-200 bg-sand-50 px-2 py-1 text-right">
                        <span className="font-bold text-cocoa">{batches} batch{batches === 1 ? "" : "es"}</span>
                        <span className="ml-1 text-cocoa-muted">
                          (@
                          <input
                            type="number"
                            min={1}
                            max={200}
                            value={batchYield}
                            onChange={(e) => {
                              const v = Math.max(1, Number(e.target.value) || 1);
                              setYieldByKey((prev) => ({ ...prev, [item.key]: v }));
                            }}
                            className="mx-0.5 w-10 rounded border border-sand-300 bg-white px-1 text-center font-semibold text-cocoa"
                          />
                          /batch)
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* 4-Stage Bake Progress Pills */}
                  <div className="mt-3 flex flex-wrap gap-1.5" onClick={(e) => e.stopPropagation()}>
                    {STAGES.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setStageByKey((prev) => ({ ...prev, [item.key]: st.id }))}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          stage === st.id
                            ? st.badgeClass + " ring-1 ring-inset ring-current"
                            : "border-sand-200 bg-white text-cocoa-muted hover:bg-sand-50"
                        }`}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Right: Recipe-Based Ingredient Scaler */}
          <div className="lg:col-span-6">
            {selectedItem && (
              <div className="sticky top-4 rounded-2xl border border-sand-200 bg-white p-4 shadow-sm space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 border-b border-sand-100 pb-3">
                  <div>
                    <div className="text-[11px] font-bold uppercase tracking-wider text-palm">
                      Recipe Prep Scaler
                    </div>
                    <h4 className="font-serif text-lg font-bold text-cocoa">{selectedItem.name}</h4>
                    <p className="text-xs text-cocoa-muted">
                      Ordered: <strong>{selectedItem.qtyOrdered}</strong> ·{" "}
                      Batch yield: <strong>{selectedYield}</strong> ·{" "}
                      Batches needed: <strong>{selectedBatches}</strong>
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      onClick={() => setScaleMode("batches")}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                        scaleMode === "batches"
                          ? "bg-palm text-white"
                          : "border border-sand-200 text-cocoa hover:bg-sand-50"
                      }`}
                    >
                      <Scale size={13} /> Full Batches ({selectedBatches * selectedYield} pcs)
                    </button>
                    <button
                      type="button"
                      onClick={() => setScaleMode("exact")}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                        scaleMode === "exact"
                          ? "bg-palm text-white"
                          : "border border-sand-200 text-cocoa hover:bg-sand-50"
                      }`}
                    >
                      Exact ({selectedItem.qtyOrdered} pcs)
                    </button>
                  </div>
                </div>

                {selectedRecipeInfo.recipe.length === 0 ? (
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3 text-xs text-amber-950">
                    <p className="font-semibold">
                      No recipe linked to &ldquo;{selectedItem.name}&rdquo; yet.
                    </p>
                    <p className="text-amber-900/80">
                      Start from your Chocolate Chip Coqui base cookie dough recipe (then add flavor mix-ins like peanut butter cups or marshmallows) or build from scratch.
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {baseCookieProduct && selectedItem.kind === "cookie_flavor" && (
                        <button
                          type="button"
                          onClick={() => {
                            setCustomRecipes((prev) => ({
                              ...prev,
                              [selectedItem.key]: baseCookieProduct.recipe.map((r) => ({ ...r })),
                            }));
                            setEditingRecipe(true);
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-palm px-3 py-2 text-xs font-semibold text-white hover:opacity-95"
                        >
                          <Copy size={13} /> Copy Base Cookie Dough ({baseCookieProduct.name})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setCustomRecipes((prev) => ({ ...prev, [selectedItem.key]: prev[selectedItem.key] || [] }));
                          setEditingRecipe(true);
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3 py-2 text-xs font-semibold text-amber-950"
                      >
                        <Plus size={13} /> Build Recipe Manually
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto rounded-xl border border-sand-100">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-sand-50 text-[10px] font-bold uppercase tracking-wider text-cocoa-muted">
                          <tr>
                            <th className="px-3 py-2">Ingredient</th>
                            <th className="px-3 py-2 text-right">1 Batch ({selectedYield})</th>
                            <th className="px-3 py-2 text-right">Need ({selectedTargetUnits})</th>
                            <th className="px-3 py-2 text-right">On Hand</th>
                            <th className="px-3 py-2 text-right">Status</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-sand-100">
                          {scaledIngredients.map((row) => (
                            <tr key={row.inventoryItemId}>
                              <td className="px-3 py-2 font-medium text-cocoa">{row.name}</td>
                              <td className="px-3 py-2 text-right text-cocoa-muted tabular-nums">
                                {fmtAmount(row.perBatch)} {row.unit}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-cocoa tabular-nums">
                                {fmtAmount(row.totalNeeded)} {row.unit}
                              </td>
                              <td className="px-3 py-2 text-right text-cocoa-muted tabular-nums">
                                {fmtAmount(row.onHand)} {row.unit}
                              </td>
                              <td className="px-3 py-2 text-right">
                                {row.ok ? (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-mid-green-light/20 px-2 py-0.5 text-[10px] font-bold text-mid-green">
                                    <CheckCircle2 size={11} /> OK
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 rounded-full bg-hibiscus/10 px-2 py-0.5 text-[10px] font-bold text-hibiscus">
                                    <AlertTriangle size={11} /> -{fmtAmount(row.short)} {row.unit}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-cocoa-muted">
                        Source: {selectedRecipeInfo.source === "custom" ? "Custom Flavor Recipe (saved)" : "Linked Product Recipe"}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!customRecipes[selectedItem.key]) {
                            setCustomRecipes((prev) => ({
                              ...prev,
                              [selectedItem.key]: selectedRecipeInfo.recipe.map((r) => ({ ...r })),
                            }));
                          }
                          setEditingRecipe((v) => !v);
                        }}
                        className="rounded-lg border border-sand-200 px-2.5 py-1 text-xs font-semibold text-palm hover:bg-sand-50"
                      >
                        {editingRecipe ? "Done Editing" : "Customize Flavor Recipe"}
                      </button>
                    </div>
                  </>
                )}

                {editingRecipe && (
                  <div className="rounded-xl border border-sand-200 bg-sand-50 p-3 space-y-2.5 text-xs">
                    <div className="font-bold text-cocoa">Edit Ingredients per 1 Cookie / Unit</div>
                    {(customRecipes[selectedItem.key] || []).map((line, idx) => {
                      const inv = websiteInventory.find((i) => i.id === line.inventoryItemId);
                      return (
                        <div key={`${line.inventoryItemId}-${idx}`} className="flex items-center gap-2">
                          <span className="flex-1 truncate font-medium text-cocoa">
                            {inv?.name || line.inventoryItemId} ({inv?.unit || ""})
                          </span>
                          <input
                            type="number"
                            min={0}
                            step="0.001"
                            value={line.qtyPerUnit}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value) || 0);
                              setCustomRecipes((prev) => {
                                const list = [...(prev[selectedItem.key] || [])];
                                list[idx] = { ...list[idx], qtyPerUnit: val };
                                return { ...prev, [selectedItem.key]: list };
                              });
                            }}
                            className="w-24 rounded-lg border border-sand-300 bg-white px-2 py-1 text-right"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setCustomRecipes((prev) => ({
                                ...prev,
                                [selectedItem.key]: (prev[selectedItem.key] || []).filter((_, i) => i !== idx),
                              }));
                            }}
                            className="rounded p-1 text-hibiscus hover:bg-hibiscus/10"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    })}

                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-sand-200">
                      <select
                        value={newIngId}
                        onChange={(e) => setNewIngId(e.target.value)}
                        className="flex-1 min-w-[160px] rounded-lg border border-sand-300 bg-white px-2 py-1.5"
                      >
                        <option value="">+ Add ingredient from inventory…</option>
                        {websiteInventory.map((inv) => (
                          <option key={inv.id} value={inv.id}>
                            {inv.name} ({inv.unit})
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="0.0001"
                        step="0.001"
                        value={newIngQty}
                        onChange={(e) => setNewIngQty(e.target.value)}
                        className="w-24 rounded-lg border border-sand-300 bg-white px-2 py-1.5 text-right"
                        placeholder="qty/unit"
                      />
                      <button
                        type="button"
                        disabled={!newIngId}
                        onClick={() => {
                          if (!newIngId) return;
                          const qty = Math.max(0.0001, Number(newIngQty) || 0.01);
                          setCustomRecipes((prev) => ({
                            ...prev,
                            [selectedItem.key]: [
                              ...(prev[selectedItem.key] || []),
                              { inventoryItemId: newIngId, qtyPerUnit: qty },
                            ],
                          }));
                          setNewIngId("");
                        }}
                        className="rounded-lg bg-palm px-3 py-1.5 font-semibold text-white disabled:opacity-40"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
