import type {
  BusinessProfile,
  FlavorGroup,
  PackSize,
  Payment,
  PaymentMethod,
  PaymentStatus,
  RecipeLine,
  Invoice,
  PaymentOptions,
  MarketItem,
  MarketBundleComponent,
  MarketSale,
  MarketSettings,
  MarketTerminalKeys,
  MarketDaySummary,
  TerminalReader,
  MarketDepartment,
  MarketPaymentMethod,
  MarketTerminalMode,
  CostingSettings,
  MarketDayExpense,
  InventoryScope,
  LabelPrintLog,
  MarketStockLog,
  TerminalTippingStatus,
  PrintRequest,
  PrintRequestStatus,
  StorefrontMode,
  WeeklyDrop,
  WeeklyDropAnalytics,
  WeeklyDropOrder,
  WeeklyDropSubscriber,
  SupportMessage,
  SupportMessageStatus,
  SupportSenderId,
} from "../types";
import { getDeviceToken, clearDeviceToken } from "./tokenStore";

const isDev = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
const API_BASE = isDev ? `http://${window.location.hostname}:8787` : "";

let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

async function authHeaders(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  const token = await getDeviceToken();
  const headers = { ...extra };
  if (token) headers["Authorization"] = `Bearer ${token}`;
  return headers;
}

interface ApiOrderCreate {
  customer_name: string;
  customer_id?: string | null;
  phone?: string | null;
  email?: string | null;
  pickup_date: string;
  pickup_time?: string | null;
  items_json: {
    name: string;
    qty: number;
    price: number;
    productId?: string | null;
    weeklyItemId?: string;
    flavors?: { flavor_id: string; name_en?: string; name_es?: string; qty: number }[];
    [key: string]: unknown;
  }[];
  total_cents: number;
  subtotal_cents: number;
  discount_cents: number;
  payment_method: string;
  payment_status: string;
  status?: string;
  notes?: string | null;
  source?: string;
  food_coloring?: string | null;
  language?: string;
}

interface ApiOrder {
  id: number;
  created_at: string;
  customer_name: string;
  customer_id: string | null;
  phone: string | null;
  email?: string | null;
  pickup_date: string;
  pickup_time: string | null;
  items_json: string;
  total_cents: number;
  subtotal_cents: number;
  discount_cents: number;
  payment_method: string;
  payment_sub_method: string | null;
  payment_status: string;
  status: string;
  notes: string | null;
  created_by: string;
  source: string;
  language?: string | null;
  food_coloring: string | null;
  inventory_deducted?: number;
  weekly_drop_id?: string | null;
  fulfillment_type?: "pickup" | "meetup" | "delivery" | null;
  fulfillment_label?: string | null;
  delivery_address?: string | null;
  delivery_zip?: string | null;
  delivery_zone_name?: string | null;
  delivery_fee_cents?: number;
}

export interface StatsResponse {
  active: number;
  pending: number;
  ready: number;
  done: number;
  cancelled: number;
  unpaid: number;
  paid: number;
}

export async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${API_BASE}${path}`;
  const headers = await authHeaders(
    (options?.headers as Record<string, string>) || {}
  );
  if (!headers["Content-Type"] && !(options?.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(url, { ...options, headers });
  if (res.status === 401) {
    await clearDeviceToken();
    if (onUnauthorized) onUnauthorized();
  }
  if (!res.ok) {
    let errorMsg = `API error ${res.status}`;
    let errBody: any = null;
    try {
      errBody = await res.json();
      errorMsg = errBody.error || errorMsg;
    } catch {}
    const err: any = new Error(errorMsg);
    err.status = res.status;
    err.body = errBody;
    throw err;
  }
  const data = await res.json();
  return data as T;
}

export async function fetchOrders(filters?: {
  status?: string;
  payment?: string;
  payment_status?: string;
  search?: string;
}): Promise<ApiOrder[]> {
  const params = new URLSearchParams();
  if (filters?.status) params.set("status", filters.status);
  if (filters?.payment) params.set("payment", filters.payment);
  if (filters?.payment_status) params.set("payment_status", filters.payment_status);
  if (filters?.search) params.set("search", filters.search);
  params.set("limit", "500");
  const qs = params.toString();
  const data = await apiFetch<{ orders: ApiOrder[] }>(`/api/orders${qs ? `?${qs}` : ""}`);
  return data.orders;
}

export async function createOrder(order: ApiOrderCreate): Promise<{ ok: boolean; id: number }> {
  return apiFetch("/api/orders", {
    method: "POST",
    body: JSON.stringify(order),
  });
}

export interface OrderItemPatch {
  name: string;
  qty: number;
  price: number;
  productId?: string | null;
  weeklyItemId?: string;
  emoji?: string;
  flavorNote?: string;
  flavors?: { flavor_id: string; name_en?: string; name_es?: string; qty: number }[];
  [key: string]: unknown;
}

export async function updateOrder(
  id: number,
  patch: {
    status?: string;
    payment_status?: string;
    payment_method?: string;
    payment_sub_method?: string | null;
    pickup_date?: string;
    notes?: string;
    email?: string;
    customer_id?: string | null;
    customer_name?: string;
    language?: "en" | "es";
    items_json?: OrderItemPatch[];
    discount_cents?: number;
  }
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/orders/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export interface ApiOrderEvent {
  id: number;
  order_id: number;
  created_at: string;
  actor: string | null;
  event: string;
}

export interface ApiOrderRefund {
  id: string;
  order_id: number;
  provider: string;
  provider_refund_id: string;
  provider_charge_ref?: string | null;
  amount_cents: number;
  reason?: string | null;
  note?: string | null;
  cancelled_order: number | boolean;
  actor?: string | null;
  status: string;
  created_at: string;
}

export async function fetchOrder(id: number): Promise<{ order: ApiOrder; events: ApiOrderEvent[]; refunds?: ApiOrderRefund[] }> {
  return apiFetch(`/api/orders/${id}`);
}

export async function refundOrderApi(
  orderId: number,
  payload: {
    amount_cents?: number;
    reason?: string;
    note?: string;
    cancel_order?: boolean;
    send_email?: boolean;
  }
): Promise<{
  ok: boolean;
  refund: {
    id: string;
    order_id: number;
    provider: string;
    provider_refund_id: string;
    amount_cents: number;
    is_full_refund: boolean;
    cancelled_order: boolean;
    status: string;
  };
  remaining_refundable_cents: number;
}> {
  return apiFetch(`/api/orders/${orderId}/refund`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function cancelOrder(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/orders/${id}`, {
    method: "DELETE",
  });
}

