import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Image as ImageIcon,
  MapPin,
  Megaphone,
  PackageCheck,
  Plus,
  Printer,
  RefreshCw,
  Share2,
  ShieldCheck,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  Users,
  Zap,
} from "lucide-react";
import { useStore } from "../context/StoreContext";
import { useToast } from "../components/ui/Toast";
import { useConfirm } from "../components/ui/ConfirmDialog";
import { NumberInput } from "../components/ui/NumberInput";
import type {
  MarketItem,
  StorefrontMode,
  WeeklyDrop,
  WeeklyDropAnalytics,
  WeeklyDropFlavor,
  WeeklyDropItem,
  WeeklyDropLineItem,
  WeeklyDropOrder,
  WeeklyDropPack,
  WeeklyDropSubscriber,
  WeeklyDropTheme,
} from "../types";
import {
  createWeeklyDropApi,
  deleteWeeklyDropApi,
  fetchMarketItems,
  fetchPaymentHealthApi,
  fetchWeeklyDropAnalyticsApi,
  fetchWeeklyDropOrdersApi,
  fetchWeeklyDropPreviewTokenApi,
  fetchWeeklyDropsApi,
  fetchWeeklyDropSubscribersApi,
  type PaymentHealthResponse,
  updateStorefrontModeApi,
  updateWeeklyDropApi,
  uploadImage,
} from "../utils/api";
import { calcRecipeCost } from "../utils/cost";
import { preparePhotoForUpload } from "../utils/imageUpload";
import { formatCents } from "../utils/marketPos";
import {
  calcWeeklyDropItemEconomics,
  DEFAULT_COSTING_SETTINGS,
  summarizeWeeklyDropProjection,
} from "../utils/profitability";
import {
  buildFacebookPostCopy,
  buildMapsUrl,
  collectWeeklyDropPostPhotos,
  combineLocalDateTime,
  createBlankWeeklyDrop,
  createChristmasDec20Preset,
  createCookieBoxItem,
  createFlashSaleDrop,
  DEFAULT_COOKIE_BOX_FLAVORS,
  formatFlavorSelections,
  formatTimeLabel,
  SCHEDULE_TIME_OPTIONS,
  splitLocalDateTime,
  sumFlavorTotals,
  type WeeklyPostPhoto,
} from "../utils/weeklyDrop";
import { formatCurrency } from "../utils/format";

type SubTab = "builder" | "facebook" | "runsheet" | "waitlist";

const MODE_OPTIONS: { id: StorefrontMode; label: string; desc: string }[] = [
  {
    id: "weekly_only",
    label: "Weekly Drop Only",
    desc: "order.html redirects to weekly.html · Custom quotes stay open",
  },
  {
    id: "both",
    label: "Both Live",
    desc: "Weekly Drop + Full Menu both open",
  },
  {
    id: "full_menu",
    label: "Full Menu",
    desc: "Standard catalog ordering only",
  },
];

const FIELD_LABEL = "flex min-w-0 flex-col gap-1.5 text-xs font-semibold text-cocoa";
const FIELD_INPUT =
  "w-full max-w-full min-w-0 min-h-[44px] appearance-none box-border rounded-xl border border-sand-200 bg-sand-50 px-3 py-2 text-sm text-cocoa focus:border-palm focus:bg-white focus:outline-none";
const SCHEDULE_INPUT =
  "w-full max-w-full min-w-0 min-h-[44px] appearance-none box-border rounded-xl border border-sand-200 bg-white px-3 py-2 text-sm text-cocoa focus:border-palm focus:outline-none";
const ITEM_INPUT =
  "w-full max-w-full min-w-0 min-h-[38px] appearance-none box-border rounded-lg border border-sand-200 bg-white px-2.5 py-2 text-xs text-cocoa focus:border-palm focus:outline-none";

/**
 * Paired Date + Time selector so iOS Safari/PWA never renders overflowing
 * native datetime-local widgets or cramped columns.
 */
function DateTimeField({
  label,
  hint,
  isoValue,
  onChangeIso,
}: {
  label: string;
  hint?: string;
  isoValue: string;
  onChangeIso: (nextIso: string) => void;
}) {
  const { date, time } = splitLocalDateTime(isoValue);
  const hasPreset = SCHEDULE_TIME_OPTIONS.some((opt) => opt.value === time);

  const handleUpdate = (nextDate: string, nextTime: string) => {
    const combined = combineLocalDateTime(nextDate, nextTime);
    if (combined) onChangeIso(combined);
  };

  return (
    <div className="min-w-0 rounded-xl border border-sand-200 bg-sand-50/70 p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-xs font-bold text-cocoa">{label}</span>
        {hint && <span className="text-[11px] font-medium text-cocoa-muted">{hint}</span>}
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_136px]">
        <label className={FIELD_LABEL}>
          <span>Date</span>
          <input
            type="date"
            value={date}
            onChange={(e) => handleUpdate(e.target.value, time)}
            className={SCHEDULE_INPUT}
          />
        </label>
        <label className={FIELD_LABEL}>
          <span>Time</span>
          <select
            value={time}
            onChange={(e) => handleUpdate(date, e.target.value)}
            className={SCHEDULE_INPUT}
          >
            {!hasPreset && time && (
              <option value={time}>{formatTimeLabel(time)}</option>
            )}
            {SCHEDULE_TIME_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}

function DollarInput({
  cents,
  onChangeCents,
  step = "0.5",
  min = 0,
  className = ITEM_INPUT,
}: {
  cents: number;
  onChangeCents: (next: number) => void;
  step?: string;
  min?: number;
  className?: string;
}) {
  const [text, setText] = useState(() => (cents / 100).toFixed(2));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setText((cents / 100).toFixed(2));
    }
  }, [cents, focused]);

  return (
    <input
      type="number"
      step={step}
      min={min}
      value={text}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        const parsed = parseFloat(text);
        const clean = Number.isFinite(parsed) ? Math.max(min, parsed) : cents / 100;
        const nextCents = Math.round(clean * 100);
        onChangeCents(nextCents);
        setText((nextCents / 100).toFixed(2));
      }}
      onChange={(e) => {
        const val = e.target.value;
        setText(val);
        const parsed = parseFloat(val);
        if (Number.isFinite(parsed) && parsed >= min) {
          onChangeCents(Math.round(parsed * 100));
        }
      }}
      className={className}
    />
  );
}