export async function deleteOrder(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/orders/${id}?permanent=true`, {
    method: "DELETE",
  });
}

export async function fetchStats(): Promise<StatsResponse> {
  return apiFetch<StatsResponse>("/api/stats");
}

// ─── Products ────────────────────────────────────────────────────────────────

export interface ApiProduct {
  id: string;
  name: string;
  name_es?: string | null;
  description?: string | null;
  description_es?: string | null;
  category: string;
  price: number;
  cost: number;
  sku?: string | null;
  emoji: string;
  image_url?: string | null;
  active: number | boolean;
  ingredients?: string | null;
  allergens?: string | null;
  flavor_groups?: FlavorGroup[];
  pack_sizes?: PackSize[] | string;
  recipe?: string | RecipeLine[];
  display_order?: number;
  auto_generate_label?: number | boolean;
  featured?: number | boolean;
  show_online?: number | boolean;
  flavor_deduction_map?: Record<string, Record<string, string[]>> | null;
  batch_yield?: number;
  labor_minutes?: number;
  packaging_cost_cents?: number;
  label_cost_cents?: number;
  overhead_cost_cents?: number;
  created_at?: string;
  updated_at?: string | null;
}

export interface ProductCreate {
  id: string;
  name: string;
  name_es?: string;
  description?: string;
  description_es?: string;
  category: string;
  price: number;
  cost?: number;
  sku?: string;
  emoji: string;
  image_url?: string;
  active?: boolean;
  ingredients?: string;
  allergens?: string;
  flavors?: string[] | string;
  recipe?: Array<{ inventoryItemId: string; qtyPerUnit: number }>;
  display_order?: number;
  featured?: boolean;
  show_online?: boolean;
  batch_yield?: number;
  labor_minutes?: number;
  packaging_cost_cents?: number;
  label_cost_cents?: number;
  overhead_cost_cents?: number;
}

export type ProductUpdate = Partial<ProductCreate>;

export async function fetchProducts(): Promise<ApiProduct[]> {
  const data = await apiFetch<{ products: ApiProduct[] }>("/api/products?include_hidden=1");
  return data.products;
}

export async function createProduct(p: ProductCreate): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/products", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export async function updateProduct(id: string, patch: ProductUpdate): Promise<{ ok: boolean }> {
  return apiFetch(`/api/products/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteProduct(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/products/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function uploadImage(file: File): Promise<{ url: string }> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${API_BASE}/api/upload`, { method: 'POST', body: form, headers: await authHeaders() });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Upload failed');
  }
  return res.json();
}

// ─── Gallery ───────────────────────────────────────────────────────────────

export interface ApiGalleryPhoto {
  id: string;
  product_id: string;
  title: string;
  title_es?: string | null;
  image_url: string;
  active: boolean;
  display_order: number;
  product_name?: string | null;
  product_name_es?: string | null;
  product_emoji?: string | null;
  product_display_order?: number;
}

export interface GalleryPhotoCreate {
  product_id: string;
  title: string;
  title_es?: string | null;
  image_url: string;
  display_order?: number;
  active?: boolean;
}

export type GalleryPhotoUpdate = Partial<GalleryPhotoCreate>;

export async function fetchGalleryAdmin(): Promise<ApiGalleryPhoto[]> {
  const data = await apiFetch<{ photos: ApiGalleryPhoto[] }>("/api/gallery/all");
  return data.photos;
}

export async function createGalleryPhoto(
  p: GalleryPhotoCreate
): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/gallery", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export async function updateGalleryPhoto(
  id: string,
  patch: GalleryPhotoUpdate
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/gallery/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteGalleryPhoto(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/gallery/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ─── Homepage slideshow ────────────────────────────────────────────────────

export interface ApiSlideshowSlide {
  id: string;
  title: string;
  title_es?: string | null;
  description?: string | null;
  description_es?: string | null;
  image_url: string;
  active: boolean;
  display_order: number;
}

export interface SlideshowSlideCreate {
  title: string;
  title_es?: string | null;
  description?: string | null;
  description_es?: string | null;
  image_url: string;
  display_order?: number;
  active?: boolean;
}

export type SlideshowSlideUpdate = Partial<SlideshowSlideCreate>;

export async function fetchSlideshowAdmin(): Promise<ApiSlideshowSlide[]> {
  const data = await apiFetch<{ slides: ApiSlideshowSlide[] }>("/api/slideshow/all");
  return data.slides;
}

export async function createSlideshowSlide(
  p: SlideshowSlideCreate
): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/slideshow", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

export async function updateSlideshowSlide(
  id: string,
  patch: SlideshowSlideUpdate
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/slideshow/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteSlideshowSlide(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/slideshow/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// ─── Inventory ─────────────────────────────────────────────────────────────

export interface ApiInventoryItem {
  id: string;
  name: string;
  category: string;
  quantity: number;
  unit: string;
  reorder_level: number;
  cost_per_unit: number;
  supplier?: string | null;
  ingredients_label?: string | null;
  allergens?: string;           // JSON array
  unit_weight?: number | null;
  active: number;
  barcode?: string | null;
  group_id?: string | null;
  nutrition_source?: string | null;
  nutrition_fetched_at?: string | null;
  scope?: InventoryScope;
  created_at?: string;
  updated_at?: string | null;
}

export interface InventoryItemCreate {
  id: string;
  name: string;
  category: string;
  quantity?: number;
  unit: string;
  reorder_level?: number;
  cost_per_unit?: number;
  supplier?: string;
  ingredients_label?: string;
  allergens?: string[] | string;
  unit_weight?: number | null;
  active?: boolean;
  barcode?: string | null;
  group_id?: string | null;
  nutrition_source?: string | null;
  nutrition_fetched_at?: string | null;
  scope?: InventoryScope;
}

export type InventoryItemUpdate = Partial<InventoryItemCreate>;

export async function fetchInventory(): Promise<ApiInventoryItem[]> {
  const data = await apiFetch<{ inventory: ApiInventoryItem[] }>("/api/inventory");
  return data.inventory;
}

export async function createInventoryItem(
  item: InventoryItemCreate
): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/inventory", {
    method: "POST",
    body: JSON.stringify(item),
  });
}

export async function updateInventoryItem(
  id: string,
  patch: InventoryItemUpdate
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/inventory/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteInventoryItem(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/inventory/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

// Lookup by scanned/typed barcode (case-insensitive). 404 if not bound to any active item.
export async function lookupInventoryByCode(
  code: string
): Promise<{ item: ApiInventoryItem } | { error: string; status?: number }> {
  const q = encodeURIComponent(code.trim());
  // apiFetch prepends API_BASE itself — pass a relative path.
  const url = `/api/inventory/lookup?code=${q}`;
  try {
    const data = await apiFetch<{ item: ApiInventoryItem }>(url);
    return { item: data.item };
  } catch (err: any) {
    return { error: err?.message || "Lookup failed", status: err?.status || 500 };
  }
}

// Atomic quantity adjust (delta may be negative). Used by the scan modal.
export async function adjustInventoryQuantity(
  id: string,
  delta: number
): Promise<{ ok: boolean; quantity: number } | { error: string }> {
  try {
    const data = await apiFetch<{ ok: boolean; quantity: number }>(
      `/api/inventory/${encodeURIComponent(id)}/adjust`,
      { method: "POST", body: JSON.stringify({ delta }) }
    );
    return { ok: true, quantity: Number(data.quantity) };
  } catch (err: any) {
    return { error: err?.message || "Adjust failed" };
  }
}

// ─── Ingredient groups ─────────────────────────────────────────────────────────

export interface ApiIngredientGroup {
  id: string;
  name: string;
  category: string | null;
  active_item_id: string | null;
  active: number;
  members: ApiInventoryItem[];
  used_by: string[];
}

export interface IngredientGroupCreate {
  id?: string;
  name: string;
  category?: string | null;
  active_item_id?: string | null;
}

export async function fetchInventoryGroups(): Promise<ApiIngredientGroup[]> {
  const data = await apiFetch<{ groups: ApiIngredientGroup[] }>("/api/inventory/groups");
  return data.groups;
}

export async function createInventoryGroup(g: IngredientGroupCreate): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/inventory/groups", {
    method: "POST",
    body: JSON.stringify(g),
  });
}

export async function updateInventoryGroup(
  id: string,
  patch: { name?: string; category?: string | null; active_item_id?: string | null }
): Promise<{ ok: boolean; affectedProductIds: string[] }> {
  return apiFetch(`/api/inventory/groups/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

// ─── Inventory enrichment (USDA FoodData Central + Open Food Facts) ──────────

export interface UsdaCandidate {
  fdcId: number;
  name: string;
  dataType: string;
  ingredients: string | null;
  foodCategory: string | null;
  portionGramWeight: number | null;
  per100g: { energy?: number; protein?: number; carbs?: number; fat?: number } | null;
  allergenHints: string[];
}

export interface OffProduct {
  name: string;
  brand: string | null;
  ingredients: string | null;
  allergens: string[];
  quantity: string | null;
  unitWeightLb: number | null;
  imageUrl: string | null;
}

export interface UsdaLookupResponse {
  candidates: UsdaCandidate[];
  demo?: boolean; // true when the worker fell back to DEMO_KEY (30 req/hr limit)
}

export async function lookupUsdaIngredient(
  q: string,
  limit = 5
): Promise<UsdaLookupResponse> {
  const params = new URLSearchParams({ q, limit: String(limit) });
  return apiFetch(`/api/inventory/lookup-ingredient?${params.toString()}`);
}

export async function enrichBarcode(
  code: string
): Promise<{ source: "off"; product: OffProduct | null }> {
  const params = new URLSearchParams({ code });
  return apiFetch(`/api/inventory/enrich?${params.toString()}`);
}

// ─── Scan audit trail ────────────────────────────────────────────────────────

export interface ScanEvent {
  id: number;
  inventory_id: string | null;
  code: string;
  action: string; // lookup|miss|bind|unbind|adjust|create|conflict|enrich_off|...
  delta: number | null;
  actor: string | null;
  source: string | null;
  meta: string | null;
  created_at: string;
}

export async function fetchScanHistory(
  inventoryId?: string,
  limit = 50
): Promise<ScanEvent[]> {
  const params = new URLSearchParams({ limit: String(limit) });
  const url = inventoryId
    ? `/api/inventory/${encodeURIComponent(inventoryId)}/scan-history`
    : "/api/inventory/scan-history";
  const data = await apiFetch<{ events: ScanEvent[] }>(`${url}?${params.toString()}`);
  return data.events;
}

// ─── Customers ───────────────────────────────────────────────────────────────

export interface ApiCustomer {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string | null;
  active: boolean;
}

export interface CustomerCreate {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  notes?: string;
}

export type CustomerUpdate = Partial<CustomerCreate>;

export async function fetchCustomers(): Promise<ApiCustomer[]> {
  const data = await apiFetch<{ customers: ApiCustomer[] }>("/api/customers");
  return data.customers;
}

export async function createCustomer(c: CustomerCreate): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/customers", {
    method: "POST",
    body: JSON.stringify(c),
  });
}