export default function WeeklySale() {
  const { products, inventory, costingSettings } = useStore();
  const effectiveSettings = costingSettings ?? DEFAULT_COSTING_SETTINGS;
  const toast = useToast();
  const confirm = useConfirm();

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [storefrontMode, setStorefrontMode] = useState<StorefrontMode>("weekly_only");
  const [drops, setDrops] = useState<WeeklyDrop[]>([]);
  const [marketBakeryItems, setMarketBakeryItems] = useState<MarketItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [draft, setDraft] = useState<WeeklyDrop | null>(null);
  const [isNewUnsaved, setIsNewUnsaved] = useState(false);
  const [expandedItems, setExpandedItems] = useState<Record<string, boolean>>({});
  const [compactItems, setCompactItems] = useState(false);
  const [editingCompact, setEditingCompact] = useState<Record<string, boolean>>({});
  const [showSpanishCopy, setShowSpanishCopy] = useState(false);
  const [heroUploading, setHeroUploading] = useState(false);
  const [heroError, setHeroError] = useState<string | null>(null);
  const [loadedSnapshot, setLoadedSnapshot] = useState<string>("");
  const [serverStaleAt, setServerStaleAt] = useState<string | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [healthBusy, setHealthBusy] = useState(false);
  const [healthData, setHealthData] = useState<PaymentHealthResponse | null>(null);
  const [flavorUploadingKey, setFlavorUploadingKey] = useState<string | null>(null);

  const handleCheckPaymentHealth = async () => {
    setHealthOpen(true);
    setHealthBusy(true);
    try {
      const res = await fetchPaymentHealthApi();
      setHealthData(res);
    } catch (err: any) {
      toast.error(err?.message || "Could not check payment health");
    } finally {
      setHealthBusy(false);
    }
  };

  const isDirty = useMemo(() => {
    if (!draft || isNewUnsaved) return false;
    return loadedSnapshot !== "" && JSON.stringify(draft) !== loadedSnapshot;
  }, [draft, isNewUnsaved, loadedSnapshot]);

  const handleFlavorPhotoUpload = async (
    itemIdx: number,
    flavors: WeeklyDropFlavor[],
    fIdx: number,
    file: File | undefined | null
  ) => {
    if (!file) return;
    const key = `${itemIdx}_${fIdx}`;
    setFlavorUploadingKey(key);
    try {
      const prepared = await preparePhotoForUpload(file, { maxDimension: 800 });
      const { url } = await uploadImage(prepared);
      const next = flavors.map((x, i) => (i === fIdx ? { ...x, image_url: url } : x));
      updateItem(itemIdx, { flavors_json: JSON.stringify(next) });
      toast.success("Flavor photo uploaded — click Save to keep it.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Photo upload failed");
    } finally {
      setFlavorUploadingKey(null);
    }
  };

  const handleHeroUpload = async (file: File | undefined | null) => {
    if (!file) return;
    setHeroError(null);
    setHeroUploading(true);
    try {
      const prepared = await preparePhotoForUpload(file, { maxDimension: 1600 });
      const { url } = await uploadImage(prepared);
      setDraft((d) => (d ? { ...d, hero_image_url: url } : d));
    } catch (err) {
      setHeroError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setHeroUploading(false);
    }
  };

  const [subTab, setSubTab] = useState<SubTab>("builder");
  const [fbLang, setFbLang] = useState<"en" | "es">("en");
  const [includeFamilyWelcome, setIncludeFamilyWelcome] = useState(true);
  const [downloadingPhotos, setDownloadingPhotos] = useState(false);
  const [fbCopied, setFbCopied] = useState<"post" | "facebook" | "marketplace" | null>(null);
  const [runSheetOrders, setRunSheetOrders] = useState<WeeklyDropOrder[]>([]);
  const [subscribers, setSubscribers] = useState<WeeklyDropSubscriber[]>([]);
  const [subscriberCount, setSubscriberCount] = useState(0);
  const [analytics, setAnalytics] = useState<WeeklyDropAnalytics | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [productPickId, setProductPickId] = useState("");
  const [marketPickId, setMarketPickId] = useState("");

  const loadAnalytics = useCallback(async (dropId: string) => {
    if (!dropId) return;
    setLoadingAnalytics(true);
    try {
      const res = await fetchWeeklyDropAnalyticsApi(dropId);
      setAnalytics(res);
    } catch {
      // Keep prior snapshot on transient error
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [res, mktItems] = await Promise.all([
        fetchWeeklyDropsApi(),
        fetchMarketItems(false).catch(() => [] as MarketItem[]),
      ]);
      setStorefrontMode(res.storefront_mode);
      setSubscriberCount(res.subscriber_count);
      setDrops(res.drops);
      setMarketBakeryItems(
        (mktItems || []).filter((m) => m.active && m.department === "bakery")
      );
      if (res.drops.length > 0) {
        const pick =
          res.drops.find((d) => d.id === selectedId) ||
          res.drops.find((d) => d.status === "active" && d.state === "live") ||
          res.drops.find((d) => d.status === "active" && d.state !== "closed") ||
          res.drops.find((d) => d.status === "active") ||
          res.drops[0];
        setSelectedId(pick.id);
        setDraft(structuredClone(pick));
        setLoadedSnapshot(JSON.stringify(pick));
        setServerStaleAt(null);
        setIsNewUnsaved(false);
      } else {
        const blank = createBlankWeeklyDrop();
        setSelectedId(blank.id);
        setDraft(blank);
        setLoadedSnapshot("");
        setServerStaleAt(null);
        setIsNewUnsaved(true);
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to load weekly drops");
    } finally {
      setLoading(false);
    }
  }, [selectedId, toast]);

  useEffect(() => {
    loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Detect edits saved elsewhere (Muse, another device, or another browser tab) on tab focus.
  useEffect(() => {
    if (!draft?.id || isNewUnsaved || saving) return;
    const checkFreshness = async () => {
      if (document.visibilityState === "hidden") return;
      try {
        const res = await fetchWeeklyDropsApi();
        const latest = res.drops.find((d) => d.id === draft.id);
        if (latest?.updated_at && draft.updated_at && latest.updated_at !== draft.updated_at) {
          setServerStaleAt(latest.updated_at);
        }
      } catch {
        // Ignore transient offline errors during background freshness check
      }
    };
    window.addEventListener("focus", checkFreshness);
    document.addEventListener("visibilitychange", checkFreshness);
    return () => {
      window.removeEventListener("focus", checkFreshness);
      document.removeEventListener("visibilitychange", checkFreshness);
    };
  }, [draft?.id, draft?.updated_at, isNewUnsaved, saving]);

  useEffect(() => {
    if (draft && !isNewUnsaved) {
      loadAnalytics(draft.id);
    } else {
      setAnalytics(null);
    }
  }, [draft?.id, isNewUnsaved, loadAnalytics]);

  useEffect(() => {
    if (subTab === "runsheet" && draft && !isNewUnsaved) {
      fetchWeeklyDropOrdersApi(draft.id)
        .then(setRunSheetOrders)
        .catch(() => setRunSheetOrders([]));
    }
    if (subTab === "waitlist") {
      fetchWeeklyDropSubscribersApi()
        .then(setSubscribers)
        .catch(() => setSubscribers([]));
    }
  }, [subTab, draft?.id, isNewUnsaved]);

  const handleModeChange = async (mode: StorefrontMode) => {
    try {
      const updated = await updateStorefrontModeApi(mode);
      setStorefrontMode(updated);
      toast.success(`Storefront switched to ${MODE_OPTIONS.find((m) => m.id === updated)?.label}`);
    } catch (err: any) {
      toast.error(err?.message || "Could not update storefront mode");
    }
  };

  const handleSelectDrop = (id: string) => {
    const found = drops.find((d) => d.id === id);
    if (!found) return;
    setSelectedId(found.id);
    setDraft(structuredClone(found));
    setLoadedSnapshot(JSON.stringify(found));
    setServerStaleAt(null);
    setIsNewUnsaved(false);
  };

  const handleNewWeekDrop = () => {
    const blank = createBlankWeeklyDrop();
    const latestAddr = drops.find((d) => d.pickup_address_full)?.pickup_address_full || "";
    blank.pickup_address_full = latestAddr;
    setSelectedId(blank.id);
    setDraft(blank);
    setIsNewUnsaved(true);
    setSubTab("builder");
  };

  const handleNewFlashSale = () => {
    const flash = createFlashSaleDrop();
    const latestAddr = drops.find((d) => d.pickup_address_full)?.pickup_address_full || "";
    flash.pickup_address_full = latestAddr;
    setSelectedId(flash.id);
    setDraft(flash);
    setIsNewUnsaved(true);
    setIncludeFamilyWelcome(false);
    setSubTab("builder");
    toast.success("Started a Today-Only Flash Sale draft! Add your cupcakes & publish without closing your weekly drop.");
  };

  const handleLoadChristmasPreset = () => {
    const preset = createChristmasDec20Preset(products, marketBakeryItems);
    const latestAddr = drops.find((d) => d.pickup_address_full)?.pickup_address_full || "";
    preset.pickup_address_full = latestAddr;
    setSelectedId(preset.id);
    setDraft(preset);
    setIsNewUnsaved(true);
    setSubTab("builder");
    toast.success("Loaded Dec 14–20 Christmas Menu draft! Review prices, pickup address & publish when ready.");
  };

  const handleSaveDrop = async (targetStatus?: WeeklyDrop["status"]) => {
    if (!draft) return;
    if (!draft.title_en.trim()) {
      toast.error("Please enter an English title for this drop");
      return;
    }
    if (targetStatus === "active" && draft.items.length === 0) {
      toast.error("Add at least 1 baked item before publishing live");
      return;
    }

    setSaving(true);
    try {
      const isStatusOnlyChange =
        !isNewUnsaved &&
        Boolean(targetStatus) &&
        targetStatus !== draft.status &&
        !isDirty;

      const payload: Partial<WeeklyDrop> & { expected_updated_at?: string } = isStatusOnlyChange
        ? {
            status: targetStatus,
            expected_updated_at: draft.updated_at,
          }
        : {
            ...draft,
            status: targetStatus || draft.status,
            ...(isNewUnsaved ? {} : { expected_updated_at: draft.updated_at }),
          };

      const saved = isNewUnsaved
        ? await createWeeklyDropApi(payload)
        : await updateWeeklyDropApi(draft.id, payload);

      toast.success(
        targetStatus === "active"
          ? isStatusOnlyChange
            ? "Weekly drop is now LIVE! (Items kept untouched)"
            : "Weekly drop is now LIVE!"
          : targetStatus === "closed"
            ? "Weekly drop closed."
            : "Weekly drop saved."
      );
      setIsNewUnsaved(false);
      setSelectedId(saved.id);
      setDraft(structuredClone(saved));
      setLoadedSnapshot(JSON.stringify(saved));
      setServerStaleAt(null);
      const res = await fetchWeeklyDropsApi();
      setDrops(res.drops);
      setStorefrontMode(res.storefront_mode);
      setSubscriberCount(res.subscriber_count);
    } catch (err: any) {
      if (err?.status === 409) {
        const srvAt = err?.body?.server_updated_at || "newer version";
        setServerStaleAt(srvAt);
        toast.error("This drop was updated somewhere else — click Reload Latest before saving.");
      } else {
        toast.error(err?.message || "Could not save weekly drop");
      }
    } finally {
      setSaving(false);
    }
  };

  const buildPreviewUrl = async (): Promise<string | null> => {
    if (!draft) return null;
    if (isNewUnsaved) {
      toast.error("Save Draft first to generate a private preview link.");
      return null;
    }
    if (draft.status === "active" && draft.state === "live") {
      return activeDropCount > 1
        ? `${baseStorefrontUrl}?drop=${encodeURIComponent(draft.id)}`
        : baseStorefrontUrl;
    }
    const res = await fetchWeeklyDropPreviewTokenApi(draft.id);
    const sep = baseStorefrontUrl.includes("?") ? "&" : "?";
    return `${baseStorefrontUrl}${sep}drop=${encodeURIComponent(draft.id)}&preview=${encodeURIComponent(res.token)}&preview_state=live`;
  };

  const handleOpenPreview = async () => {
    if (!draft) return;
    if (isDirty) {
      toast.success("Opening saved preview — click Save Draft first to preview unsaved edits.");
    }
    setPreviewBusy(true);
    try {
      const url = await buildPreviewUrl();
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    } catch (err: any) {
      toast.error(err?.message || "Could not open preview link");
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleCopyPreviewLink = async () => {
    if (!draft) return;
    setPreviewBusy(true);
    try {
      const url = await buildPreviewUrl();
      if (!url) return;
      const absUrl = url.startsWith("http") ? url : `${window.location.origin}${url}`;
      await navigator.clipboard.writeText(absUrl);
      toast.success(
        draft.status === "active"
          ? "Live link copied!"
          : "Private 24-hour preview link copied — safe to share with Rebecca!"
      );
    } catch (err: any) {
      toast.error(err?.message || "Could not copy preview link");
    } finally {
      setPreviewBusy(false);
    }
  };

  const handleDeleteDrop = async () => {
    if (!draft) return;
    if (isNewUnsaved) {
      await loadAll();
      return;
    }
    const ok = await confirm({
      title: "Delete or archive this drop?",
      message: "Drafts with no orders will be deleted permanently. Drops with orders will be archived.",
      confirmLabel: "Continue",
      danger: true,
    });
    if (!ok) return;
    try {
      await deleteWeeklyDropApi(draft.id);
      toast.success("Weekly drop removed");
      setSelectedId("");
      await loadAll();
    } catch (err: any) {
      toast.error(err?.message || "Could not delete drop");
    }
  };

  const addItemFromProduct = () => {
    if (!draft || !productPickId) return;
    const prod = products.find((p) => p.id === productPickId);
    if (!prod) return;
    const recipeCostDollars = calcRecipeCost(prod.recipe || [], inventory);
    const materialCostCents = Math.max(
      0,
      Math.round((recipeCostDollars > 0 ? recipeCostDollars : Number(prod.cost) || 0) * 100),
    );
    const newItem: WeeklyDropItem = {
      id: `${draft.id}_it_${Date.now().toString(36)}`,
      product_id: prod.id,
      name_en: prod.name,
      name_es: prod.name_es || prod.name,
      description_en: prod.description || "",
      description_es: prod.description_es || prod.description || "",
      price_cents: Math.round((Number(prod.price) || 0) * 100),
      unit_label_en: "",
      unit_label_es: "",
      image_url: prod.image_url || null,
      max_qty: 24,
      max_per_order: 4,
      sort_order: draft.items.length,
      material_cost_cents: materialCostCents,
      packaging_cost_cents: Math.max(0, Math.round(Number(prod.packaging_cost_cents) || 0)),
      label_cost_cents: Math.max(0, Math.round(Number(prod.label_cost_cents) || 0)),
      overhead_cost_cents: Math.max(0, Math.round(Number(prod.overhead_cost_cents) || 0)),
      labor_minutes: Math.max(0, Number(prod.labor_minutes) || 0),
      batch_yield: Math.max(1, Math.round(Number(prod.batch_yield) || 1)),
    };
    setDraft({ ...draft, items: [...draft.items, newItem] });
    setProductPickId("");
  };

  const addItemFromMarket = () => {
    if (!draft || !marketPickId) return;
    const mkt = marketBakeryItems.find((m) => m.id === marketPickId);
    if (!mkt) return;
    let materialCostCents = Math.max(0, Math.round(Number(mkt.material_cost_cents) || 0));
    if (materialCostCents === 0 && mkt.source_product_id) {
      const linked = products.find((p) => p.id === mkt.source_product_id);
      if (linked) {
        const recipeCost = calcRecipeCost(linked.recipe || [], inventory);
        materialCostCents = Math.max(
          0,
          Math.round((recipeCost > 0 ? recipeCost : Number(linked.cost) || 0) * 100),
        );
      }
    }
    const newItem: WeeklyDropItem = {
      id: `${draft.id}_mkt_${Date.now().toString(36)}`,
      product_id: mkt.source_product_id || null,
      name_en: mkt.name,
      name_es: mkt.name,
      description_en: mkt.public_description || "",
      description_es: mkt.public_description_es || mkt.public_description || "",
      price_cents: Math.max(100, Number(mkt.price_cents) || 500),
      unit_label_en: "",
      unit_label_es: "",
      image_url: mkt.image_url || null,
      max_qty: 24,
      max_per_order: 4,
      sort_order: draft.items.length,
      material_cost_cents: materialCostCents,
      packaging_cost_cents: Math.max(0, Math.round(Number(mkt.packaging_cost_cents) || 0)),
      label_cost_cents: Math.max(0, Math.round(Number(mkt.label_cost_cents) || 0)),
      overhead_cost_cents: 0,
      labor_minutes: Math.max(0, Number(mkt.labor_minutes) || 0),
      batch_yield: Math.max(1, Math.round(Number(mkt.batch_yield) || 1)),
    };
    setDraft({ ...draft, items: [...draft.items, newItem] });
    setMarketPickId("");
  };

  const addCustomItem = () => {
    if (!draft) return;
    const id = `${draft.id}_it_${Date.now().toString(36)}`;
    const newItem: WeeklyDropItem = {
      id,
      product_id: null,
      name_en: "Weekly Special",
      name_es: "Especial de la Semana",
      description_en: "",
      description_es: "",
      price_cents: 1200,
      unit_label_en: "4-pack",
      unit_label_es: "Paquete de 4",
      image_url: null,
      max_qty: 24,
      max_per_order: 4,
      sort_order: draft.items.length,
      material_cost_cents: 0,
      packaging_cost_cents: 0,
      label_cost_cents: 0,
      overhead_cost_cents: 0,
      labor_minutes: 0,
      batch_yield: 1,
    };
    setExpandedItems((prev) => ({ ...prev, [id]: true }));
    setDraft({ ...draft, items: [...draft.items, newItem] });
  };

  const updateItem = (idx: number, patch: Partial<WeeklyDropItem>) => {
    if (!draft) return;
    const next = draft.items.map((it, i) => (i === idx ? { ...it, ...patch } : it));
    setDraft({ ...draft, items: next });
  };

  const addCookieBoxItem = () => {
    if (!draft) return;
    const boxItem = createCookieBoxItem({ sortOrder: draft.items.length });
    setExpandedItems((prev) => ({ ...prev, [boxItem.id]: true }));
    setDraft({ ...draft, items: [...draft.items, boxItem] });
  };

  const parseItemFlavors = (raw?: string | null): WeeklyDropFlavor[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const parseItemPacks = (raw?: string | null): WeeklyDropPack[] => {
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };

  const removeItem = (idx: number) => {
    if (!draft) return;
    setDraft({ ...draft, items: draft.items.filter((_, i) => i !== idx) });
  };

  const activeDropCount = useMemo(
    () => drops.filter((d) => d.status === "active" && d.state !== "closed").length,
    [drops]
  );

  const isSameDayFlashDraft = Boolean(
    draft?.closes_at && splitLocalDateTime(draft.closes_at).date === draft.pickup_date
  );

  const fbKit = useMemo(() => {
    if (!draft) {
      return {
        postText: "",
        firstComment: "https://muy-rico.com/weekly",
        facebookLink: "https://muy-rico.com/weekly?utm_source=facebook",
        marketplaceLink: "https://muy-rico.com/weekly?utm_source=marketplace",
      };
    }
    const pinToDropId = Boolean(
      !isNewUnsaved && draft.id && (activeDropCount > 1 || isSameDayFlashDraft)
    );
    return buildFacebookPostCopy(
      draft,
      draft.items,
      fbLang,
      3,
      includeFamilyWelcome,
      pinToDropId
    );
  }, [draft, fbLang, includeFamilyWelcome, isNewUnsaved, activeDropCount, isSameDayFlashDraft]);

  const postPhotos = useMemo(
    () => (draft ? collectWeeklyDropPostPhotos(draft, draft.items) : []),
    [draft]
  );

  const downloadSinglePhoto = async (photo: WeeklyPostPhoto) => {
    try {
      const res = await fetch(photo.url, { mode: "cors" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = photo.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
    } catch {
      window.open(photo.url, "_blank", "noopener,noreferrer");
    }
  };

  const downloadAllPhotos = async () => {
    if (!postPhotos.length || downloadingPhotos) return;
    setDownloadingPhotos(true);
    try {
      for (const photo of postPhotos) {
        await downloadSinglePhoto(photo);
        await new Promise((r) => setTimeout(r, 180));
      }
      toast.success(`Downloaded ${postPhotos.length} post photos!`);
    } finally {
      setDownloadingPhotos(false);
    }
  };

  const shareOrSaveAllPhotos = async () => {
    if (!postPhotos.length || downloadingPhotos) return;
    setDownloadingPhotos(true);
    try {
      const files: File[] = [];
      for (const photo of postPhotos) {
        const res = await fetch(photo.url, { mode: "cors" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        files.push(new File([blob], photo.filename, { type: blob.type || "image/jpeg" }));
      }
      const nav = navigator as Navigator & {
        canShare?: (data: ShareData) => boolean;
      };
      if (typeof nav.share === "function" && nav.canShare?.({ files })) {
        await nav.share({
          files,
          title: draft?.title_en || "Muy Rico Weekly Bake Drop",
        });
        toast.success("Photos ready in Share Sheet!");
        return;
      }
      // Fallback for desktop browsers without Web Share files support
      for (let i = 0; i < files.length; i++) {
        const objUrl = URL.createObjectURL(files[i]);
        const a = document.createElement("a");
        a.href = objUrl;
        a.download = files[i].name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
        await new Promise((r) => setTimeout(r, 150));
      }
      toast.success(`Downloaded ${files.length} post photos!`);
    } catch (err) {
      if ((err as Error)?.name === "AbortError") return;
      toast.error("Could not bundle photos — try downloading individually below");
    } finally {
      setDownloadingPhotos(false);
    }
  };

  const copyText = async (text: string, which: "post" | "facebook" | "marketplace") => {
    try {
      await navigator.clipboard.writeText(text);
      setFbCopied(which);
      toast.success(
        which === "post"
          ? "Facebook post copied!"
          : which === "facebook"
            ? "Facebook link copied!"
            : "Marketplace link copied!"
      );
      setTimeout(() => setFbCopied(null), 2000);
    } catch {
      toast.error("Copy failed — select and copy manually");
    }
  };

  const groupedRunSheet = useMemo(() => {
    const activeOrders = runSheetOrders.filter((o) => o.status !== "cancelled");
    const pickup = activeOrders.filter((o) => o.fulfillment_type === "pickup" || !o.fulfillment_type);
    const meetup = activeOrders.filter((o) => o.fulfillment_type === "meetup");
    const delivery = activeOrders.filter((o) => o.fulfillment_type === "delivery");
    const allLines: WeeklyDropLineItem[] = [];
    for (const o of activeOrders) {
      try {
        const parsed = JSON.parse(o.items_json);
        if (Array.isArray(parsed)) allLines.push(...parsed);
      } catch {}
    }
    const bakeTotals = sumFlavorTotals(allLines, "en");
    const totalCookies = bakeTotals.reduce((s, r) => s + r.qty, 0);
    return { pickup, meetup, delivery, total: activeOrders.length, bakeTotals, totalCookies };
  }, [runSheetOrders]);

  const dropProjection = useMemo(
    () =>
      draft
        ? summarizeWeeklyDropProjection(draft.items, products, inventory, effectiveSettings)
        : null,
    [draft, products, inventory, effectiveSettings]
  );

  if (loading && !draft) {
    return (
      <div className="rounded-2xl border border-sand-200 bg-white p-8 text-center text-sm text-cocoa-muted">
        Loading weekly sale manager…
      </div>
    );
  }

  const baseStorefrontUrl =
    window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
      ? "/weekly.html"
      : "https://muy-rico.com/weekly";
  const storefrontUrl =
    !isNewUnsaved && draft?.id && (activeDropCount > 1 || draft.state !== "live")
      ? `${baseStorefrontUrl}?drop=${encodeURIComponent(draft.id)}`
      : baseStorefrontUrl;

  return (
    <div className="space-y-5 pb-14">
      {serverStaleAt && (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 p-3.5 text-xs text-amber-950 shadow-sm sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <strong className="font-bold">Newer version saved elsewhere.</strong>{" "}
            This drop changed in D1 ({serverStaleAt}) since this tab opened. Saving is blocked until you reload so newer photos or items aren&apos;t overwritten.
          </div>
          <button
            type="button"
            onClick={() => loadAll()}
            className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-amber-400 bg-white px-3 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
          >
            <RefreshCw size={13} /> Reload Latest
          </button>
        </div>
      )}

      {/* Top Storefront Mode & Quick Launch Actions */}
      <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5 space-y-3.5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <div className="text-xs font-bold uppercase tracking-wider text-cocoa-muted">
              Storefront Ordering Mode
            </div>
            <p className="mt-0.5 text-xs text-cocoa-muted">
              Keep everyday ordering closed while rotating weekly drops, then flip back to Full Menu whenever you&apos;re ready.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 lg:shrink-0">
            {draft && !isNewUnsaved && draft.status !== "active" ? (
              <>
                <button
                  type="button"
                  disabled={previewBusy}
                  onClick={handleOpenPreview}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-palm/40 bg-palm/5 px-3 py-2 text-xs font-semibold text-palm hover:bg-palm/10 disabled:opacity-50"
                >
                  <ExternalLink size={14} /> {previewBusy ? "Opening…" : "Preview Draft"}
                </button>
                <button
                  type="button"
                  disabled={previewBusy}
                  onClick={handleCopyPreviewLink}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50 disabled:opacity-50"
                  title="Copy private 24-hour preview link"
                >
                  <Copy size={13} /> Copy Preview Link
                </button>
              </>
            ) : (
              <a
                href={storefrontUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3 py-2 text-xs font-semibold text-palm hover:bg-sand-50"
              >
                <ExternalLink size={14} /> Preview /weekly
              </a>
            )}
            <button
              type="button"
              disabled={healthBusy}
              onClick={handleCheckPaymentHealth}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50 disabled:opacity-50"
            >
              <ShieldCheck size={14} className={healthData ? (healthData.ok ? "text-emerald-600" : "text-hibiscus") : "text-palm"} />
              {healthBusy ? "Checking…" : "Payment Health"}
            </button>
            <button
              type="button"
              onClick={handleLoadChristmasPreset}
              className="inline-flex items-center gap-1.5 rounded-xl border border-palm/30 bg-palm/10 px-3 py-2 text-xs font-semibold text-palm hover:bg-palm/15"
            >
              <Sparkles size={14} /> Load Dec 14–20 Christmas Menu
            </button>
            <button
              type="button"
              onClick={handleNewFlashSale}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
            >
              <Zap size={14} /> New Flash Sale (Today)
            </button>
            <button
              type="button"
              onClick={handleNewWeekDrop}
              className="inline-flex items-center gap-1.5 rounded-xl bg-coral px-3.5 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95"
            >
              <Plus size={15} /> New Week Drop
            </button>
          </div>
        </div>

        {healthOpen && (
          <div className="rounded-xl border border-sand-200 bg-sand-50/70 p-3.5 space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {healthBusy ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-sand-200 px-2.5 py-1 font-semibold text-cocoa">
                    <RefreshCw size={12} className="animate-spin" /> Checking Stripe &amp; PayPal…
                  </span>
                ) : healthData?.ok ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-100 px-2.5 py-1 font-semibold text-emerald-900">
                    <ShieldCheck size={13} /> All Payment Systems Healthy
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-hibiscus/15 px-2.5 py-1 font-semibold text-hibiscus">
                    <AlertTriangle size={13} /> Action Needed
                  </span>
                )}
                {healthData && (
                  <span className="text-cocoa-muted">
                    Checked {new Date(healthData.checked_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={healthBusy}
                  onClick={handleCheckPaymentHealth}
                  className="inline-flex items-center gap-1 rounded-lg border border-sand-200 bg-white px-2.5 py-1 font-semibold text-cocoa hover:bg-sand-50 disabled:opacity-50"
                >
                  <RefreshCw size={12} /> Recheck
                </button>
                <button
                  type="button"
                  onClick={() => setHealthOpen(false)}
                  className="rounded-lg px-2 py-1 font-semibold text-cocoa-muted hover:text-cocoa"
                >
                  Close
                </button>
              </div>
            </div>

            {healthData && (
              <>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  <div className="rounded-lg border border-sand-200 bg-white p-2.5">
                    <div className="font-semibold text-cocoa-muted">Stripe API &amp; Wallets</div>
                    <div className="mt-1 font-bold text-cocoa">
                      {healthData.checkout.stripe?.api_ok ? "Connected" : "Issue Detected"}
                    </div>
                    <div className="mt-1 space-y-0.5 text-[11px] text-cocoa-muted">
                      {(healthData.checkout.stripe?.domains || []).map((d) => (
                        <div key={d.domain_name}>
                          {d.domain_name}: Apple Pay <strong>{d.apple_pay}</strong> · GPay <strong>{d.google_pay}</strong>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-lg border border-sand-200 bg-white p-2.5">
                    <div className="font-semibold text-cocoa-muted">PayPal / Venmo</div>
                    <div className="mt-1 font-bold text-cocoa">
                      {healthData.checkout.paypal?.status === "paused"
                        ? "Paused (Hidden)"
                        : healthData.checkout.paypal?.status === "active"
                          ? "Active"
                          : "Error"}
                    </div>
                    <div className="mt-1 text-[11px] text-cocoa-muted">
                      {healthData.checkout.paypal?.status === "paused"
                        ? "PAYPAL_ENABLED=0 while account limitation clears"
                        : healthData.checkout.paypal?.auth_ok
                          ? "OAuth token check passed"
                          : "OAuth token check failed"}
                    </div>
                  </div>
                  <div className="rounded-lg border border-sand-200 bg-white p-2.5">
                    <div className="font-semibold text-cocoa-muted">Stuck in Checkout (15m+)</div>
                    <div className={`mt-1 text-base font-bold ${healthData.stuck_orders_count > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                      {healthData.stuck_orders_count}
                    </div>
                    <div className="text-[11px] text-cocoa-muted">
                      Unpaid orders retained 24h in Orders → Awaiting Payment
                    </div>
                  </div>
                </div>

                {Array.isArray(healthData.checkout.issues) && healthData.checkout.issues.length > 0 && (
                  <div className="rounded-lg border border-hibiscus/30 bg-hibiscus/10 p-2.5 text-hibiscus">
                    <div className="font-bold">Issues:</div>
                    <ul className="mt-1 list-disc pl-4 space-y-0.5">
                      {healthData.checkout.issues.map((issue, i) => (
                        <li key={i}>{issue}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {healthData.recent_alerts.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-cocoa-muted">Recent Payment Alerts (last 7 days)</div>
                    <div className="max-h-40 overflow-y-auto rounded-lg border border-sand-200 bg-white divide-y divide-sand-100">
                      {healthData.recent_alerts.map((al) => (
                        <div key={al.id} className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 text-[11px]">
                          <div className="min-w-0">
                            <span className="font-bold text-cocoa">{al.kind.replace(/_/g, " ")}</span>
                            {al.entity_id != null && <span className="ml-1 text-cocoa-muted">#{al.entity_id}</span>}
                            {al.customer_name && <span className="ml-1 text-cocoa">· {al.customer_name}</span>}
                            {al.error_message && <span className="ml-1 text-hibiscus">— {al.error_message}</span>}
                          </div>
                          <span className="shrink-0 text-cocoa-muted">
                            {new Date(al.created_at.replace(" ", "T") + (al.created_at.includes("Z") ? "" : "Z")).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {MODE_OPTIONS.map((opt) => {
            const active = storefrontMode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => handleModeChange(opt.id)}
                className={`rounded-xl border px-3.5 py-2.5 text-left text-xs transition ${
                  active
                    ? "border-palm bg-palm text-white shadow-sm"
                    : "border-sand-200 bg-sand-50 text-cocoa hover:bg-sand-100"
                }`}
              >
                <div className="font-bold">{opt.label}</div>
                <div className={active ? "mt-0.5 text-white/85" : "mt-0.5 text-cocoa-muted"}>
                  {opt.desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Drop Selector + Sub-Tabs */}
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {drops.map((d) => {
            const isSel = draft?.id === d.id && !isNewUnsaved;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => handleSelectDrop(d.id)}
                className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                  isSel
                    ? "border-palm bg-palm text-white"
                    : "border-sand-200 bg-white text-cocoa hover:bg-sand-50"
                }`}
              >
                {d.status === "active" && (
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${isSel ? "bg-emerald-300" : "bg-emerald-500"}`}
                    aria-hidden="true"
                  />
                )}
                {(d.theme === "christmas" || d.resolved_theme === "christmas") && (
                  <span aria-hidden="true">🎄</span>
                )}
                {(d.theme === "new_year" || d.resolved_theme === "new_year") && (
                  <span aria-hidden="true">✨</span>
                )}
                <span className="truncate max-w-[140px]">{d.title_en}</span>
                <span className="opacity-75">· {d.pickup_date} · {d.status.toUpperCase()}</span>
              </button>
            );
          })}
          {activeDropCount > 1 && (
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
              {activeDropCount} sales live on /weekly
            </span>
          )}
          {isNewUnsaved && (
            <span className="rounded-full bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-800">
              New Unsaved Draft
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-1.5 rounded-xl border border-sand-200 bg-white p-1">
          {(
            [
              { id: "builder", label: "Builder & Live", icon: CalendarClock },
              { id: "facebook", label: "FB & Marketplace Kit", icon: Megaphone },
              { id: "runsheet", label: "Run Sheet", icon: Truck },
              { id: "waitlist", label: `Waitlist (${subscriberCount})`, icon: Users },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = subTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSubTab(t.id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active ? "bg-palm text-white" : "text-cocoa-muted hover:bg-sand-50 hover:text-cocoa"
                }`}
              >
                <Icon size={14} /> {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* SUB-TAB 1: BUILDER */}
      {subTab === "builder" && draft && (
        <div className="space-y-5">
          {/* Top Drop Header + Save / Publish Controls */}
          <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <h2 className="truncate font-serif text-lg font-semibold text-cocoa">
                  {draft.title_en || "Weekly Drop"}
                </h2>
                <p className="mt-0.5 text-xs text-cocoa-muted">
                  Status: <strong className="uppercase text-palm">{draft.status}</strong>
                  {draft.state ? ` · Storefront: ${draft.state}` : ""}
                  {typeof draft.paid_order_count === "number" ? ` · ${draft.paid_order_count} paid order(s)` : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveDrop("draft")}
                  className="rounded-xl border border-sand-200 bg-white px-3.5 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50 disabled:opacity-50"
                >
                  Save Draft
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => handleSaveDrop("active")}
                  className="rounded-xl bg-palm px-4 py-2 text-xs font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-50"
                >
                  {draft.status === "active" ? "Save Live Changes" : "Publish Drop Live"}
                </button>
                {draft.status === "active" && (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => handleSaveDrop("closed")}
                    className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    Close Early
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleDeleteDrop}
                  className="rounded-xl border border-red-200 bg-red-50 px-2.5 py-2 text-xs font-semibold text-red-700 hover:bg-red-100"
                  title="Delete or Archive"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            </div>
          </div>

          {/* LIVE TRAFFIC & FUNNEL */}
          {!isNewUnsaved && (
            <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BarChart3 size={16} className="text-palm" />
                  <h3 className="font-serif text-base font-semibold text-cocoa">
                    Live Traffic &amp; Funnel
                  </h3>
                  <span className="text-[11px] text-cocoa-muted">
                    muy-rico.com/weekly (bots filtered)
                  </span>
                </div>
                <button
                  type="button"
                  disabled={loadingAnalytics}
                  onClick={() => loadAnalytics(draft.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-sand-200 bg-sand-50 px-2.5 py-1.5 text-xs font-semibold text-cocoa hover:bg-sand-100 disabled:opacity-50"
                >
                  <RefreshCw size={13} className={loadingAnalytics ? "animate-spin" : ""} />
                  Refresh
                </button>
              </div>

              {!analytics || (analytics.total_views === 0 && analytics.paid_orders === 0) ? (
                <p className="rounded-xl border border-dashed border-sand-200 bg-sand-50 px-4 py-3 text-xs text-cocoa-muted">
                  Tracking is live — views from Facebook, Marketplace, and direct links will show here as people visit{" "}
                  <strong className="text-cocoa">muy-rico.com/weekly</strong>.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 tabular-nums">
                    <div className="rounded-xl border border-sand-200 bg-sand-50/70 px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-cocoa-muted">
                        Visitors
                      </div>
                      <div className="mt-0.5 font-serif text-2xl font-bold text-cocoa">
                        {analytics.unique_visitors}
                      </div>
                      <div className="text-[11px] text-cocoa-muted">
                        {analytics.total_views} views · {analytics.visitors_24h} in last 24h
                      </div>
                    </div>

                    <div className="rounded-xl border border-sand-200 bg-sand-50/70 px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-cocoa-muted">
                        Added to Cart
                      </div>
                      <div className="mt-0.5 font-serif text-2xl font-bold text-cocoa">
                        {analytics.added_to_cart}
                      </div>
                      <div className="text-[11px] text-cocoa-muted">
                        {analytics.unique_visitors > 0
                          ? `${Math.round((analytics.added_to_cart / analytics.unique_visitors) * 100)}% of visitors`
                          : "—"}
                      </div>
                    </div>

                    <div className="rounded-xl border border-sand-200 bg-sand-50/70 px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-cocoa-muted">
                        Started Payment
                      </div>
                      <div className="mt-0.5 font-serif text-2xl font-bold text-cocoa">
                        {analytics.started_checkout}
                      </div>
                      <div className="text-[11px] text-cocoa-muted">
                        Reached checkout
                      </div>
                    </div>

                    <div className="rounded-xl border border-sand-200 bg-palm/5 px-3.5 py-2.5">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-palm">
                        Paid Orders
                      </div>
                      <div className="mt-0.5 font-serif text-2xl font-bold text-palm">
                        {analytics.paid_orders}
                      </div>
                      <div className="text-[11px] text-palm font-medium">
                        {analytics.conversion_pct}% conversion
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[11px] font-semibold text-cocoa-muted mr-1">Sources:</span>
                      {analytics.by_source.map((s) => {
                        const sourceLabels: Record<string, string> = {
                          facebook: "Facebook Page",
                          marketplace: "Marketplace",
                          group: "Local Group",
                          personal: "Personal Share",
                          story: "FB/IG Story",
                          instagram: "Instagram",
                          email: "Email List",
                          google: "Google",
                          in_person: "In-Person / QR",
                          direct: "Direct",
                          other: "Other",
                        };
                        const label = sourceLabels[s.source] || "Other";
                        return (
                          <span
                            key={s.source}
                            className="inline-flex items-center gap-1.5 rounded-full border border-sand-200 bg-sand-50 px-2.5 py-1 text-[11px] font-medium text-cocoa tabular-nums"
                          >
                            <strong className="text-palm">{label}</strong>
                            <span>
                              {s.visitors} {s.visitors === 1 ? "visitor" : "visitors"} ({s.views} views)
                            </span>
                            {s.paid_orders > 0 && (
                              <span className="rounded-full bg-palm/10 px-1.5 py-0.5 text-[10px] font-bold text-palm">
                                {s.paid_orders} paid
                              </span>
                            )}
                          </span>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2 text-[11px] text-cocoa-muted tabular-nums">
                      <span>📱 {analytics.by_device.mobile} mobile</span>
                      <span>·</span>
                      <span>💻 {analytics.by_device.desktop} desktop</span>
                    </div>
                  </div>

                  {analytics.top_cart_items.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-sand-100 pt-2.5 text-[11px]">
                      <span className="font-semibold text-cocoa-muted mr-1">Most Added to Cart:</span>
                      {analytics.top_cart_items.map((top) => {
                        const matchedItem = draft.items.find((i) => i.id === top.item_id);
                        return (
                          <span
                            key={top.item_id}
                            className="rounded-full bg-sand-100 px-2.5 py-0.5 font-medium text-cocoa tabular-nums"
                          >
                            {matchedItem ? matchedItem.name_en : top.item_id} · {top.adds}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* SECTION 1: THIS WEEK'S MENU ITEMS (first so Jeff & Bex see the food right away) */}
          <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5 space-y-4">
            <div className="flex flex-col gap-3 border-b border-sand-100 pb-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="font-serif text-base font-semibold text-cocoa">
                    1. This Week&apos;s Menu Items ({draft.items.length})
                  </h3>
                  <p className="text-xs text-cocoa-muted">
                    Import from your Regular Menu, Market Day items (Dipped Oreos, Rice Crispies, Cake Pops), or add a custom special.
                  </p>
                </div>
                {draft.items.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCompactItems((v) => !v);
                      setEditingCompact({});
                    }}
                    className="shrink-0 rounded-lg border border-sand-200 bg-sand-50 px-2.5 py-1.5 text-xs font-semibold text-palm hover:bg-sand-100"
                  >
                    {compactItems ? "Edit All Items" : "Compact View"}
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-[1fr_1fr_auto]">
                {/* Regular Menu Picker */}
                <div className="flex min-w-0 items-center gap-2">
                  <select
                    value={productPickId}
                    onChange={(e) => setProductPickId(e.target.value)}
                    className="min-w-0 flex-1 rounded-xl border border-sand-200 bg-sand-50 px-3 py-2 text-xs text-cocoa"
                  >
                    <option value="">Regular Menu (Conchas, Bolillos, Rolls…)</option>
                    {products.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} ({formatCurrency(p.price)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!productPickId}
                    onClick={addItemFromProduct}
                    className="shrink-0 rounded-xl bg-palm px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
                  >
                    + Menu
                  </button>
                </div>

                {/* Market Day Bakery Picker */}
                <div className="flex min-w-0 items-center gap-2">
                  <select
                    value={marketPickId}
                    onChange={(e) => setMarketPickId(e.target.value)}
                    className="min-w-0 flex-1 rounded-xl border border-sand-200 bg-sand-50 px-3 py-2 text-xs text-cocoa"
                  >
                    <option value="">Market Day Items (Dipped Oreos, Krispies…)</option>
                    {marketBakeryItems.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({formatCurrency(m.price_cents / 100)})
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={!marketPickId}
                    onClick={addItemFromMarket}
                    className="shrink-0 rounded-xl bg-palm px-3 py-2 text-xs font-semibold text-white disabled:opacity-40"
                  >
                    + Market
                  </button>
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={addCookieBoxItem}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-palm/30 bg-palm/5 px-3 py-2 text-xs font-semibold text-palm hover:bg-palm/10"
                  >
                    <Plus size={14} /> Cookie Box
                  </button>
                  <button
                    type="button"
                    onClick={addCustomItem}
                    className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-sand-200 bg-white px-3.5 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50"
                  >
                    <Plus size={14} /> Custom Special
                  </button>
                </div>
              </div>
            </div>

            {draft.items.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sand-300 bg-sand-50 p-6 text-center text-xs text-cocoa-muted">
                No items in this drop yet. Pick items above or click <strong>Load Dec 14–20 Christmas Menu</strong> at the top to pre-fill the whole holiday menu.
              </div>
            ) : (
              <div className="space-y-3">
                {dropProjection && (
                  <div className="rounded-xl border border-palm/20 bg-palm/5 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                      <span className="text-xs font-bold uppercase tracking-wider text-palm">
                        Drop Profit Projection (at Full Batch Cap · {dropProjection.totalPacks} packs)
                      </span>
                      {dropProjection.uncostedCount > 0 && (
                        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900">
                          {dropProjection.uncostedCount} item{dropProjection.uncostedCount === 1 ? "" : "s"} missing costs
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5 text-xs tabular-nums">
                      <div className="rounded-lg bg-white px-3 py-2 border border-sand-200">
                        <div className="text-[10px] font-semibold uppercase text-cocoa-muted">Max Revenue</div>
                        <div className="mt-0.5 font-bold text-cocoa">{formatCents(dropProjection.maxRevenueCents)}</div>
                      </div>
                      <div className="rounded-lg bg-white px-3 py-2 border border-sand-200">
                        <div className="text-[10px] font-semibold uppercase text-cocoa-muted">Direct Costs</div>
                        <div className="mt-0.5 font-bold text-cocoa">{formatCents(dropProjection.directCostCents)}</div>
                      </div>
                      <div className="rounded-lg bg-white px-3 py-2 border border-sand-200">
                        <div className="text-[10px] font-semibold uppercase text-cocoa-muted">Cash Profit</div>
                        <div className="mt-0.5 font-bold text-cocoa">
                          {formatCents(dropProjection.cashProfitCents)}{" "}
                          <span className="text-[11px] font-medium text-cocoa-muted">({dropProjection.cashMarginPct}%)</span>
                        </div>
                      </div>
                      <div className="rounded-lg bg-white px-3 py-2 border border-sand-200">
                        <div className="text-[10px] font-semibold uppercase text-cocoa-muted">Est. Labor</div>
                        <div className="mt-0.5 font-bold text-cocoa">
                          {(dropProjection.totalLaborMinutes / 60).toFixed(1)}h · {formatCents(dropProjection.laborCostCents)}
                        </div>
                      </div>
                      <div className="col-span-2 sm:col-span-1 rounded-lg bg-white px-3 py-2 border border-sand-200">
                        <div className="text-[10px] font-semibold uppercase text-cocoa-muted">Net Profit</div>
                        <div
                          className={`mt-0.5 font-bold ${
                            dropProjection.netMarginPct >= effectiveSettings.target_margin_keep_pct
                              ? "text-palm"
                              : dropProjection.netMarginPct >= effectiveSettings.target_margin_review_pct
                                ? "text-amber-700"
                                : "text-hibiscus"
                          }`}
                        >
                          {formatCents(dropProjection.netProfitCents)}{" "}
                          <span className="text-[11px] font-medium">({dropProjection.netMarginPct}%)</span>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {draft.items.map((it, idx) => {
                  const isExtraOpen = Boolean(expandedItems[it.id]);
                  const showFields = !compactItems || Boolean(editingCompact[it.id]);
                  const itemEcon = calcWeeklyDropItemEconomics(it, products, inventory, effectiveSettings);
                  return (
                    <div key={it.id} className="rounded-xl border border-sand-200 bg-sand-50/70 p-3.5 sm:p-4 space-y-3.5">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          {it.image_url ? (
                            <img
                              src={it.image_url}
                              alt={it.name_en}
                              className="h-12 w-12 shrink-0 rounded-lg border border-sand-200 object-cover bg-white"
                            />
                          ) : (
                            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-sand-200 bg-white text-palm">
                              <PackageCheck size={20} />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-cocoa">{it.name_en}</div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-cocoa-muted">
                              <span>{formatCurrency(it.price_cents / 100)}</span>
                              {it.unit_label_en && <span>· {it.unit_label_en}</span>}
                              <span>· Cap {it.max_qty}</span>
                              {typeof it.sold_qty === "number" && (
                                <span className="rounded-full bg-white px-2 py-0.5 font-semibold text-palm border border-sand-200">
                                  {it.sold_qty} sold · {it.held_qty || 0} held · {it.remaining_qty ?? it.max_qty} left
                                </span>
                              )}
                              {itemEcon.hasCostData && (
                                <>
                                  <span className="rounded-full bg-white px-2 py-0.5 font-medium text-cocoa border border-sand-200 tabular-nums">
                                    Cash: {formatCents(itemEcon.cashProfitCents)} ({itemEcon.cashMarginPct}%)
                                  </span>
                                  <span
                                    className={`rounded-full px-2 py-0.5 font-semibold tabular-nums ${
                                      itemEcon.netMarginPct >= effectiveSettings.target_margin_keep_pct
                                        ? "bg-emerald-100 text-emerald-900"
                                        : itemEcon.netMarginPct >= effectiveSettings.target_margin_review_pct
                                          ? "bg-amber-100 text-amber-900"
                                          : "bg-rose-100 text-rose-800"
                                    }`}
                                  >
                                    Net: {formatCents(itemEcon.netProfitCents)} ({itemEcon.netMarginPct}%)
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          {compactItems && (
                            <button
                              type="button"
                              onClick={() =>
                                setEditingCompact((prev) => ({ ...prev, [it.id]: !prev[it.id] }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-sand-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-palm hover:bg-sand-50"
                            >
                              {showFields ? "Done" : "Edit"}
                            </button>
                          )}
                          {showFields && (
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedItems((prev) => ({ ...prev, [it.id]: !prev[it.id] }))
                              }
                              className="inline-flex items-center gap-1 rounded-lg border border-sand-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-cocoa hover:bg-sand-50"
                            >
                              {isExtraOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                              Details, Costs &amp; Photo
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => removeItem(idx)}
                            className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-600 hover:bg-red-50"
                          >
                            Remove
                          </button>
                        </div>
                      </div>

                      {/* Core fields: max 4 columns on desktop so boxes NEVER overlap */}
                      {showFields && (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <label className={FIELD_LABEL}>
                          <span>Item Name (EN)</span>
                          <input
                            value={it.name_en}
                            onChange={(e) => updateItem(idx, { name_en: e.target.value })}
                            className={ITEM_INPUT}
                          />
                        </label>
                        <label className={FIELD_LABEL}>
                          <span>Pack / Unit Label</span>
                          <input
                            value={it.unit_label_en || ""}
                            placeholder="e.g. Box of 6"
                            onChange={(e) => updateItem(idx, { unit_label_en: e.target.value })}
                            className={ITEM_INPUT}
                          />
                        </label>
                        <label className={FIELD_LABEL}>
                          <span>Price ($)</span>
                          <DollarInput
                            cents={it.price_cents}
                            min={0.5}
                            onChangeCents={(next) => updateItem(idx, { price_cents: next })}
                          />
                        </label>
                        <div className="grid grid-cols-2 gap-2.5">
                          <label className={FIELD_LABEL}>
                            <span>Batch Cap</span>
                            <NumberInput
                              min={1}
                              integer
                              fallback={1}
                              value={it.max_qty}
                              onValueChange={(next) => updateItem(idx, { max_qty: next })}
                              className={ITEM_INPUT}
                            />
                          </label>
                          <label className={FIELD_LABEL}>
                            <span>Limit / Order</span>
                            <NumberInput
                              min={1}
                              integer
                              fallback={1}
                              value={it.max_per_order}
                              onValueChange={(next) =>
                                updateItem(idx, {
                                  max_per_order: next,
                                })
                              }
                              className={ITEM_INPUT}
                            />
                          </label>
                        </div>
                      </div>
                      )}

                      {/* Collapsible Spanish, Description, Costing & Photo URL */}
                      {showFields && isExtraOpen && (
                        <div className="space-y-3 border-t border-sand-200 pt-3">
                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <label className={FIELD_LABEL}>
                              <span>Name (ES)</span>
                              <input
                                value={it.name_es || ""}
                                onChange={(e) => updateItem(idx, { name_es: e.target.value })}
                                className={ITEM_INPUT}
                              />
                            </label>
                            <label className={FIELD_LABEL}>
                              <span>Description (EN)</span>
                              <input
                                value={it.description_en || ""}
                                placeholder="Short description for customers..."
                                onChange={(e) => updateItem(idx, { description_en: e.target.value })}
                                className={ITEM_INPUT}
                              />
                            </label>
                            <label className={FIELD_LABEL}>
                              <span>Photo URL</span>
                              <input
                                value={it.image_url || ""}
                                placeholder="https://... or menu-conchas.webp"
                                onChange={(e) =>
                                  updateItem(idx, { image_url: e.target.value || null })
                                }
                                className={ITEM_INPUT}
                              />
                            </label>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <label className={FIELD_LABEL}>
                              <span>Item Type</span>
                              <select
                                value={it.item_type === "cookie_box" ? "cookie_box" : "standard"}
                                onChange={(e) => {
                                  const nextType = e.target.value === "cookie_box" ? "cookie_box" : "standard";
                                  if (nextType === "cookie_box") {
                                    const existingFlavors = parseItemFlavors(it.flavors_json);
                                    updateItem(idx, {
                                      item_type: "cookie_box",
                                      box_size: it.box_size || 4,
                                      flavors_json: JSON.stringify(
                                        existingFlavors.length
                                          ? existingFlavors
                                          : DEFAULT_COOKIE_BOX_FLAVORS.map((f) => ({ ...f }))
                                      ),
                                    });
                                  } else {
                                    updateItem(idx, { item_type: "standard", box_size: null });
                                  }
                                }}
                                className={ITEM_INPUT}
                              >
                                <option value="standard">Standard Item</option>
                                <option value="cookie_box">Cookie Box (Build-Your-Own)</option>
                              </select>
                            </label>
                            <label className={FIELD_LABEL}>
                              <span>Unit / Subtitle (ES)</span>
                              <input
                                value={it.unit_label_es || ""}
                                placeholder="e.g. Elige 4 — mezcla y repite"
                                onChange={(e) => updateItem(idx, { unit_label_es: e.target.value })}
                                className={ITEM_INPUT}
                              />
                            </label>
                            {it.item_type === "cookie_box" && (
                              <label className={FIELD_LABEL}>
                                <span>Box Size</span>
                                <select
                                  value={it.box_size || 4}
                                  onChange={(e) =>
                                    updateItem(idx, { box_size: Number(e.target.value) || 4 })
                                  }
                                  className={ITEM_INPUT}
                                >
                                  <option value={4}>Set of 4 Cookies</option>
                                  <option value={6}>Set of 6 Cookies</option>
                                </select>
                              </label>
                            )}
                          </div>

                          {it.item_type === "cookie_box" && (() => {
                            const flavors = parseItemFlavors(it.flavors_json);
                            const saveFlavors = (next: WeeklyDropFlavor[]) =>
                              updateItem(idx, { flavors_json: JSON.stringify(next) });
                            return (
                              <div className="rounded-xl border border-sand-200 bg-white p-3 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                                    Cookie Box Flavors ({flavors.length}/12)
                                  </span>
                                  <button
                                    type="button"
                                    disabled={flavors.length >= 12}
                                    onClick={() =>
                                      saveFlavors([
                                        ...flavors,
                                        {
                                          id: `flavor_${Date.now().toString(36)}_${flavors.length + 1}`,
                                          name_en: "New Flavor",
                                          name_es: "Nuevo Sabor",
                                          color: "#B5793B",
                                          monogram: "CK",
                                          cost_cents: 0,
                                        },
                                      ])
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-palm/30 bg-palm/5 px-2.5 py-1 text-[11px] font-semibold text-palm hover:bg-palm/10 disabled:opacity-40"
                                  >
                                    <Plus size={12} /> Add Flavor
                                  </button>
                                </div>
                                {flavors.length === 0 ? (
                                  <p className="text-xs text-cocoa-muted">No flavors yet — add up to 12.</p>
                                ) : (
                                  <div className="space-y-2">
                                    {flavors.map((fl, fIdx) => (
                                      <div
                                        key={`${fl.id}_${fIdx}`}
                                        className="space-y-2 rounded-lg border border-sand-100 bg-sand-50/70 p-2"
                                      >
                                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_56px_74px_92px_auto] sm:items-end">
                                        <label className={FIELD_LABEL}>
                                          <span>Name (EN)</span>
                                          <input
                                            value={fl.name_en}
                                            onChange={(e) => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, name_en: e.target.value } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Name (ES)</span>
                                          <input
                                            value={fl.name_es || ""}
                                            onChange={(e) => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, name_es: e.target.value } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Color</span>
                                          <input
                                            type="color"
                                            value={/^#[0-9a-fA-F]{6}$/.test(fl.color || "") ? fl.color : "#B5793B"}
                                            onChange={(e) => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, color: e.target.value } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className="h-[38px] w-full cursor-pointer rounded-lg border border-sand-200 bg-white p-0.5"
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Mono</span>
                                          <input
                                            maxLength={4}
                                            value={fl.monogram || ""}
                                            onChange={(e) => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, monogram: e.target.value.slice(0, 4) } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Cost ($)</span>
                                          <DollarInput
                                            cents={fl.cost_cents ?? 0}
                                            min={0}
                                            onChangeCents={(nextCents) => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, cost_cents: nextCents } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                          />
                                        </label>
                                        <button
                                          type="button"
                                          onClick={() => saveFlavors(flavors.filter((_, i) => i !== fIdx))}
                                          aria-label="Remove flavor"
                                          className="flex h-[38px] items-center justify-center rounded-lg border border-red-200 bg-white px-2 text-red-600 hover:bg-red-50"
                                        >
                                          <Trash2 size={13} />
                                        </button>
                                      </div>
                                      <div className="flex flex-wrap items-center gap-2 border-t border-sand-200/70 pt-2">
                                        {fl.image_url ? (
                                          <img
                                            src={fl.image_url}
                                            alt={fl.name_en}
                                            className="h-10 w-10 shrink-0 rounded-lg border border-sand-200 object-cover"
                                          />
                                        ) : (
                                          <div
                                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-dashed border-sand-300 bg-white text-[10px] font-bold text-cocoa-muted"
                                            title="No photo set"
                                          >
                                            <ImageIcon size={14} />
                                          </div>
                                        )}
                                        <input
                                          type="text"
                                          placeholder="Photo URL (https://... or upload)"
                                          value={fl.image_url || ""}
                                          onChange={(e) => {
                                            const val = e.target.value;
                                            const next = flavors.map((x, i) =>
                                              i === fIdx ? { ...x, image_url: val || null } : x
                                            );
                                            saveFlavors(next);
                                          }}
                                          className="min-w-0 flex-1 rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-xs text-cocoa"
                                        />
                                        <label className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border border-palm/30 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-palm hover:bg-palm/5">
                                          <Upload size={12} />
                                          {flavorUploadingKey === `${idx}_${fIdx}` ? "Uploading…" : "Upload"}
                                          <input
                                            type="file"
                                            accept="image/*"
                                            className="hidden"
                                            disabled={flavorUploadingKey === `${idx}_${fIdx}`}
                                            onChange={(e) => {
                                              const f = e.target.files?.[0];
                                              e.target.value = "";
                                              handleFlavorPhotoUpload(idx, flavors, fIdx, f);
                                            }}
                                          />
                                        </label>
                                        {fl.image_url && (
                                          <button
                                            type="button"
                                            onClick={() => {
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, image_url: null } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className="rounded-lg border border-sand-200 bg-white px-2 py-1.5 text-[11px] font-semibold text-cocoa-muted hover:text-red-600"
                                            title="Clear photo URL"
                                          >
                                            Clear
                                          </button>
                                        )}
                                      </div>
                                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        <label className={FIELD_LABEL}>
                                          <span>Description (EN)</span>
                                          <textarea
                                            rows={2}
                                            placeholder="Short cookie description (shown in Meet the Flavors & info popup)"
                                            value={fl.description_en || ""}
                                            onChange={(e) => {
                                              const val = e.target.value;
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, description_en: val } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className="w-full rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-xs text-cocoa"
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Description (ES)</span>
                                          <textarea
                                            rows={2}
                                            placeholder="Descripción en español"
                                            value={fl.description_es || ""}
                                            onChange={(e) => {
                                              const val = e.target.value;
                                              const next = flavors.map((x, i) =>
                                                i === fIdx ? { ...x, description_es: val } : x
                                              );
                                              saveFlavors(next);
                                            }}
                                            className="w-full rounded-lg border border-sand-200 bg-white px-2.5 py-1.5 text-xs text-cocoa"
                                          />
                                        </label>
                                      </div>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          {it.item_type !== "cookie_box" && (() => {
                            const packs = parseItemPacks(it.packs_json);
                            const savePacks = (next: WeeklyDropPack[]) =>
                              updateItem(idx, { packs_json: next.length ? JSON.stringify(next) : null });
                            return (
                              <div className="rounded-xl border border-sand-200 bg-white p-3 space-y-2.5">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                                    Pack Options ({packs.length}/6)
                                  </span>
                                  <button
                                    type="button"
                                    disabled={packs.length >= 6}
                                    onClick={() =>
                                      savePacks([
                                        ...packs,
                                        {
                                          id: `p_${Date.now().toString(36)}_${packs.length + 1}`,
                                          label_en: "Pack of 4",
                                          label_es: "Paquete de 4",
                                          qty: 4,
                                          price_cents: it.price_cents * 4,
                                        },
                                      ])
                                    }
                                    className="inline-flex items-center gap-1 rounded-lg border border-palm/30 bg-palm/5 px-2.5 py-1 text-[11px] font-semibold text-palm hover:bg-palm/10 disabled:opacity-40"
                                  >
                                    <Plus size={12} /> Add Pack
                                  </button>
                                </div>
                                {packs.length === 0 ? (
                                  <p className="text-xs text-cocoa-muted">
                                    Optional — add pack pills (e.g. Pack of 4 · $16, 6 · $22, Dozen · $40).
                                  </p>
                                ) : (
                                  <div className="space-y-2">
                                    {packs.map((pk, pIdx) => (
                                      <div
                                        key={`${pk.id}_${pIdx}`}
                                        className="grid grid-cols-2 gap-2 rounded-lg border border-sand-100 bg-sand-50/70 p-2 sm:grid-cols-[1fr_1fr_74px_98px_auto] sm:items-end"
                                      >
                                        <label className={FIELD_LABEL}>
                                          <span>Label (EN)</span>
                                          <input
                                            value={pk.label_en}
                                            onChange={(e) => {
                                              const next = packs.map((x, i) =>
                                                i === pIdx ? { ...x, label_en: e.target.value } : x
                                              );
                                              savePacks(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Label (ES)</span>
                                          <input
                                            value={pk.label_es || ""}
                                            onChange={(e) => {
                                              const next = packs.map((x, i) =>
                                                i === pIdx ? { ...x, label_es: e.target.value } : x
                                              );
                                              savePacks(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Qty</span>
                                          <NumberInput
                                            min={1}
                                            integer
                                            fallback={1}
                                            value={pk.qty}
                                            onValueChange={(nextQty) => {
                                              const next = packs.map((x, i) =>
                                                i === pIdx ? { ...x, qty: nextQty } : x
                                              );
                                              savePacks(next);
                                            }}
                                            className={ITEM_INPUT}
                                          />
                                        </label>
                                        <label className={FIELD_LABEL}>
                                          <span>Price ($)</span>
                                          <DollarInput
                                            cents={pk.price_cents}
                                            min={0.5}
                                            onChangeCents={(nextCents) => {
                                              const next = packs.map((x, i) =>
                                                i === pIdx ? { ...x, price_cents: nextCents } : x
                                              );
                                              savePacks(next);
                                            }}
                                          />
                                        </label>
                                        <button
                                          type="button"
                                          onClick={() => savePacks(packs.filter((_, i) => i !== pIdx))}
                                          aria-label="Remove pack"
                                          className="flex h-[38px] items-center justify-center rounded-lg border border-red-200 bg-white px-2 text-red-600 hover:bg-red-50"
                                        >
                                          <Trash2 size={13} />
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            );
                          })()}

                          <div className="rounded-xl border border-sand-200 bg-white p-3 space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                                Cost &amp; Profit (per pack)
                              </span>
                              {itemEcon.suggestedPriceCents != null &&
                                itemEcon.suggestedPriceCents !== itemEcon.priceCents && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateItem(idx, { price_cents: itemEcon.suggestedPriceCents! })
                                    }
                                    className="rounded-full bg-palm/10 px-2.5 py-0.5 text-[11px] font-semibold text-palm hover:bg-palm/15"
                                  >
                                    Target {effectiveSettings.target_margin_keep_pct}%:{" "}
                                    {formatCents(itemEcon.suggestedPriceCents)}
                                  </button>
                                )}
                            </div>
                            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-6">
                              <label className={FIELD_LABEL}>
                                <span>Ingredients ($)</span>
                                <DollarInput
                                  cents={it.material_cost_cents ?? 0}
                                  step="0.01"
                                  min={0}
                                  onChangeCents={(next) =>
                                    updateItem(idx, { material_cost_cents: next })
                                  }
                                />
                              </label>
                              <label className={FIELD_LABEL}>
                                <span>Packaging ($)</span>
                                <DollarInput
                                  cents={it.packaging_cost_cents ?? 0}
                                  step="0.01"
                                  min={0}
                                  onChangeCents={(next) =>
                                    updateItem(idx, { packaging_cost_cents: next })
                                  }
                                />
                              </label>
                              <label className={FIELD_LABEL}>
                                <span>Label ($)</span>
                                <DollarInput
                                  cents={it.label_cost_cents ?? 0}
                                  step="0.01"
                                  min={0}
                                  onChangeCents={(next) =>
                                    updateItem(idx, { label_cost_cents: next })
                                  }
                                />
                              </label>
                              <label className={FIELD_LABEL}>
                                <span>Overhead ($)</span>
                                <DollarInput
                                  cents={it.overhead_cost_cents ?? 0}
                                  step="0.01"
                                  min={0}
                                  onChangeCents={(next) =>
                                    updateItem(idx, { overhead_cost_cents: next })
                                  }
                                />
                              </label>
                              <label className={FIELD_LABEL}>
                                <span>Batch Time (min)</span>
                                <NumberInput
                                  min={0}
                                  step={0.5}
                                  fallback={0}
                                  value={it.labor_minutes ?? 0}
                                  onValueChange={(next) =>
                                    updateItem(idx, { labor_minutes: next })
                                  }
                                  className={ITEM_INPUT}
                                />
                              </label>
                              <label className={FIELD_LABEL}>
                                <span>Batch Yield</span>
                                <NumberInput
                                  min={1}
                                  integer
                                  fallback={1}
                                  value={it.batch_yield ?? 1}
                                  onValueChange={(next) =>
                                    updateItem(idx, { batch_yield: next })
                                  }
                                  className={ITEM_INPUT}
                                />
                              </label>
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-sand-100 pt-2 text-[11px] tabular-nums text-cocoa-muted">
                              <span>
                                Direct: <strong className="text-cocoa">{formatCents(itemEcon.directCostCents)}</strong>{" "}
                                · Cash Profit:{" "}
                                <strong className="text-cocoa">
                                  {formatCents(itemEcon.cashProfitCents)} ({itemEcon.cashMarginPct}%)
                                </strong>
                              </span>
                              <span>
                                Labor ({itemEcon.laborMinutesPerUnit.toFixed(1)} min):{" "}
                                <strong className="text-cocoa">{formatCents(itemEcon.laborCostCents)}</strong>{" "}
                                · Net Profit:{" "}
                                <strong className={itemEcon.netProfitCents >= 0 ? "text-palm" : "text-hibiscus"}>
                                  {formatCents(itemEcon.netProfitCents)} ({itemEcon.netMarginPct}%)
                                </strong>
                              </span>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* SECTION 2: SCHEDULE, TITLES & PICKUP ADDRESS */}
          <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-6 space-y-6">
            <div>
              <h3 className="font-serif text-base font-semibold text-cocoa">
                2. Schedule, Titles &amp; Pickup Address
              </h3>
              <p className="mt-0.5 text-xs text-cocoa-muted">
                Set when pre-orders open &amp; close, headline copy customers see, and Sunday pickup details.
              </p>
            </div>

            {/* 2A. Schedule: paired Date + Time pickers (2-col on lg, stacked cleanly below) */}
            <div className="space-y-3">
              <div className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                Schedule
              </div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <DateTimeField
                  label="Orders Open"
                  hint="Mon 8 AM default"
                  isoValue={draft.opens_at}
                  onChangeIso={(nextIso) => setDraft({ ...draft, opens_at: nextIso })}
                />
                <DateTimeField
                  label="Orders Close"
                  hint="Thu 9 PM default"
                  isoValue={draft.closes_at}
                  onChangeIso={(nextIso) => setDraft({ ...draft, closes_at: nextIso })}
                />
              </div>
              <div className="min-w-0 rounded-xl border border-sand-200 bg-sand-50/70 p-3.5 sm:max-w-sm">
                <label className={FIELD_LABEL}>
                  <span className="font-bold">Sunday Pickup / Delivery Date</span>
                  <input
                    type="date"
                    value={draft.pickup_date}
                    onChange={(e) => setDraft({ ...draft, pickup_date: e.target.value })}
                    className={SCHEDULE_INPUT}
                  />
                </label>
              </div>
            </div>

            {/* 2B. Page Theme & Headline */}
            <div className="border-t border-sand-200 pt-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                  Page Theme &amp; Headline
                </div>
                <div className="flex items-center gap-3">
                  <a
                    href={`https://muy-rico.com/weekly?theme=${
                      draft.theme && draft.theme !== "auto"
                        ? draft.theme
                        : draft.resolved_theme || "christmas"
                    }`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs font-semibold text-palm hover:underline"
                  >
                    <ExternalLink className="h-3 w-3" />
                    Preview Theme
                  </a>
                  <button
                    type="button"
                    onClick={() => setShowSpanishCopy((v) => !v)}
                    className="text-xs font-semibold text-palm hover:underline"
                  >
                    {showSpanishCopy ? "Hide Spanish Copy" : "Edit Spanish Title & Subtitle"}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {(
                  [
                    { id: "auto", label: "Auto (by Date)", desc: "Matches holiday dates" },
                    { id: "default", label: "Classic Bakery", desc: "Warm cream & forest" },
                    { id: "christmas", label: "🎄 Christmas", desc: "Evergreen, cranberry & gold" },
                    { id: "new_year", label: "✨ New Year's 2027", desc: "Midnight navy & gold" },
                  ] as const
                ).map((opt) => {
                  const active = (draft.theme || "auto") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setDraft({ ...draft, theme: opt.id as WeeklyDropTheme })}
                      className={`rounded-xl border px-3 py-2 text-left text-xs transition ${
                        active
                          ? "border-palm bg-palm text-white shadow-sm"
                          : "border-sand-200 bg-sand-50 text-cocoa hover:bg-sand-100"
                      }`}
                    >
                      <div className="font-bold">{opt.label}</div>
                      <div className={active ? "mt-0.5 text-[11px] text-white/80" : "mt-0.5 text-[11px] text-cocoa-muted"}>
                        {opt.desc}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className={FIELD_LABEL}>
                  <span>Title (English)</span>
                  <input
                    value={draft.title_en}
                    onChange={(e) => setDraft({ ...draft, title_en: e.target.value })}
                    className={FIELD_INPUT}
                  />
                </label>
                <label className={FIELD_LABEL}>
                  <span>Subtitle (English)</span>
                  <input
                    value={draft.subtitle_en}
                    onChange={(e) => setDraft({ ...draft, subtitle_en: e.target.value })}
                    className={FIELD_INPUT}
                  />
                </label>
              </div>

              {showSpanishCopy && (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <label className={FIELD_LABEL}>
                    <span>Title (Español)</span>
                    <input
                      value={draft.title_es}
                      onChange={(e) => setDraft({ ...draft, title_es: e.target.value })}
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Subtitle (Español)</span>
                    <input
                      value={draft.subtitle_es}
                      onChange={(e) => setDraft({ ...draft, subtitle_es: e.target.value })}
                      className={FIELD_INPUT}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* 2C. Weekly Hero Photo */}
            <div className="border-t border-sand-200 pt-5 space-y-3">
              <div className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                Weekly Hero Photo
              </div>
              <p className="text-xs text-cocoa-muted">
                16:9 landscape works best (~1600×900). It becomes this week&apos;s hero with the
                title overlaid — like last week. Without a photo, the theme hero (or the gradient
                on cookie-box weeks) is used.
              </p>
              {draft.hero_image_url ? (
                <div className="space-y-2">
                  <img
                    src={draft.hero_image_url}
                    alt="Weekly hero preview"
                    className="aspect-[16/9] w-full rounded-xl border border-sand-200 object-cover sm:max-w-md"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, hero_image_url: null })}
                      className="inline-flex items-center gap-1 rounded-lg border border-sand-200 px-2.5 py-1.5 text-xs font-semibold text-cocoa hover:bg-sand-50"
                    >
                      <Trash2 size={13} /> Remove photo
                    </button>
                    <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-sand-200 px-2.5 py-1.5 text-xs font-semibold text-palm hover:bg-sand-50">
                      <Upload size={13} /> Replace
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp"
                        className="hidden"
                        disabled={heroUploading}
                        onChange={(e) => {
                          void handleHeroUpload(e.target.files?.[0]);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  </div>
                </div>
              ) : (
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border-2 border-dashed border-sand-200 bg-sand-50/70 px-4 py-3 text-xs font-semibold text-palm hover:bg-sand-100">
                  <Upload size={14} />
                  {heroUploading ? "Uploading…" : "Upload hero photo"}
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    className="hidden"
                    disabled={heroUploading}
                    onChange={(e) => {
                      void handleHeroUpload(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                </label>
              )}
              {heroUploading && (
                <div className="text-xs text-cocoa-muted">Uploading photo…</div>
              )}
              {heroError && (
                <div className="text-xs font-semibold text-red-600">{heroError}</div>
              )}
            </div>

            {/* 2D. Pickup Location */}
            <div className="border-t border-sand-200 pt-5 space-y-4">
              <div className="text-[11px] font-bold uppercase tracking-wider text-cocoa-muted">
                Pickup Address
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <label className={FIELD_LABEL}>
                  <span>Public Pickup Hint (shown before checkout)</span>
                  <input
                    value={draft.pickup_address_hint}
                    onChange={(e) => setDraft({ ...draft, pickup_address_hint: e.target.value })}
                    className={FIELD_INPUT}
                  />
                </label>
                <label className={FIELD_LABEL}>
                  <span className="flex flex-wrap items-center justify-between gap-2">
                    <span>Exact Pickup Address</span>
                    <span className="rounded-full bg-palm/10 px-2 py-0.5 text-[10px] font-bold text-palm">
                      Private · Paid Email Only
                    </span>
                  </span>
                  <input
                    value={draft.pickup_address_full}
                    placeholder="e.g. 144 Brynwood Ln, Holland, MI 49423"
                    onChange={(e) => setDraft({ ...draft, pickup_address_full: e.target.value })}
                    className={FIELD_INPUT}
                  />
                </label>
              </div>
            </div>
          </div>

          {/* SECTION 3: PICKUP WAVES */}
          <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="font-serif text-base font-semibold text-cocoa">
                  3. Sunday Pickup Waves
                </h3>
                <p className="text-xs text-cocoa-muted">
                  Spread customers out so everyone doesn&apos;t show up at the same time.
                </p>
              </div>
              <button
                type="button"
                onClick={() =>
                  setDraft({
                    ...draft,
                    pickup_slots: [
                      ...draft.pickup_slots,
                      { id: `wave_${Date.now().toString(36)}`, label: "1:00 PM – 2:00 PM", max_orders: 8 },
                    ],
                  })
                }
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-sand-200 px-2.5 py-1.5 text-xs font-semibold text-palm hover:bg-sand-50"
              >
                <Plus size={13} /> Add Wave
              </button>
            </div>

            <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
              {draft.pickup_slots.map((slot, idx) => (
                <div key={slot.id} className="rounded-xl border border-sand-200 bg-sand-50 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase text-cocoa-muted">
                      Wave {idx + 1}
                      {typeof slot.reserved_orders === "number"
                        ? ` · ${slot.reserved_orders}/${slot.max_orders} filled`
                        : ""}
                    </span>
                    {draft.pickup_slots.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            pickup_slots: draft.pickup_slots.filter((_, i) => i !== idx),
                          })
                        }
                        className="text-xs font-semibold text-red-600 hover:underline"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <label className={FIELD_LABEL}>
                    <span>Time Window</span>
                    <input
                      value={slot.label}
                      onChange={(e) => {
                        const next = draft.pickup_slots.map((s, i) =>
                          i === idx ? { ...s, label: e.target.value } : s
                        );
                        setDraft({ ...draft, pickup_slots: next });
                      }}
                      className={ITEM_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Max Orders</span>
                    <NumberInput
                      min={1}
                      max={100}
                      integer
                      fallback={8}
                      value={slot.max_orders}
                      onValueChange={(nextMax) => {
                        const next = draft.pickup_slots.map((s, i) =>
                          i === idx ? { ...s, max_orders: nextMax } : s
                        );
                        setDraft({ ...draft, pickup_slots: next });
                      }}
                      className={ITEM_INPUT}
                    />
                  </label>
                </div>
              ))}
            </div>
          </div>

          {/* SECTION 4: DELIVERY & GR MEETUP TOGGLES (stacks below xl so inputs never crowd!) */}
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            {/* GR Meetup Drop-Spot */}
            <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-serif text-base font-semibold text-cocoa">
                    4A. Grand Rapids Meetup Drop-Spot
                  </h3>
                  <p className="text-xs text-cocoa-muted">
                    Single fixed 30-min Sunday stop — toggle OFF if doing door delivery only, or ON if GR gets busy.
                  </p>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-sand-200 bg-sand-50 px-3 py-1.5 text-xs font-bold text-palm">
                  <input
                    type="checkbox"
                    checked={draft.meetup_enabled}
                    onChange={(e) => setDraft({ ...draft, meetup_enabled: e.target.checked })}
                    className="h-4 w-4 accent-palm"
                  />
                  {draft.meetup_enabled ? "ON" : "OFF"}
                </label>
              </div>
              {draft.meetup_enabled && (
                <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                  <label className={`${FIELD_LABEL} sm:col-span-2`}>
                    <span>Meetup Location Note</span>
                    <input
                      value={draft.meetup_location}
                      onChange={(e) => setDraft({ ...draft, meetup_location: e.target.value })}
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Time Window</span>
                    <input
                      value={draft.meetup_window}
                      onChange={(e) => setDraft({ ...draft, meetup_window: e.target.value })}
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Max Orders</span>
                    <NumberInput
                      min={1}
                      integer
                      fallback={12}
                      value={draft.meetup_max_orders}
                      onValueChange={(next) =>
                        setDraft({ ...draft, meetup_max_orders: next })
                      }
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Meetup Fee ($)</span>
                    <DollarInput
                      cents={draft.meetup_fee_cents}
                      onChangeCents={(next) => setDraft({ ...draft, meetup_fee_cents: next })}
                      className={FIELD_INPUT}
                    />
                  </label>
                  <label className={FIELD_LABEL}>
                    <span>Min Order ($)</span>
                    <DollarInput
                      cents={draft.meetup_min_order_cents}
                      step="1"
                      onChangeCents={(next) => setDraft({ ...draft, meetup_min_order_cents: next })}
                      className={FIELD_INPUT}
                    />
                  </label>
                </div>
              )}
            </div>

            {/* Door-to-Door Delivery */}
            <div className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm sm:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-serif text-base font-semibold text-cocoa">
                    4B. Door-to-Door Delivery
                  </h3>
                  <p className="text-xs text-cocoa-muted">
                    ZIP-checked fees &amp; minimums across Holland, Zeeland &amp; Grand Rapids.
                  </p>
                </div>
                <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-sand-200 bg-sand-50 px-3 py-1.5 text-xs font-bold text-palm">
                  <input
                    type="checkbox"
                    checked={draft.delivery_enabled}
                    onChange={(e) => setDraft({ ...draft, delivery_enabled: e.target.checked })}
                    className="h-4 w-4 accent-palm"
                  />
                  {draft.delivery_enabled ? "ON" : "OFF"}
                </label>
              </div>
              {draft.delivery_enabled && (
                <div className="space-y-3.5">
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <label className={FIELD_LABEL}>
                      <span>Delivery Window</span>
                      <input
                        value={draft.delivery_window}
                        onChange={(e) => setDraft({ ...draft, delivery_window: e.target.value })}
                        className={FIELD_INPUT}
                      />
                    </label>
                    <label className={FIELD_LABEL}>
                      <span>Max Deliveries</span>
                      <NumberInput
                        min={1}
                        integer
                        fallback={8}
                        value={draft.delivery_max_orders}
                        onValueChange={(next) =>
                          setDraft({ ...draft, delivery_max_orders: next })
                        }
                        className={FIELD_INPUT}
                      />
                    </label>
                  </div>
                  <div className="space-y-3">
                    {draft.delivery_zones.map((z, idx) => (
                      <div key={z.id} className="rounded-xl border border-sand-200 bg-sand-50 p-3.5 space-y-2.5">
                        <div className="text-sm font-semibold text-cocoa">{z.name}</div>
                        <div className="grid grid-cols-2 gap-3">
                          <label className={FIELD_LABEL}>
                            <span>Delivery Fee ($)</span>
                            <DollarInput
                              cents={z.fee_cents}
                              onChangeCents={(next) => {
                                const zones = draft.delivery_zones.map((zz, i) =>
                                  i === idx ? { ...zz, fee_cents: next } : zz
                                );
                                setDraft({ ...draft, delivery_zones: zones });
                              }}
                            />
                          </label>
                          <label className={FIELD_LABEL}>
                            <span>Min Order ($)</span>
                            <DollarInput
                              cents={z.min_order_cents}
                              step="1"
                              onChangeCents={(next) => {
                                const zones = draft.delivery_zones.map((zz, i) =>
                                  i === idx ? { ...zz, min_order_cents: next } : zz
                                );
                                setDraft({ ...draft, delivery_zones: zones });
                              }}
                            />
                          </label>
                        </div>
                        <label className={FIELD_LABEL}>
                          <span>ZIP Codes (comma-separated)</span>
                          <input
                            value={z.zips.join(", ")}
                            onChange={(e) => {
                              const zips = e.target.value
                                .split(/[\s,;]+/)
                                .map((s) => s.replace(/\D/g, "").slice(0, 5))
                                .filter(Boolean);
                              const zones = draft.delivery_zones.map((zz, i) =>
                                i === idx ? { ...zz, zips } : zz
                              );
                              setDraft({ ...draft, delivery_zones: zones });
                            }}
                            className={ITEM_INPUT}
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: FACEBOOK & MARKETPLACE KIT */}
      {subTab === "facebook" && draft && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          <div className="rounded-2xl border border-sand-200 bg-white p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-serif text-base font-semibold text-cocoa">
                Facebook &amp; Marketplace Post Caption
              </h3>
              <div className="flex items-center gap-2.5">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-sand-200 bg-sand-50 px-2.5 py-1 text-xs font-semibold text-cocoa">
                  <input
                    type="checkbox"
                    checked={includeFamilyWelcome}
                    onChange={(e) => setIncludeFamilyWelcome(e.target.checked)}
                    className="h-3.5 w-3.5 rounded border-sand-300 text-palm focus:ring-palm"
                  />
                  Include Family Welcome
                </label>
                <div className="flex gap-1 rounded-lg border border-sand-200 p-0.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setFbLang("en")}
                    className={`rounded-md px-2.5 py-1 font-semibold ${
                      fbLang === "en" ? "bg-palm text-white" : "text-cocoa-muted"
                    }`}
                  >
                    EN
                  </button>
                  <button
                    type="button"
                    onClick={() => setFbLang("es")}
                    className={`rounded-md px-2.5 py-1 font-semibold ${
                      fbLang === "es" ? "bg-palm text-white" : "text-cocoa-muted"
                    }`}
                  >
                    ES
                  </button>
                </div>
              </div>
            </div>

            <textarea
              readOnly
              rows={18}
              value={fbKit.postText}
              className="w-full min-w-0 box-border rounded-xl border border-sand-200 bg-sand-50 p-3 text-sm leading-relaxed text-cocoa"
            />
            <button
              type="button"
              onClick={() => copyText(fbKit.postText, "post")}
              className="inline-flex items-center gap-2 rounded-xl bg-palm px-4 py-2.5 text-xs font-semibold text-white hover:opacity-95"
            >
              {fbCopied === "post" ? <Check size={14} /> : <Copy size={14} />}
              {fbCopied === "post" ? "Copied!" : "Copy Post Caption (FB & Marketplace)"}
            </button>
          </div>

          <div className="rounded-2xl border border-sand-200 bg-white p-5 shadow-sm space-y-4">
            <h3 className="font-serif text-base font-semibold text-cocoa">
              Tracked Links for Facebook &amp; Marketplace
            </h3>
            <p className="text-xs leading-relaxed text-cocoa-muted">
              Keep external links out of the main caption so Facebook doesn&apos;t throttle reach. Use these tracked links in your <strong>Business Suite First Comment</strong> and <strong>Marketplace listing</strong> so you can see which channel brings more orders:
            </p>

            <div className="space-y-3">
              <div className="rounded-xl border border-sand-200 bg-sand-50 p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wide text-cocoa-muted">
                  Facebook Business Suite First Comment
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="break-all text-xs font-semibold text-palm">{fbKit.facebookLink}</code>
                  <button
                    type="button"
                    onClick={() => copyText(fbKit.facebookLink, "facebook")}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-coral px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    {fbCopied === "facebook" ? <Check size={13} /> : <Copy size={13} />}
                    {fbCopied === "facebook" ? "Copied" : "Copy FB Link"}
                  </button>
                </div>
              </div>

              <div className="rounded-xl border border-sand-200 bg-sand-50 p-3 space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wide text-cocoa-muted">
                  Facebook Marketplace Listing Link
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <code className="break-all text-xs font-semibold text-palm">{fbKit.marketplaceLink}</code>
                  <button
                    type="button"
                    onClick={() => copyText(fbKit.marketplaceLink, "marketplace")}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-palm px-3 py-1.5 text-xs font-semibold text-white"
                  >
                    {fbCopied === "marketplace" ? <Check size={13} /> : <Copy size={13} />}
                    {fbCopied === "marketplace" ? "Copied" : "Copy Marketplace Link"}
                  </button>
                </div>
              </div>
            </div>

            <ol className="list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-cocoa">
              <li>Use the <strong>Post Photos Pack</strong> below to save or share all menu photos to your phone or computer.</li>
              <li>Paste the caption on the left into Facebook &amp; Marketplace, then drop the <strong>FB Link</strong> into Business Suite&apos;s scheduled <strong>First Comment</strong>.</li>
              <li>Schedule for <strong>Monday 8:00 AM</strong> and pin to your Page until Thursday 9 PM.</li>
            </ol>
          </div>

          <div className="lg:col-span-2 rounded-2xl border border-sand-200 bg-white p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="flex items-center gap-2 font-serif text-base font-semibold text-cocoa">
                  <ImageIcon size={17} className="text-palm" />
                  Post Photos Pack (Ready for FB &amp; Marketplace)
                  <span className="rounded-full bg-sand-100 px-2.5 py-0.5 font-sans text-xs font-semibold text-cocoa-muted">
                    {postPhotos.length} {postPhotos.length === 1 ? "photo" : "photos"} ready
                  </span>
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-cocoa-muted">
                  Facebook and Marketplace require attaching images inside their post composer — tap <strong>Share / Save All</strong> on iPhone (then choose <em>Save Images</em> or Facebook) or <strong>Download All</strong> on desktop.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={!postPhotos.length || downloadingPhotos}
                  onClick={shareOrSaveAllPhotos}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-coral px-3.5 py-2 text-xs font-semibold text-white hover:opacity-95 disabled:opacity-50"
                >
                  <Share2 size={14} />
                  {downloadingPhotos ? "Preparing…" : "Share / Save All Photos"}
                </button>
                <button
                  type="button"
                  disabled={!postPhotos.length || downloadingPhotos}
                  onClick={downloadAllPhotos}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sand-300 bg-white px-3.5 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50 disabled:opacity-50"
                >
                  <Download size={14} />
                  Download All
                </button>
              </div>
            </div>

            {postPhotos.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sand-200 bg-sand-50 p-6 text-center text-xs text-cocoa-muted">
                No item photos attached to this drop yet. Add images in the Builder tab to populate your photo pack.
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {postPhotos.map((photo) => (
                  <div
                    key={photo.url}
                    className="flex flex-col overflow-hidden rounded-xl border border-sand-200 bg-sand-50"
                  >
                    <div className="aspect-square w-full overflow-hidden bg-sand-100">
                      <img
                        src={photo.url}
                        alt={photo.label}
                        loading="lazy"
                        className="h-full w-full object-cover"
                      />
                    </div>
                    <div className="flex flex-1 flex-col justify-between gap-2 p-2.5">
                      <div className="line-clamp-2 text-xs font-semibold leading-snug text-cocoa">
                        {photo.label}
                      </div>
                      <button
                        type="button"
                        onClick={() => downloadSinglePhoto(photo)}
                        className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-sand-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-cocoa hover:bg-sand-100"
                      >
                        <Download size={12} />
                        Download
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-TAB 3: SUNDAY RUN SHEET */}
      {subTab === "runsheet" && draft && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-sand-200 bg-white p-4 shadow-sm">
            <div>
              <h3 className="font-serif text-base font-semibold text-cocoa">
                Run Sheet · {draft.pickup_date}
              </h3>
              <p className="text-xs text-cocoa-muted">
                {groupedRunSheet.total} confirmed/pending order(s): {groupedRunSheet.pickup.length} Pickup · {groupedRunSheet.meetup.length} GR Meetup · {groupedRunSheet.delivery.length} Delivery
              </p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => fetchWeeklyDropOrdersApi(draft.id).then(setRunSheetOrders)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-sand-200 px-3 py-2 text-xs font-semibold text-cocoa hover:bg-sand-50"
              >
                <RefreshCw size={14} /> Refresh
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-palm px-3.5 py-2 text-xs font-semibold text-white"
              >
                <Printer size={14} /> Print Sheet
              </button>
            </div>
          </div>

          {groupedRunSheet.bakeTotals.length > 0 && (
            <div className="rounded-2xl border border-palm/25 bg-palm/5 p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                <h4 className="font-serif text-sm font-semibold text-palm">
                  Bake Totals / Totales para hornear
                </h4>
                <span className="rounded-full bg-white px-2.5 py-0.5 text-[11px] font-bold text-palm border border-palm/20">
                  {groupedRunSheet.totalCookies} cookies total
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {groupedRunSheet.bakeTotals.map((row) => (
                  <span
                    key={row.name}
                    className="rounded-full border border-sand-200 bg-white px-3 py-1 text-xs font-semibold text-cocoa"
                  >
                    {row.name} ×{row.qty}
                  </span>
                ))}
              </div>
            </div>
          )}

          {[
            { title: "Holland Pickup Waves", list: groupedRunSheet.pickup },
            { title: "Grand Rapids Meetup Drop-Spot", list: groupedRunSheet.meetup },
            { title: "Door-to-Door Sunday Delivery", list: groupedRunSheet.delivery },
          ].map((group) => (
            <div key={group.title} className="rounded-2xl border border-sand-200 bg-white p-4 shadow-sm">
              <h4 className="mb-3 font-serif text-sm font-semibold text-palm">
                {group.title} ({group.list.length})
              </h4>
              {group.list.length === 0 ? (
                <p className="text-xs text-cocoa-muted">No orders in this group yet.</p>
              ) : (
                <div className="divide-y divide-sand-100">
                  {group.list.map((ord) => {
                    let items: WeeklyDropLineItem[] = [];
                    try { items = JSON.parse(ord.items_json); } catch {}
                    const mapsUrl =
                      ord.fulfillment_type === "delivery"
                        ? buildMapsUrl(ord.delivery_address, ord.delivery_zip)
                        : "";
                    return (
                      <div key={ord.id} className="flex flex-wrap items-start justify-between gap-3 py-3 text-xs">
                        <div className="space-y-1">
                          <div className="font-bold text-cocoa">
                            #{ord.id} · {ord.customer_name}
                            <span className="ml-2 rounded-full bg-sand-100 px-2 py-0.5 font-semibold text-palm">
                              {ord.fulfillment_label || ord.pickup_time || "Pickup"}
                            </span>
                          </div>
                          <div className="space-y-0.5 text-cocoa">
                            {items.map((i, idx) => {
                              const breakdown = formatFlavorSelections(i.flavors, "en");
                              return (
                                <div key={`${ord.id}_${idx}`}>
                                  {i.qty}× {i.name}
                                  {breakdown && (
                                    <span className="text-cocoa-muted"> — {breakdown}</span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                          {ord.delivery_address && (
                            <div className="text-cocoa-muted">
                              📍 {ord.delivery_address} {ord.delivery_zip || ""}
                              {ord.delivery_zone_name ? ` (${ord.delivery_zone_name})` : ""}
                            </div>
                          )}
                          {ord.notes && <div className="text-amber-800">Note: {ord.notes}</div>}
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-cocoa">
                            {formatCurrency((Number(ord.total_cents) || 0) / 100)}
                          </span>
                          {ord.phone && (
                            <a
                              href={`tel:${ord.phone}`}
                              className="rounded-lg border border-sand-200 px-2.5 py-1 font-semibold text-palm hover:bg-sand-50"
                            >
                              {ord.phone}
                            </a>
                          )}
                          {mapsUrl && (
                            <a
                              href={mapsUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-lg bg-palm px-2.5 py-1 font-semibold text-white"
                            >
                              <MapPin size={12} /> Maps
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* SUB-TAB 4: WAITLIST & VOTES */}
      {subTab === "waitlist" && (
        <div className="rounded-2xl border border-sand-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-serif text-base font-semibold text-cocoa">
              Waitlist Signups &amp; Next-Week Bake Votes ({subscribers.length})
            </h3>
            {subscribers.length > 0 && (
              <button
                type="button"
                onClick={async () => {
                  const uniqueEmails = Array.from(
                    new Set(subscribers.map((s) => s.email.trim()).filter(Boolean))
                  );
                  try {
                    await navigator.clipboard.writeText(uniqueEmails.join(", "));
                    toast.success(`Copied ${uniqueEmails.length} opt-in email${uniqueEmails.length === 1 ? "" : "s"}`);
                  } catch {
                    toast.error("Could not copy to clipboard");
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-sand-200 bg-sand-50 px-3 py-1.5 text-xs font-semibold text-palm hover:bg-sand-100"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy Emails
              </button>
            )}
          </div>
          {subscribers.length === 0 ? (
            <p className="text-xs text-cocoa-muted">No waitlist signups yet.</p>
          ) : (
            <div className="divide-y divide-sand-100">
              {subscribers.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
                  <div>
                    <span className="font-semibold text-cocoa">{s.email}</span>
                    {s.name && (
                      <span className="ml-2 text-cocoa-muted">({s.name})</span>
                    )}
                    {s.vote_item && (
                      <span className="ml-2 rounded-full bg-sand-100 px-2.5 py-0.5 font-medium text-palm">
                        Vote: {s.vote_item}
                      </span>
                    )}
                  </div>
                  <span className="text-cocoa-muted">{s.created_at.slice(0, 10)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