export async function updateCustomer(id: string, patch: CustomerUpdate): Promise<{ ok: boolean }> {
  return apiFetch(`/api/customers/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteCustomer(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/customers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export interface DuplicatePair {
  survivingCandidate: ApiCustomer;
  mergedCandidate: ApiCustomer;
  matchedBy: string;
  confidence: string;
}

export async function apiGetDuplicateCustomers(): Promise<DuplicatePair[]> {
  const data = await apiFetch<{ duplicates: DuplicatePair[] }>("/api/customers/duplicates");
  return data.duplicates || [];
}

export async function apiMergeCustomers(
  survivingId: string,
  mergedId: string
): Promise<{ ok: boolean; survivingId: string; relinkedOrderCount: number }> {
  return apiFetch("/api/customers/merge", {
    method: "POST",
    body: JSON.stringify({ survivingId, mergedId }),
  });
}

export async function apiReverseMerge(mergeId: string): Promise<{ ok: boolean; restoredId: string }> {
  return apiFetch(`/api/customers/merge/${mergeId}/reverse`, {
    method: "POST",
  });
}

export async function apiRelinkOrder(
  orderId: number,
  customerId: string | null
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/orders/${orderId}`, {
    method: "PATCH",
    body: JSON.stringify({ customer_id: customerId }),
  });
}

// ─── Payments ─────────────────────────────────────────────────────────────────

export interface ApiPayment {
  id: string;
  orderId: number | null;
  orderNumber: string | null;
  customerName: string;
  amount: number;
  method: PaymentMethod;
  methodDetails: string | null;
  date: string;
  createdAt: string;
  active: boolean;
}

export interface PaymentCreate {
  id: string;
  orderId?: number | null;
  orderNumber?: string | null;
  customerName: string;
  /** DOLLARS, not cents — payments.amount is a REAL column (migrations/0006). */
  amount: number;
  method: PaymentMethod;
  methodDetails?: string | null;
  date?: string;
  /**
   * true (default, omitted) supersedes earlier payments for the order.
   * false appends a top-up so a deposit survives the balance that settles it.
   */
  replace?: boolean;
}

/** The cents-denominated input the store and Orders.tsx both hold. */
export interface PaymentRecordInput {
  id: string;
  orderId: number;
  orderNumber?: string | null;
  customerName: string;
  amountCents: number;
  method: PaymentMethod;
  subMethod?: string | null;
  date?: string;
  replace?: boolean;
}

/**
 * Build the wire body from the cents the UI does its balance maths in.
 *
 * The conversion lives here rather than in the React callback so it can be
 * pinned by a test: getting it wrong is what turned a $1.30 deposit into a
 * $13.00 over-collection.
 */
export function buildPaymentCreate(input: PaymentRecordInput): PaymentCreate {
  return {
    id: input.id,
    orderId: input.orderId,
    orderNumber: input.orderNumber ?? null,
    customerName: input.customerName,
    // amountCents because the modal and Orders both do balance maths in cents;
    // the wire format is dollars to match the REAL column.
    amount: input.amountCents / 100,
    method: input.method,
    methodDetails: input.subMethod ?? null,
    date: input.date ?? new Date().toISOString(),
    // Left undefined when unset so the key is omitted and the server applies
    // its own replace=true default rather than us asserting one.
    replace: input.replace,
  };
}

export interface PaymentResult {
  ok: boolean;
  id: string;
  paymentStatus?: PaymentStatus;
  balanceCents?: number;
}

export interface PaymentOutcome {
  ok: boolean;
  paymentStatus: PaymentStatus | null;
  balanceCents: number | null;
  /** True only when the server actually reported both derived fields. */
  determined: boolean;
}

/**
 * Read the server's derived status without inventing one.
 *
 * The handler omits paymentStatus and balanceCents entirely when the order was
 * deleted mid-flight or a post-commit step failed, so a caller can tell
 * "nothing is due" apart from "we could not determine this". Defaulting those
 * to "unpaid"/0 would re-fabricate the exact lie the server avoided.
 */
export function readPaymentResult(
  result: Partial<PaymentResult> | null | undefined,
): PaymentOutcome {
  const paymentStatus = result?.paymentStatus ?? null;
  const balanceCents = result?.balanceCents ?? null;
  return {
    ok: Boolean(result?.ok),
    paymentStatus,
    balanceCents,
    determined: paymentStatus !== null && balanceCents !== null,
  };
}

export async function fetchPayments(includeVoided = false): Promise<ApiPayment[]> {
  const data = await apiFetch<{ payments: ApiPayment[] }>(
    `/api/payments${includeVoided ? "?include_voided=1" : ""}`
  );
  return data.payments;
}

export async function createPayment(p: PaymentCreate): Promise<PaymentResult> {
  return apiFetch("/api/payments", {
    method: "POST",
    body: JSON.stringify(p),
  });
}

/**
 * Cents already collected on an order, from rows that were just read.
 *
 * `amount` is a REAL column (migrations/0006), so each row is rounded to cents
 * individually rather than summing floats and rounding once at the end.
 */
export function paidCentsForOrder(rows: Payment[], orderId: string): number {
  return rows
    .filter((p) => p.orderId === orderId)
    .reduce((sum, p) => sum + Math.round(p.amount * 100), 0);
}

/**
 * Cents still owed on an order, read through a caller-supplied ledger read.
 *
 * The read is a parameter on purpose: the balance must be totalled from rows
 * fetched inside this call, never from a `payments` array captured at render
 * time. OrderModal records the new-order deposit *after* the order-creation
 * refresh has already run, so a render-time array is missing the deposit and
 * `total - 0` charges the whole order on top of it — order 52, $13.00
 * collected against a $1.30 deposit.
 *
 * The reader must also REJECT when the fetch fails. An empty list is not a
 * neutral answer to "what is outstanding", it is the answer $13.00: this
 * function cannot tell rows nobody paid from rows it never received, and would
 * charge the difference. A lenient reader has to be rethrown from, which is why
 * the caller passes refreshPayments({ strict: true }).
 */
export async function remainingBalanceCents(
  readPayments: () => Promise<Payment[]>,
  orderId: string,
  totalCents: number,
): Promise<number> {
  const rows = await readPayments();
  return Math.max(0, totalCents - paidCentsForOrder(rows, orderId));
}

export async function deletePayment(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/payments/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/**
 * Un-void a payment.
 *
 * Its own verb and path, NOT `deletePayment`: that route sets `active = 0`, so
 * calling it on an already-voided row is a no-op that still returns ok — the
 * Restore button did nothing at all. The server also re-derives the order's
 * payment_status from the ledger on this path, which is why it is a real call
 * and not a local list edit.
 */
export async function restorePayment(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/payments/${encodeURIComponent(id)}/restore`, {
    method: "POST",
  });
}

// ─── Receipts ─────────────────────────────────────────────────────────────────

export interface ApiReceipt {
  id: string;
  orderId: number;
  orderNumber: string | null;
  customerName: string;
  email: string | null;
  itemsJson: string;
  totalCents: number;
  paymentMethod: string;
  paymentSubMethod: string | null;
  orderStatus: string;
  language: string | null;
  status: "sent" | "printed" | "failed";
  messageId: string | null;
  sentAt: string;
  createdAt: string;
}

export async function fetchReceipts(filters?: {
  order_id?: string;
  email?: string;
  search?: string;
}): Promise<ApiReceipt[]> {
  const params = new URLSearchParams();
  if (filters?.order_id) params.set("order_id", filters.order_id);
  if (filters?.email) params.set("email", filters.email);
  if (filters?.search) params.set("search", filters.search);
  params.set("limit", "500");
  const qs = params.toString();
  const data = await apiFetch<{ receipts: ApiReceipt[] }>(`/api/receipts${qs ? `?${qs}` : ""}`);
  return data.receipts;
}

export async function resendReceiptApi(id: string): Promise<{ ok: boolean; status: string; messageId: string | null }> {
  return apiFetch(`/api/receipts/${encodeURIComponent(id)}/resend`, { method: "POST" });
}

export async function generateReceiptApi(orderId: number): Promise<{ ok: boolean; receiptId: string; status: string; messageId: string | null }> {
  return apiFetch(`/api/orders/${orderId}/generate-receipt`, { method: "POST" });
}

export function receiptHtmlUrl(receiptId: string, lang?: 'en' | 'es'): string {
  const base = `${API_BASE}/api/receipts/${encodeURIComponent(receiptId)}/html`;
  return lang ? `${base}?lang=${lang}` : base;
}

export async function downloadReceiptHtml(receiptId: string, lang?: 'en' | 'es'): Promise<void> {
  const url = receiptHtmlUrl(receiptId, lang);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error('fetch failed');
    const html = await res.text();
    const blob = new Blob([html], { type: 'text/html' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = `receipt-${receiptId}${lang ? `-${lang}` : ''}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}

export async function shareReceipt(receiptId: string, lang?: 'en' | 'es'): Promise<boolean> {
  const url = receiptHtmlUrl(receiptId, lang);
  const absolute = url.startsWith('http') ? url : `${window.location.origin}${url}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: `Receipt ${receiptId}`, url: absolute });
      return true;
    } catch { return false; }
  }
  return false;
}

export interface ApiMissingReceiptOrder {
  id: number;
  customer_name: string;
  email: string | null;
  phone: string | null;
  created_at: string;
  pickup_date: string;
  payment_status: string;
  status: string;
  total_cents: number;
  language: string;
  receipt_attempts: number;
  last_receipt_status: string | null;
  last_receipt_at: string | null;
}

export interface SendReceiptsResult {
  results: { id: number; ok: boolean; status: "sent" | "failed" | "skipped"; messageId?: string | null; reason?: string }[];
  sent: number;
  failed: number;
  skipped: number;
}

export async function fetchOrderRaw(id: number): Promise<{ order: ApiOrder; events: ApiOrderEvent[] }> {
  return apiFetch(`/api/orders/${id}`);
}

export async function fetchMissingReceipts(search?: string): Promise<ApiMissingReceiptOrder[]> {
  const params = new URLSearchParams();
  if (search) params.set("search", search);
  params.set("limit", "500");
  const data = await apiFetch<{ orders: ApiMissingReceiptOrder[] }>(`/api/orders/missing-receipts?${params.toString()}`);
  return data.orders || [];
}

export async function sendMissingReceiptsApi(
  ids: number[],
  language: "auto" | "en" | "es",
): Promise<SendReceiptsResult> {
  return apiFetch(`/api/orders/send-receipts`, {
    method: "POST",
    body: JSON.stringify({ ids, language }),
  });
}

// ─── Label templates ──────────────────────────────────────────────────────────

export interface ApiLabelTemplate {
  id: string;
  name: string;
  shape: string | null;
  bgColor: string | null;
  accentColor: string | null;
  textColor: string | null;
  businessName: string | null;
  productName: string | null;
  details: string | null;
  ingredients: string | null;
  allergens: string | null;
  netWeight: string | null;
  netWeightUS: string | null;
  netWeightMetric: string | null;
  price: string | null;
  showPrice: number | null;
  showBestBy: number | null;
  bestByDays: number | null;
  logoEmoji: string | null;
  logoImage: string | null;
  logoSize: number | null;
  font: string | null;
  businessIdMode: string | null;
  address: string | null;
  phoneNumber: string | null;
  registrationNumber: string | null;
  showDisclaimer: number | null;
  labelWidth: number | null;
  labelHeight: number | null;
  orientation: string | null;
  websiteUrl: string | null;
  elements: string | null;
  disclaimerVariant: string | null;
  productType: string | null;
  allergenTags: string | null;
  noAllergensConfirmed: number | null;
  nutrientClaim: number | null;
  bgImage: string | null;
  averyPreset: string | null;
  bestByDate: string | null;
  displayOrder: number;
  active: boolean;
  templateKind: string | null;
  productId: string | null;
  linkedMarketItemId: string | null;
}

export interface LabelTemplateCreate {
  id: string;
  name: string;
  shape?: string | null;
  bgColor?: string | null;
  accentColor?: string | null;
  textColor?: string | null;
  businessName?: string | null;
  productName?: string | null;
  details?: string | null;
  ingredients?: string | null;
  allergens?: string | null;
  netWeight?: string | null;
  netWeightUS?: string | null;
  netWeightMetric?: string | null;
  price?: string | null;
  showPrice?: boolean | null;
  showBestBy?: boolean | null;
  bestByDays?: number | null;
  logoEmoji?: string | null;
  logoImage?: string | null;
  logoSize?: number | null;
  font?: string | null;
  businessIdMode?: string | null;
  address?: string | null;
  phoneNumber?: string | null;
  registrationNumber?: string | null;
  showDisclaimer?: boolean | null;
  labelWidth?: number | null;
  labelHeight?: number | null;
  orientation?: string | null;
  websiteUrl?: string | null;
  elements?: unknown;
  disclaimerVariant?: string | null;
  productType?: string | null;
  allergenTags?: string[];
  noAllergensConfirmed?: boolean | null;
  nutrientClaim?: boolean | null;
  bgImage?: string | null;
  averyPreset?: string | null;
  displayOrder?: number | null;
  templateKind?: "product" | "order" | "custom" | null;
  productId?: string | null;
  linkedMarketItemId?: string | null;
}

export type LabelTemplateUpdate = Partial<LabelTemplateCreate>;

export async function fetchLabelTemplates(): Promise<ApiLabelTemplate[]> {
  const data = await apiFetch<{ labelTemplates: ApiLabelTemplate[] }>("/api/labels");
  return data.labelTemplates;
}

export async function createLabelTemplate(t: LabelTemplateCreate): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/labels", {
    method: "POST",
    body: JSON.stringify(t),
  });
}

export async function updateLabelTemplate(id: string, patch: LabelTemplateUpdate): Promise<{ ok: boolean }> {
  return apiFetch(`/api/labels/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteLabelTemplate(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/labels/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export async function recordLabelPrintApi(
  labelId: string,
  payload: {
    copies: number;
    method?: "bluetooth" | "browser" | "pdf";
    is_reprint?: boolean;
    sync_stock?: boolean;
    linked_market_item_id?: string | null;
    label_name?: string;
    note?: string;
  }
): Promise<{ ok: boolean; log: LabelPrintLog | null; updated_item: MarketItem | null }> {
  return apiFetch(`/api/labels/${encodeURIComponent(labelId || "new")}/prints`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function fetchLabelPrintLogsApi(params: {
  label_id?: string;
  market_item_id?: string;
  limit?: number;
} = {}): Promise<LabelPrintLog[]> {
  const qs = new URLSearchParams();
  if (params.label_id) qs.set("label_id", params.label_id);
  if (params.market_item_id) qs.set("market_item_id", params.market_item_id);
  if (params.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  const data = await apiFetch<{ logs: LabelPrintLog[] }>(
    `/api/labels/print-logs${query ? `?${query}` : ""}`
  );
  return data.logs || [];
}

// ─── Business profile (singleton) ─────────────────────────────────────────────

export interface ApiBusinessProfile {
  id: string;
  name: string | null;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  registrationNumber: string | null;
  businessType: string | null;
  acceptedMethods: string | null;
  cashtag: string | null;
  venmoHandle: string | null;
  applePayEnabled: number | null;
  stripeConnected: number | null;
  updatedAt: string | null;
  reminders?: string | null;
}

export async function fetchProfile(): Promise<ApiBusinessProfile | null> {
  const data = await apiFetch<{ profile: ApiBusinessProfile | null }>("/api/profile");
  return data.profile;
}

export async function updateProfile(p: BusinessProfile): Promise<{ ok: boolean }> {
  return apiFetch("/api/profile", {
    method: "PUT",
    body: JSON.stringify(p),
  });
}

// ─── Seed reset ────────────────────────────────────────────────────────────────

export async function resetSeedData(): Promise<{ ok: boolean }> {
  return apiFetch("/api/seed/reset", {
    method: "POST",
  });
}

// ─── Label generation ──────────────────────────────────────────────────────────

export async function generateOrderLabels(orderId: number): Promise<{ ok: boolean; orderId: number; generated: number }> {
  return apiFetch(`/api/orders/${orderId}/generate-labels`, { method: "POST" });
}

export async function backfillAllOrderLabels(): Promise<{ ok: boolean; ordersProcessed: number; labelsGenerated: number }> {
  return apiFetch("/api/orders/backfill-labels", { method: "POST" });
}

// ─── Site content + testimonials (homepage editing) ───────────────────────────

export interface SiteContentEntry {
  value_en?: string | null;
  value_es?: string | null;
  image_url?: string | null;
}

export type SiteContentMap = Record<string, SiteContentEntry>;

export interface ApiTestimonial {
  id: string;
  quote_en: string;
  quote_es?: string | null;
  author?: string | null;
  occasion?: string | null;
  published: boolean;
  display_order: number;
  created_at?: string;
  updated_at?: string | null;
}

export interface TestimonialCreate {
  quote_en: string;
  quote_es?: string;
  author?: string;
  occasion?: string;
  published?: boolean;
  display_order?: number;
}

export type TestimonialUpdate = Partial<TestimonialCreate>;

export async function fetchSite(): Promise<{ content: SiteContentMap; testimonials: ApiTestimonial[] }> {
  return apiFetch("/api/site");
}

export async function saveSiteContent(
  content: SiteContentMap
): Promise<{ ok: boolean; updated: number }> {
  return apiFetch("/api/site", { method: "PUT", body: JSON.stringify({ content }) });
}

export async function fetchTestimonials(): Promise<ApiTestimonial[]> {
  const data = await apiFetch<{ testimonials: ApiTestimonial[] }>("/api/testimonials");
  return data.testimonials;
}

export async function createTestimonial(t: TestimonialCreate): Promise<{ ok: boolean; id: string }> {
  return apiFetch("/api/testimonials", { method: "POST", body: JSON.stringify(t) });
}

export async function updateTestimonial(id: string, patch: TestimonialUpdate): Promise<{ ok: boolean }> {
  return apiFetch(`/api/testimonials/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteTestimonial(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/testimonials/${encodeURIComponent(id)}`, { method: "DELETE" });
}

// ─── Inventory deduction ────────────────────────────────────────────────────

export async function deductInventory(orderId: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/orders/${orderId}/deduct`, { method: "POST" });
}

// ─── Gallery (alias) ────────────────────────────────────────────────────────

export const fetchGalleryPhotos = fetchGalleryAdmin;

// ─── Quotes ────────────────────────────────────────────────────────────────

export interface ApiQuoteItem {
  id: number;
  product_type: 'cake' | 'cakepops' | 'cupcakes' | 'product' | 'custom';
  details: Record<string, any>;
  reference_image_url?: string | null;
  product_id?: string | null;
  price_cents?: number | null;
}

export interface ApiQuoteAccessoryCatalogItem {
  id: string;
  name: string;
  name_es: string | null;
  price_cents: number;
  reason: string | null;
  reason_es: string | null;
  category: string;
  active: number | boolean;
  display_order: number;
}

export interface ApiQuoteAccessory {
  id: number;
  quote_id?: number;
  accessory_id: string | null;
  name: string;
  name_es: string | null;
  qty: number;
  unit_price_cents: number;
  reason: string | null;
  reason_es: string | null;
  sort_order: number;
}

export interface QuoteAccessoryInput {
  accessory_id?: string | null;
  name: string;
  name_es?: string | null;
  qty?: number;
  unit_price_cents: number;
  reason?: string | null;
  reason_es?: string | null;
}

export interface QuoteAccessoryCatalogInput {
  name: string;
  name_es?: string | null;
  price_cents: number;
  reason?: string | null;
  reason_es?: string | null;
  category?: string;
  active?: boolean;
  display_order?: number;
}

export interface ApiQuote {
  id: number;
  status: string;
  customer_name: string;
  email: string;
  phone: string | null;
  language: string;
  occasion: string | null;
  serving_size: string | null;
  cake_flavor: string;
  filling: string | null;
  frosting: string | null;
  toppings?: string[];
  dietary?: string[];
  reference_image_url: string | null;
  comments: string | null;
  desired_date: string | null;
  budget: string | null;
  quoted_price: number | null;
  deposit_percent?: number;
  deposit_paid_at?: string | null;
  admin_notes: string | null;
  converted_order_id: number | null;
  items?: ApiQuoteItem[];
  accessories?: ApiQuoteAccessory[];
  inspiration?: { product_id?: string; title?: string; image_url?: string }[];
  created_at: string;
  updated_at: string;
}

export async function fetchQuotes(): Promise<ApiQuote[]> {
  const data = await apiFetch<{ quotes: ApiQuote[] }>("/api/quotes");
  return data.quotes;
}

export interface QuotePatch {
  quoted_price?: number | null;
  deposit_percent?: number;
  admin_notes?: string | null;
  status?: string;
  customer_name?: string;
  email?: string;
  phone?: string | null;
  language?: "es" | "en";
  desired_date?: string | null;
  occasion?: string | null;
}

export async function updateQuote(
  id: number,
  patch: QuotePatch
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/quotes/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function deleteQuote(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/quotes/${id}`, { method: "DELETE" });
}

export async function convertQuote(
  id: number,
  deposit_amount_cents: number,
  payment_method: string
): Promise<{ ok: boolean; order_id: number; payment_status: string; already?: boolean }> {
  return apiFetch(`/api/quotes/${id}/convert`, {
    method: "POST",
    body: JSON.stringify({ deposit_amount_cents, payment_method }),
  });
}

export async function uploadQuoteImage(file: File): Promise<{ url: string }> {
  const form = new FormData();
  form.append('file', file);
  const res = await fetch(`${API_BASE}/api/quotes/upload-image`, { method: 'POST', body: form, headers: await authHeaders() });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || 'Upload failed');
  }
  return res.json();
}

export interface CreateQuotePayload {
  customer_name: string;
  email: string;
  phone?: string | null;
  language: 'es' | 'en';
  occasion?: string | null;
  dietary?: string[];
  comments?: string | null;
  desired_date?: string | null;
  budget?: string | null;
  reference_image_url?: string | null;
  quoted_price?: number | null;
  deposit_percent?: number;
  items: {
    product_type: 'cake' | 'cakepops' | 'cupcakes' | 'product' | 'custom';
    details: Record<string, unknown>;
    reference_image_url?: string | null;
    product_id?: string | null;
    price_cents?: number | null;
  }[];
  accessories?: QuoteAccessoryInput[];
}

export async function createQuote(payload: CreateQuotePayload): Promise<{ ok: boolean; id: number }> {
  return apiFetch('/api/quotes', { method: 'POST', body: JSON.stringify(payload) });
}

export function quoteHtmlUrl(id: number | string, lang?: 'en' | 'es'): string {
  return `${API_BASE}/api/quotes/${id}/html${lang ? `?lang=${lang}` : ''}`;
}

export interface QuoteItemInput {
  product_type: "cake" | "cakepops" | "cupcakes" | "product" | "custom";
  details: Record<string, unknown>;
  reference_image_url?: string | null;
  product_id?: string | null;
  price_cents?: number | null;
}

export async function emailQuote(id: number): Promise<{ ok: boolean; status: string }> {
  return apiFetch(`/api/quotes/${id}/email`, { method: "POST" });
}

export async function addQuoteItem(id: number, item: QuoteItemInput): Promise<{ ok: boolean; item: ApiQuoteItem }> {
  return apiFetch(`/api/quotes/${id}/items`, { method: "POST", body: JSON.stringify(item) });
}

export async function updateQuoteItem(
  id: number,
  itemId: number,
  patch: { details?: Record<string, unknown>; reference_image_url?: string | null; product_id?: string | null; price_cents?: number | null },
): Promise<{ ok: boolean; item: ApiQuoteItem }> {
  return apiFetch(`/api/quotes/${id}/items/${itemId}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteQuoteItem(id: number, itemId: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/quotes/${id}/items/${itemId}`, { method: "DELETE" });
}

export async function fetchQuoteAccessories(): Promise<ApiQuoteAccessoryCatalogItem[]> {
  const data = await apiFetch<{ accessories: ApiQuoteAccessoryCatalogItem[] }>("/api/quote-accessories");
  return data.accessories || [];
}

export async function createQuoteAccessory(
  payload: QuoteAccessoryCatalogInput,
): Promise<{ ok: boolean; accessory: ApiQuoteAccessoryCatalogItem }> {
  return apiFetch("/api/quote-accessories", { method: "POST", body: JSON.stringify(payload) });
}

export async function updateQuoteAccessory(
  id: string,
  patch: Partial<QuoteAccessoryCatalogInput>,
): Promise<{ ok: boolean; accessory: ApiQuoteAccessoryCatalogItem }> {
  return apiFetch(`/api/quote-accessories/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteQuoteAccessory(id: string): Promise<{ ok: boolean }> {
  return apiFetch(`/api/quote-accessories/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function addQuoteLineAccessory(
  quoteId: number,
  accessory: QuoteAccessoryInput,
): Promise<{ ok: boolean; accessory: ApiQuoteAccessory }> {
  return apiFetch(`/api/quotes/${quoteId}/accessories`, { method: "POST", body: JSON.stringify(accessory) });
}

export async function updateQuoteLineAccessory(
  quoteId: number,
  accId: number,
  patch: Partial<QuoteAccessoryInput>,
): Promise<{ ok: boolean; accessory: ApiQuoteAccessory }> {
  return apiFetch(`/api/quotes/${quoteId}/accessories/${accId}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteQuoteLineAccessory(quoteId: number, accId: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/quotes/${quoteId}/accessories/${accId}`, { method: "DELETE" });
}

// ─── Trusted devices (home-screen app auth) ────────────────────────────────

export interface DeviceInfo {
  id: number;
  label: string | null;
  created_at: string;
  last_used_at: string;
  expires_at: string;
}

export interface AuthVerifyResponse {
  email: string;
  id?: number | null;
  label?: string | null;
  expiresAt?: string | null;
  ttlDays?: number;
}

export async function mintDeviceTokenApi(
  label?: string,
  opts?: { signal?: AbortSignal }
): Promise<{
  id?: number | null;
  token: string;
  expiresAt: string;
  email?: string;
  label?: string;
  ttlDays?: number;
}> {
  return apiFetch("/api/auth/device-token", { method: "POST", body: JSON.stringify({ label }), signal: opts?.signal });
}

export async function verifyAuthApi(): Promise<AuthVerifyResponse> {
  return apiFetch<AuthVerifyResponse>("/api/auth/verify");
}

export async function fetchDevices(): Promise<DeviceInfo[]> {
  const data = await apiFetch<{ devices: DeviceInfo[] }>("/api/auth/devices");
  return data.devices;
}

export async function renameDeviceApi(id: number, label: string): Promise<{ ok: boolean; id: number; label: string }> {
  return apiFetch(`/api/auth/devices/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ label }),
  });
}

export async function revokeDeviceApi(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/auth/devices/${id}/revoke`, { method: "POST" });
}

export async function revokeAllDevicesApi(): Promise<{ ok: boolean }> {
  return apiFetch("/api/auth/revoke-all", { method: "POST" });
}

export async function signOutCurrentDeviceApi(): Promise<{ ok: boolean }> {
  return apiFetch("/api/auth/device-token", { method: "DELETE" });
}

// ─── Invoices ─────────────────────────────────────────────────────────────────

export interface ApiInvoiceItem {
  id: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  sort_order: number;
}

interface ApiInvoice {
  id: number;
  number: string;
  status: string;
  customer_name: string;
  email: string;
  phone: string | null;
  language: string;
  customer_id: string | null;
  issue_date: string;
  due_date: string | null;
  payment_options: string;
  total_cents: number;
  notes: string | null;
  admin_notes: string | null;
  public_token: string;
  paid_cents: number;
  paid_at: string | null;
  payment_method: string | null;
  converted_order_id: number | null;
  items: ApiInvoiceItem[];
  created_at: string;
  updated_at: string;
}

function mapInvoice(r: ApiInvoice): Invoice {
  return {
    id: r.id,
    number: r.number,
    status: r.status as Invoice["status"],
    customerName: r.customer_name,
    email: r.email,
    phone: r.phone,
    language: (r.language === "en" ? "en" : "es") as Invoice["language"],
    customerId: r.customer_id,
    issueDate: r.issue_date,
    dueDate: r.due_date,
    paymentOptions: (["full", "deposit", "both"].includes(r.payment_options)
      ? r.payment_options : "both") as PaymentOptions,
    totalCents: r.total_cents,
    notes: r.notes,
    adminNotes: r.admin_notes,
    publicToken: r.public_token,
    paidCents: r.paid_cents,
    paidAt: r.paid_at,
    paymentMethod: r.payment_method,
    convertedOrderId: r.converted_order_id,
    items: (r.items || []).map((i) => ({
      id: i.id,
      description: i.description,
      qty: i.qty,
      unit_price_cents: i.unit_price_cents,
      sort_order: i.sort_order,
    })),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export interface InvoiceItemInput {
  description: string;
  qty: number;
  unit_price_cents: number;
}

export interface CreateInvoicePayload {
  customer_name: string;
  email: string;
  phone?: string | null;
  language: "es" | "en";
  customer_id?: string | null;
  due_date?: string | null;
  payment_options: PaymentOptions;
  notes?: string | null;
  admin_notes?: string | null;
  items: InvoiceItemInput[];
  send?: boolean;
}

export async function fetchInvoices(): Promise<Invoice[]> {
  const data = await apiFetch<{ invoices: ApiInvoice[] }>("/api/invoices");
  return data.invoices.map(mapInvoice);
}

export async function fetchInvoice(id: number): Promise<Invoice> {
  const data = await apiFetch<{ invoice: ApiInvoice }>(`/api/invoices/${id}`);
  return mapInvoice(data.invoice);
}

export async function createInvoice(
  payload: CreateInvoicePayload
): Promise<{ ok: boolean; id: number; number: string; sent: boolean }> {
  return apiFetch("/api/invoices", { method: "POST", body: JSON.stringify(payload) });
}

export async function updateInvoice(
  id: number,
  patch: Partial<{
    customer_name: string; email: string; phone: string | null;
    language: "es" | "en"; due_date: string | null; customer_id: string | null;
    payment_options: PaymentOptions; notes: string | null; admin_notes: string | null;
  }>
): Promise<{ ok: boolean }> {
  return apiFetch(`/api/invoices/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteInvoice(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/invoices/${id}`, { method: "DELETE" });
}

export async function voidInvoice(id: number): Promise<{ ok: boolean }> {
  return apiFetch(`/api/invoices/${id}/void`, { method: "POST" });
}

export async function sendInvoice(id: number): Promise<{ ok: boolean; status: string }> {
  return apiFetch(`/api/invoices/${id}/send`, { method: "POST" });
}

export interface SendStatementResult {
  ok: boolean;
  status?: string;
  balanceCents?: number;
  lastSentAt?: string | null;
  error?: string;
}

export async function sendOrderStatement(orderId: number): Promise<SendStatementResult> {
  return apiFetch(`/api/orders/${orderId}/send-statement`, { method: "POST" });
}

export interface SendOverdueResult {
  ok: boolean;
  sent: number;
  failed: number;
  skipped: Record<string, number>;
}

export async function sendOverdueStatements(): Promise<SendOverdueResult> {
  return apiFetch(`/api/orders/send-statements`, { method: "POST" });
}

export async function addInvoiceItem(
  id: number, item: InvoiceItemInput
): Promise<{ ok: boolean; item: ApiInvoiceItem; total_cents: number }> {
  return apiFetch(`/api/invoices/${id}/items`, { method: "POST", body: JSON.stringify(item) });
}

export async function updateInvoiceItem(
  id: number, itemId: number, patch: Partial<InvoiceItemInput>
): Promise<{ ok: boolean; total_cents: number }> {
  return apiFetch(`/api/invoices/${id}/items/${itemId}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export async function deleteInvoiceItem(
  id: number, itemId: number
): Promise<{ ok: boolean; total_cents: number }> {
  return apiFetch(`/api/invoices/${id}/items/${itemId}`, { method: "DELETE" });
}

export function invoiceHtmlUrl(id: number, lang?: "en" | "es"): string {
  const base = `${API_BASE}/api/invoices/${id}/html`;
  return lang ? `${base}?lang=${lang}` : base;
}

export function invoicePayUrl(invoice: Invoice): string {
  return `https://muy-rico.com/pay-invoice.html?inv=${invoice.id}&t=${encodeURIComponent(invoice.publicToken)}`;
}

export async function downloadInvoiceHtml(id: number, lang?: "en" | "es"): Promise<void> {
  const url = invoiceHtmlUrl(id, lang);
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error("fetch failed");
    const html = await res.text();
    const blob = new Blob([html], { type: "text/html" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `invoice-${id}${lang ? `-${lang}` : ""}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch {
    window.open(url, "_blank", "noopener");
  }
}

export async function shareInvoice(invoice: Invoice): Promise<"shared" | "copied" | "failed"> {
  const url = invoicePayUrl(invoice);
  const text = invoice.language === "es"
    ? `Tu factura ${invoice.number}. Paga en línea:`
    : `Your invoice ${invoice.number}. Pay online:`;
  if (navigator.share) {
    try {
      await navigator.share({ title: `Muy Rico — ${invoice.number}`, text, url });
      return "shared";
    } catch { return "failed"; }
  }
  try {
    await navigator.clipboard.writeText(url);
    return "copied";
  } catch {
    return "failed";
  }
}

// ─── Market Day POS & WisePOS E Terminal ─────────────────────────────────────

export async function fetchMarketItems(includeInactive = false): Promise<MarketItem[]> {
  const qs = includeInactive ? "?include_inactive=1" : "";
  const data = await apiFetch<{ items: MarketItem[] }>(`/api/market/items${qs}`);
  return data.items;
}

export async function createMarketItemApi(item: {
  name: string;
  department: MarketDepartment;
  price_cents: number;
  taxable?: boolean;
  emoji?: string;
  image_url?: string | null;
  stock_qty?: number | null;
  source_product_id?: string | null;
  display_order?: number;
  material_cost_cents?: number;
  packaging_cost_cents?: number;
  label_cost_cents?: number;
  labor_minutes?: number;
  batch_yield?: number;
  filament_grams?: number;
  filament_cost_per_kg_cents?: number | null;
  hardware_cost_cents?: number;
  print_time_minutes?: number;
  parts_per_plate?: number;
  failure_rate_pct?: number;
  bundle_items?: MarketBundleComponent[];
  show_online?: boolean;
  print_category?: string | null;
  public_description?: string | null;
  public_description_es?: string | null;
}): Promise<MarketItem> {
  const data = await apiFetch<{ item: MarketItem }>("/api/market/items", {
    method: "POST",
    body: JSON.stringify(item),
  });
  return data.item;
}

export async function updateMarketItemApi(
  id: string,
  patch: Partial<{
    name: string;
    department: MarketDepartment;
    price_cents: number;
    taxable: boolean;
    emoji: string;
    image_url: string | null;
    stock_qty: number | null;
    display_order: number;
    active: boolean;
    material_cost_cents: number;
    packaging_cost_cents: number;
    label_cost_cents: number;
    labor_minutes: number;
    batch_yield: number;
    filament_grams: number;
    filament_cost_per_kg_cents: number | null;
    hardware_cost_cents: number;
    print_time_minutes: number;
    parts_per_plate: number;
    failure_rate_pct: number;
    bundle_items: MarketBundleComponent[];
    show_online: boolean;
    print_category: string | null;
    public_description: string | null;
    public_description_es: string | null;
  }>
): Promise<MarketItem> {
  const data = await apiFetch<{ item: MarketItem }>(`/api/market/items/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.item;
}

export async function deleteMarketItemApi(id: string): Promise<void> {
  await apiFetch(`/api/market/items/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function importMarketItemsFromMenuApi(
  items: Array<{ product_id: string; price_cents: number; stock_qty?: number | null; name?: string }>
): Promise<MarketItem[]> {
  const data = await apiFetch<{ items: MarketItem[] }>("/api/market/items/import-from-menu", {
    method: "POST",
    body: JSON.stringify({ items }),
  });
  return data.items;
}

export async function fetchMarketSettings(): Promise<{
  settings: MarketSettings;
  terminalKeys: MarketTerminalKeys;
}> {
  return apiFetch("/api/market/settings");
}

export async function updateMarketSettingsApi(
  patch: Partial<MarketSettings>
): Promise<{ settings: MarketSettings; terminalKeys: MarketTerminalKeys }> {
  return apiFetch("/api/market/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
}

export async function fetchTerminalReaders(mode: MarketTerminalMode): Promise<{
  mode: MarketTerminalMode;
  readers: TerminalReader[];
  locations: Array<{ id: string; display_name: string }>;
}> {
  return apiFetch(`/api/market/terminal/readers?mode=${encodeURIComponent(mode)}`);
}

export async function registerTerminalReaderApi(input: {
  mode: "test" | "live";
  registration_code: string;
  label?: string;
  location_id?: string;
  set_as_default?: boolean;
}): Promise<{ reader: TerminalReader; location_id: string }> {
  return apiFetch("/api/market/terminal/readers", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function createMarketSaleApi(input: {
  items: Array<{
    itemId?: string | null;
    name: string;
    emoji?: string;
    imageUrl?: string | null;
    department: MarketDepartment;
    qty: number;
    unitPriceCents: number;
    taxable?: boolean;
    isCustom?: boolean;
  }>;
  sale_date: string;
  payment_method: MarketPaymentMethod;
  tip_cents?: number;
  cash_tendered_cents?: number | null;
  customer_email?: string | null;
  reader_id?: string | null;
  terminal_provider?: "wisepos" | "pocketvendor";
  notes?: string | null;
}): Promise<{ sale: MarketSale; status?: string }> {
  return apiFetch("/api/market/sales", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function fetchMarketTerminalStatus(
  saleId: number,
  opts?: { payment_intent_id?: string | null; charge_id?: string | null }
): Promise<{
  status: string;
  reader_failure_message?: string;
  sale: MarketSale;
}> {
  const qs = new URLSearchParams();
  if (opts?.payment_intent_id) qs.set("payment_intent_id", opts.payment_intent_id);
  if (opts?.charge_id) qs.set("charge_id", opts.charge_id);
  const query = qs.toString();
  return apiFetch(`/api/market/sales/${saleId}/terminal-status${query ? `?${query}` : ""}`);
}

export async function simulateMarketTapApi(
  saleId: number,
  opts: { tip_cents?: number; decline?: boolean }
): Promise<{ status: string; reader_failure_message?: string; sale: MarketSale }> {
  return apiFetch(`/api/market/sales/${saleId}/simulate-tap`, {
    method: "POST",
    body: JSON.stringify(opts),
  });
}

export async function cancelMarketTerminalSaleApi(saleId: number): Promise<{ ok: boolean; sale: MarketSale }> {
  return apiFetch(`/api/market/sales/${saleId}/cancel-terminal`, {
    method: "POST",
  });
}

export async function sendMarketReceiptApi(
  saleId: number,
  email: string
): Promise<{ ok: boolean; simulated?: boolean; sale: MarketSale }> {
  return apiFetch(`/api/market/sales/${saleId}/send-receipt`, {
    method: "POST",
    body: JSON.stringify({ email }),
  });
}

export async function fetchMarketSales(params: {
  date?: string;
  include_test?: boolean;
  all?: boolean;
}): Promise<{ sales: MarketSale[]; summary: MarketDaySummary }> {
  const qs = new URLSearchParams();
  if (params.date) qs.set("date", params.date);
  if (params.include_test) qs.set("include_test", "1");
  if (params.all) qs.set("all", "1");
  return apiFetch(`/api/market/sales?${qs.toString()}`);
}

export async function clearMarketTestSalesApi(): Promise<{ ok: boolean; deleted: number }> {
  return apiFetch("/api/market/sales/test-data", { method: "DELETE" });
}

export async function voidMarketSaleApi(
  saleId: number,
  reason?: string
): Promise<{ ok: boolean; stock_restored: boolean; sale: MarketSale }> {
  return apiFetch(`/api/market/sales/${saleId}/void`, {
    method: "POST",
    body: JSON.stringify(reason ? { reason } : {}),
  });
}

export async function fetchMarketStockLogsApi(params: {
  item_id?: string;
  source?: string;
  limit?: number;
} = {}): Promise<MarketStockLog[]> {
  const qs = new URLSearchParams();
  if (params.item_id) qs.set("item_id", params.item_id);
  if (params.source) qs.set("source", params.source);
  if (params.limit) qs.set("limit", String(params.limit));
  const query = qs.toString();
  const data = await apiFetch<{ logs: MarketStockLog[] }>(
    `/api/market/stock-logs${query ? `?${query}` : ""}`
  );
  return data.logs || [];
}

export async function fetchMarketTerminalTippingStatusApi(
  mode?: MarketTerminalMode
): Promise<TerminalTippingStatus> {
  const qs = mode ? `?mode=${encodeURIComponent(mode)}` : "";
  return apiFetch(`/api/market/terminal/tipping-status${qs}`);
}

export async function syncMarketTerminalTippingApi(payload: {
  mode?: MarketTerminalMode;
  tipping_enabled?: boolean;
  tip_percentages?: number[];
  tip_fixed_amounts?: number[];
  smart_tip_threshold_cents?: number;
  location_id?: string;
} = {}): Promise<TerminalTippingStatus> {
  return apiFetch("/api/market/terminal/sync-tipping", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─── Costing Settings & Market Day Expenses ──────────────────────────────────

export async function fetchCostingSettings(): Promise<CostingSettings> {
  const data = await apiFetch<{ settings: CostingSettings }>("/api/costing/settings");
  return data.settings;
}

export async function updateCostingSettingsApi(
  patch: Partial<CostingSettings>
): Promise<CostingSettings> {
  const data = await apiFetch<{ settings: CostingSettings }>("/api/costing/settings", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.settings;
}

export async function fetchMarketExpenseForDate(date: string): Promise<MarketDayExpense | null> {
  const data = await apiFetch<{ expense: MarketDayExpense | null }>(
    `/api/market/expenses?date=${encodeURIComponent(date)}`
  );
  return data.expense;
}

export async function fetchAllMarketExpenses(): Promise<MarketDayExpense[]> {
  const data = await apiFetch<{ expenses: MarketDayExpense[] }>("/api/market/expenses");
  return data.expenses || [];
}

export async function upsertMarketExpenseApi(
  saleDate: string,
  payload: Omit<MarketDayExpense, "sale_date" | "updated_at">
): Promise<MarketDayExpense> {
  const data = await apiFetch<{ expense: MarketDayExpense }>(
    `/api/market/expenses/${encodeURIComponent(saleDate)}`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    }
  );
  return data.expense;
}

// ─── Coqui Prints Storefront Requests ────────────────────────────────────────

export async function fetchPrintRequestsApi(status?: PrintRequestStatus | "all"): Promise<{
  requests: PrintRequest[];
  new_count: number;
}> {
  const qs = status && status !== "all" ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch(`/api/prints/requests${qs}`);
}

export async function updatePrintRequestApi(
  id: number,
  patch: Partial<{
    status: PrintRequestStatus;
    quoted_price_cents: number | null;
    admin_notes: string | null;
  }>
): Promise<PrintRequest> {
  const data = await apiFetch<{ request: PrintRequest }>(`/api/prints/requests/${id}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });
  return data.request;
}

export async function deletePrintRequestApi(id: number): Promise<void> {
  await apiFetch(`/api/prints/requests/${id}`, { method: "DELETE" });
}

// ─── Weekly Sale & Rotating Drop ─────────────────────────────────────────────

export async function fetchWeeklyDropsApi(): Promise<{
  storefront_mode: StorefrontMode;
  subscriber_count: number;
  drops: WeeklyDrop[];
}> {
  return apiFetch("/api/weekly-drops");
}

export async function createWeeklyDropApi(payload: Partial<WeeklyDrop>): Promise<WeeklyDrop> {
  const data = await apiFetch<{ drop: WeeklyDrop }>("/api/weekly-drops", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return data.drop;
}

export async function updateWeeklyDropApi(
  id: string,
  payload: Partial<WeeklyDrop> & { expected_updated_at?: string }
): Promise<WeeklyDrop> {
  const data = await apiFetch<{ drop: WeeklyDrop }>(`/api/weekly-drops/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
  return data.drop;
}

export async function fetchWeeklyDropPreviewTokenApi(id: string): Promise<{
  drop_id: string;
  status: string;
  token: string;
  expires_at: string;
  preview_path: string;
}> {
  return apiFetch(`/api/weekly-drops/${encodeURIComponent(id)}/preview-token`);
}

export async function deleteWeeklyDropApi(id: string): Promise<{ ok: boolean; archived?: boolean }> {
  return apiFetch(`/api/weekly-drops/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function fetchWeeklyDropOrdersApi(id: string): Promise<WeeklyDropOrder[]> {
  const data = await apiFetch<{ orders: WeeklyDropOrder[] }>(`/api/weekly-drops/${encodeURIComponent(id)}/orders`);
  return data.orders || [];
}

export async function fetchWeeklyDropSubscribersApi(): Promise<WeeklyDropSubscriber[]> {
  const data = await apiFetch<{ subscribers: WeeklyDropSubscriber[] }>("/api/weekly-drops/subscribers");
  return data.subscribers || [];
}

export async function fetchWeeklyDropAnalyticsApi(id: string): Promise<WeeklyDropAnalytics> {
  const data = await apiFetch<{ analytics: WeeklyDropAnalytics }>(
    `/api/weekly-drops/${encodeURIComponent(id)}/analytics`
  );
  return data.analytics;
}

export async function updateStorefrontModeApi(mode: StorefrontMode): Promise<StorefrontMode> {
  const data = await apiFetch<{ ok: boolean; mode: StorefrontMode }>("/api/storefront-mode", {
    method: "PUT",
    body: JSON.stringify({ mode }),
  });
  return data.mode;
}

// ─── AI Chat Handoffs & @muy-rico.com Support Messages ───────────────────────

export async function fetchSupportMessagesApi(status?: SupportMessageStatus | "all"): Promise<{
  messages: SupportMessage[];
  new_count: number;
}> {
  const qs = status && status !== "all" ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch(`/api/support-messages${qs}`);
}

export async function replySupportMessageApi(
  id: number,
  payload: { reply_text: string; sender_id: SupportSenderId }
): Promise<{ ok: boolean; message: SupportMessage; sent_from: string }> {
  return apiFetch(`/api/support-messages/${id}/reply`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function updateSupportMessageStatusApi(
  id: number,
  status: SupportMessageStatus
): Promise<SupportMessage> {
  const data = await apiFetch<{ ok: boolean; message: SupportMessage }>(`/api/support-messages/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
  return data.message;
}

export async function deleteSupportMessageApi(id: number): Promise<void> {
  await apiFetch(`/api/support-messages/${id}`, { method: "DELETE" });
}

export async function fetchQuoteMessagesApi(quoteId: number): Promise<{
  quote_id: number;
  thread: SupportMessage | null;
  reply_url: string | null;
}> {
  return apiFetch(`/api/quotes/${quoteId}/messages`);
}

export async function sendQuoteMessageApi(
  quoteId: number,
  payload: { message_text: string; sender_id: SupportSenderId }
): Promise<{
  ok: boolean;
  thread: SupportMessage;
  reply_url: string;
  sent_from: string;
}> {
  return apiFetch(`/api/quotes/${quoteId}/messages`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─── Payment Health & Direct Pay Links ───────────────────────────────────────

export interface PaymentHealthDomain {
  domain_name: string;
  enabled: boolean;
  apple_pay: string;
  google_pay: string;
  link: string;
}

export interface PaymentAlertLogRow {
  id: number;
  kind: string;
  entity_type: string;
  entity_id: number | null;
  provider: string | null;
  stage: string | null;
  error_code: string | null;
  error_message: string | null;
  customer_name: string | null;
  amount_cents: number | null;
  page: string | null;
  alerted: number;
  created_at: string;
}

export interface PaymentHealthResponse {
  ok: boolean;
  checked_at: string;
  stuck_orders_count: number;
  recent_alerts: PaymentAlertLogRow[];
  checkout: {
    ok: boolean;
    checked_at?: string;
    issues?: string[];
    stripe?: {
      configured: boolean;
      api_ok: boolean;
      domains: PaymentHealthDomain[];
    };
    paypal?: {
      enabled: boolean;
      status: string;
      auth_ok: boolean | null;
    };
  };
}

export async function fetchPaymentHealthApi(): Promise<PaymentHealthResponse> {
  return apiFetch<PaymentHealthResponse>("/api/payments/health");
}

export async function createOrderPayLinkApi(
  orderId: number
): Promise<{ ok: boolean; url: string }> {
  return apiFetch<{ ok: boolean; url: string }>(`/api/orders/${orderId}/pay-link`, {
    method: "POST",
  });
}
