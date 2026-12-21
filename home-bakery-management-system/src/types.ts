export type PaymentMethod = "stripe" | "paypal" | "cashapp" | "venmo" | "applepay" | "cash";

export type OrderSource = "website" | "in-person";

export type OrderStatus = "pending" | "in-progress" | "ready" | "completed" | "cancelled" | "awaiting_payment";

export type PaymentStatus = "paid" | "unpaid" | "partial";

export interface RecipeLine {
  inventoryItemId: string;
  qtyPerUnit: number;
}

export interface FlavorGroup {
  name: string;
  name_es?: string;
  options: string[];
}

export interface PackSize {
  id: string;
  label: string;
  label_es?: string;
  qty: number;
  price: number;
  badge?: string;
  badge_es?: string;
  unit_label?: string;
  unit_label_es?: string;
}

export interface Product {
  id: string;
  name: string;
  category: string;
  price: number;
  cost: number;
  sku: string;
  emoji: string;
  active: boolean;
  description: string;
  ingredients: string;
  allergens: string;
  recipe: RecipeLine[];
  name_es?: string;
  description_es?: string;
  image_url?: string;
  flavor_groups?: FlavorGroup[];
  pack_sizes?: PackSize[];
  display_order?: number;
  auto_generate_label?: boolean;
  featured?: boolean;
  show_online?: boolean;
  flavor_deduction_map?: Record<string, Record<string, string[]>> | null;
  batch_yield?: number;
  labor_minutes?: number;
  packaging_cost_cents?: number;
  label_cost_cents?: number;
  overhead_cost_cents?: number;
}

export interface GalleryPhoto {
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

export type InventoryScope = "website" | "market_day";

export interface InventoryItem {
  id: string;
  name: string;
  category: string;
  quantity: number;
  unit: string;
  reorderLevel: number;
  costPerUnit: number;
  supplier: string;
  ingredients_label?: string;
  allergens?: string[];
  unit_weight?: number;
  active?: boolean;
  barcode?: string | null;
  groupId?: string | null;
  nutritionSource?: string;
  nutritionFetchedAt?: string;
  scope?: InventoryScope;
}

export interface IngredientGroup {
  id: string;
  name: string;
  category: string | null;
  activeItemId: string | null;
  active: boolean;
  members: InventoryItem[];
  usedBy: string[];
}

export interface Customer {
  id: string;
  name: string;
  phone: string;
  email: string;
  notes: string;
  createdAt: string;
  active?: boolean;
}

export interface OrderItem {
  productId: string;
  weeklyItemId?: string;
  name: string;
  emoji: string;
  qty: number;
  price: number;
  flavorNote?: string;
  flavors?: { flavor_id: string; name_en?: string; name_es?: string; qty: number }[];
}

export interface Order {
  id: string;
  orderNumber: string;
  customerId: string | null;
  customerName: string;
  phone: string;
  email: string;
  language: "en" | "es";
  items: OrderItem[];
  source: OrderSource;
  status: OrderStatus;
  paymentMethod: PaymentMethod | null;
  paymentSubMethod?: string | null;
  paymentStatus: PaymentStatus;
  subtotal: number;
  discount: number;
  total: number;
  dueDate: string;
  createdAt: string;
  notes: string;
  inventoryDeducted: boolean;
  foodColoring?: string | null;
  weeklyDropId?: string | null;
  fulfillmentType?: "pickup" | "meetup" | "delivery" | null;
  fulfillmentLabel?: string | null;
  deliveryAddress?: string | null;
  deliveryZip?: string | null;
  deliveryZoneName?: string | null;
  deliveryFeeCents?: number;
}

export interface Payment {
  id: string;
  orderId: string;
  orderNumber: string;
  customerName: string;
  amount: number;
  method: PaymentMethod;
  methodDetails?: string | null;
  date: string;
  active?: boolean;
}

export type LabelShape = "rounded" | "circle" | "square" | "oval";

export type BusinessIdMode = "address" | "registration";

export type LabelOrientation = "portrait" | "landscape";

export type LabelElementType = "text" | "logo" | "qr" | "divider" | "rect" | "circle" | "line" | "nfp";

export type LabelElementField =
  | "logo"
  | "businessName"
  | "businessId"
  | "productName"
  | "details"
  | "ingredients"
  | "allergens"
  | "netWeight"
  | "price"
  | "bestBy"
  | "disclaimer"
  | "qr"
  | "divider"
  | "shape"
  | "nfp";

export type DisclaimerVariant = "standard";
export type ProductType = "standard" | "wedding";
export type BusinessType = "cottage" | "licensed";
export type AveryPreset = "single" | "5164" | "5163" | "8163";

export interface NfpData {
  servingSize: string;
  servings: string;
  calories: string;
  totalFat: string;
  satFat: string;
  transFat: string;
  cholesterol: string;
  sodium: string;
  totalCarb: string;
  fiber: string;
  sugars: string;
  addedSugars: string;
  protein: string;
  vitD: string;
  calcium: string;
  iron: string;
  potassium: string;
  vitA: string;
  vitC: string;
}

export interface LabelElement {
  id: string;
  type: LabelElementType;
  field?: LabelElementField;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  hidden?: boolean;
  lock?: boolean;
  fontSize?: number;
  fontWeight?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  opacity?: number;
  align?: "left" | "center" | "right";
  text?: string;
  rotation?: number;
  qrValue?: string;
  qrErrorLevel?: "L" | "M" | "Q" | "H";
  radius?: number;
  nfpData?: NfpData;
  nfp_title?: string;
  nfp_show_title?: boolean;
  nfp_subtitle?: string;
  nfp_show_subtitle?: boolean;
  nfp_show_footer?: boolean;
  nfp_layout?: "standard" | "vertical";
  fontSizeOverride?: number;
  colorOverride?: string;
  fontFamilyOverride?: string;
  alignOverride?: "left" | "center" | "right";
  strokeColor?: string;
  strokeWidth?: number;
  fillColor?: string;
}

export interface LabelTemplate {
  id: string;
  name: string;
  shape: LabelShape;
  bgColor: string;
  accentColor: string;
  textColor: string;
  businessName: string;
  productName: string;
  details: string;
  ingredients: string;
  allergens: string;
  netWeight: string;
  netWeightUS: string;
  netWeightMetric: string;
  price: string;
  showPrice: boolean;
  showBestBy: boolean;
  bestByDays: number;
  bestByDate?: string | null;
  logoEmoji: string;
  logoImage?: string;
  logoSize?: number;
  font: string;
  businessIdMode: BusinessIdMode;
  address: string;
  phoneNumber: string;
  registrationNumber: string;
  showDisclaimer: boolean;
  labelWidth: number;
  labelHeight: number;
  displayOrder?: number;
  elements: LabelElement[];
  websiteUrl: string;
  orientation: LabelOrientation;
  disclaimerVariant: DisclaimerVariant;
  productType: ProductType;
  allergenTags: string[];
  noAllergensConfirmed: boolean;
  nutrientClaim: boolean;
  bgImage?: string;
  averyPreset: AveryPreset;
  active?: boolean;
  templateKind?: "product" | "order" | "custom";
  productId?: string | null;
  linkedMarketItemId?: string | null;
}

export interface QuoteItem {
  id: number;
  product_type: 'cake' | 'cakepops' | 'cupcakes' | 'product' | 'custom';
  details: Record<string, any>;
  reference_image_url?: string | null;
  product_id?: string | null;
  price_cents?: number | null;
}

export interface QuoteAccessoryCatalogItem {
  id: string;
  name: string;
  nameEs: string | null;
  priceCents: number;
  reason: string | null;
  reasonEs: string | null;
  category: string;
  active: boolean;
  displayOrder: number;
}

export interface QuoteAccessory {
  id: number;
  accessoryId: string | null;
  name: string;
  nameEs: string | null;
  qty: number;
  unitPriceCents: number;
  reason: string | null;
  reasonEs: string | null;
  sortOrder: number;
}

export interface Quote {
  id: number;
  status: "new" | "replied" | "converted" | "archived";
  customerName: string;
  email: string;
  phone: string | null;
  language: "es" | "en";
  occasion: string | null;
  servingSize: string | null;
  cakeFlavor: string;
  filling: string | null;
  frosting: string | null;
  toppings: string[];
  dietary: string[];
  referenceImageUrl: string | null;
  comments: string | null;
  desiredDate: string | null;
  budget: string | null;
  quotedPrice: number | null;
  /** Down payment required to confirm the quote, 1–100. 100 = payment in full. */
  depositPercent: number;
  /** Set once the customer has paid online (terms are frozen after that). */
  depositPaidAt?: string | null;
  adminNotes: string | null;
  convertedOrderId: number | null;
  items: QuoteItem[];
  accessories: QuoteAccessory[];
  inspiration?: { product_id?: string; title?: string; image_url?: string }[];
  createdAt: string;
  updatedAt: string;
}

// ─── Invoices ────────────────────────────────────────────────────────────────

export type InvoiceStatus = "draft" | "sent" | "converted" | "void";
export type PaymentOptions = "full" | "deposit" | "both";

export interface InvoiceItem {
  id: number;
  description: string;
  qty: number;
  unit_price_cents: number;
  sort_order: number;
}

export interface Invoice {
  id: number;
  number: string;
  status: InvoiceStatus;
  customerName: string;
  email: string;
  phone: string | null;
  language: "es" | "en";
  customerId: string | null;
  issueDate: string;
  dueDate: string | null;
  paymentOptions: PaymentOptions;
  totalCents: number;
  notes: string | null;
  adminNotes: string | null;
  publicToken: string;
  paidCents: number;
  paidAt: string | null;
  paymentMethod: string | null;
  convertedOrderId: number | null;
  items: InvoiceItem[];
  createdAt: string;
  updatedAt: string;
}

// ─── Reminders / calendar config ─────────────────────────────────────────────

export interface ReminderConfig {
  leadDays: number;
  dayOf: boolean;
  defaultSnoozeHours: number;
  dayStartTime: number;
  dayEndTime: number;
}

export const DEFAULT_REMINDER_CONFIG: ReminderConfig = {
  leadDays: 2,
  dayOf: true,
  defaultSnoozeHours: 24,
  dayStartTime: 9,
  dayEndTime: 19,
};

export interface BusinessProfile {
  name: string;
  tagline: string;
  address: string;
  phone: string;
  email: string;
  website: string;
  registrationNumber: string;
  businessType: "cottage" | "licensed";
  acceptedMethods: Record<PaymentMethod, boolean>;
  cashtag: string;
  venmoHandle: string;
  applePayEnabled: boolean;
  stripeConnected: boolean;
  reminders: ReminderConfig;
}

export interface Receipt {
  id: string;
  orderId: string;
  orderNumber: string;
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

export interface MissingReceiptOrder {
  id: number;
  customerName: string;
  email: string | null;
  phone: string | null;
  createdAt: string;
  pickupDate: string;
  paymentStatus: "paid" | "partial" | "unpaid";
  status: string;
  totalCents: number;
  language: string;
  receiptAttempts: number;
  lastReceiptStatus: string | null;
  lastReceiptAt: string | null;
}

export type ComplianceSeverity = "error" | "warning";

export interface ComplianceIssue {
  id: string;
  requirement: string;
  severity: ComplianceSeverity;
  fieldName: string;
  current?: string;
  fix?: string;
  elementId?: string;
}

export interface ComplianceResult {
  score: number;
  issues: ComplianceIssue[];
  isCompliant: boolean;
}

export type MarketDepartment = "bakery" | "3d_prints";

export interface MarketBundleComponent {
  item_id: string;
  qty: number;
}

export type MarketPaymentMethod =
  | "stripe_terminal"
  | "cash"
  | "venmo"
  | "cashapp"
  | "applepay";

export type MarketTerminalMode = "demo" | "test" | "live";

export interface MarketItem {
  id: string;
  name: string;
  department: MarketDepartment;
  price_cents: number;
  taxable: boolean;
  emoji: string;
  image_url?: string | null;
  stock_qty: number | null;
  source_product_id: string | null;
  display_order: number;
  active: boolean;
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
  created_at?: string;
  updated_at?: string | null;
}

export type PrintRequestType = "catalog" | "custom" | "cake_topper";
export type PrintRequestStatus = "new" | "quoted" | "printing" | "ready" | "completed" | "declined";
export type PrintRequestFulfillment = "pickup" | "market" | "shipping";

export interface PrintRequestSelectedItem {
  id: string | null;
  name: string;
  qty: number;
  price_cents: number;
}

export interface PrintRequest {
  id: number;
  request_type: PrintRequestType;
  customer_name: string;
  email: string;
  phone: string | null;
  language: "en" | "es";
  selected_items: PrintRequestSelectedItem[];
  custom_description: string | null;
  color_preferences: string | null;
  quantity: number;
  fulfillment: PrintRequestFulfillment;
  desired_date: string | null;
  budget: string | null;
  reference_image_url: string | null;
  status: PrintRequestStatus;
  quoted_price_cents: number | null;
  admin_notes: string | null;
  created_at: string;
  updated_at: string | null;
}

export interface CostingSettings {
  bakery_labor_rate_cents: number;
  print_labor_rate_cents: number;
  printer_hourly_rate_cents: number;
  filament_cost_per_kg_cents: number;
  card_fee_bps: number;
  card_fee_fixed_cents: number;
  target_margin_keep_pct: number;
  target_margin_review_pct: number;
  updated_at?: string | null;
}

export interface MarketDayExpense {
  sale_date: string;
  booth_fee_cents: number;
  travel_cost_cents: number;
  bakery_waste_cents: number;
  other_expense_cents: number;
  notes?: string | null;
  updated_at?: string | null;
}

export interface MarketSaleItem {
  itemId: string | null;
  name: string;
  emoji: string;
  imageUrl?: string | null;
  department: MarketDepartment;
  qty: number;
  unitPriceCents: number;
  taxable: boolean;
  lineTotalCents: number;
  isCustom?: boolean;
}

export interface MarketSale {
  id: number;
  sale_number: string;
  sale_date: string;
  created_at: string;
  items: MarketSaleItem[];
  bakery_subtotal_cents: number;
  prints_subtotal_cents: number;
  subtotal_cents: number;
  tax_rate_bps: number;
  tax_cents: number;
  tip_cents: number;
  total_cents: number;
  payment_method: MarketPaymentMethod;
  payment_sub_method: string | null;
  cash_tendered_cents: number | null;
  cash_change_cents: number | null;
  payment_status: "pending" | "paid" | "cancelled" | "failed" | "refunded" | "voided";
  stripe_payment_intent_id: string | null;
  stripe_reader_id: string | null;
  terminal_mode: MarketTerminalMode;
  customer_email: string | null;
  receipt_sent_at: string | null;
  notes: string | null;
  actor: string | null;
}

export interface MarketSettings {
  tax_rate_bps: number;
  tax_enabled: boolean;
  tipping_enabled: boolean;
  tip_percentages: number[];
  tip_fixed_amounts?: number[];
  smart_tip_threshold_cents?: number;
  terminal_mode: MarketTerminalMode;
  default_reader_id: string | null;
  stripe_location_id: string | null;
  stripe_terminal_config_id?: string | null;
  updated_at?: string | null;
}

export interface LabelPrintLog {
  id: number;
  label_id: string;
  label_name: string;
  linked_market_item_id: string | null;
  linked_item_name?: string | null;
  copies: number;
  method: "bluetooth" | "browser" | "pdf";
  is_reprint: boolean;
  stock_delta: number;
  actor: string | null;
  note: string | null;
  created_at: string;
}

export interface MarketStockLog {
  id: number;
  market_item_id: string;
  item_name: string;
  previous_qty: number | null;
  new_qty: number | null;
  delta: number;
  source: "label_print" | "manual_adjust" | "sale" | "void_restore";
  ref_id: string | null;
  note: string | null;
  actor: string | null;
  created_at: string;
}

export interface TerminalTippingStatus {
  ok: boolean;
  mode: MarketTerminalMode;
  demo?: boolean;
  configured: boolean;
  configuration_id: string | null;
  location_id: string | null;
  is_location_override?: boolean;
  updated_in_place?: boolean;
  has_splashscreen?: boolean;
  tipping_usd: {
    percentages: number[];
    fixed_amounts: number[];
    smart_tip_threshold: number | null;
  } | null;
  note?: string;
}

export interface MarketTerminalKeys {
  hasLiveKey: boolean;
  hasTestKey: boolean;
  checkoutReachable: boolean;
}

export interface TerminalReader {
  id: string;
  label: string;
  device_type: string;
  status: string;
  ip_address?: string;
  location?: string;
  serial_number?: string;
}

export interface MarketDaySummary {
  saleCount: number;
  grossTotalCents: number;
  subtotalCents: number;
  bakerySubtotalCents: number;
  printsSubtotalCents: number;
  taxCents: number;
  tipCents: number;
  byMethod: Record<MarketPaymentMethod, { count: number; totalCents: number }>;
  topItems: Array<{
    name: string;
    emoji: string;
    imageUrl?: string | null;
    department: MarketDepartment;
    qty: number;
    revenueCents: number;
  }>;
}

export type StorefrontMode = "weekly_only" | "both" | "full_menu";

export type WeeklyDropStatus = "draft" | "active" | "closed" | "archived";

export type WeeklyDropState = "coming_soon" | "live" | "sold_out" | "closed";

export type WeeklyDropTheme = "auto" | "default" | "christmas" | "new_year";

export interface WeeklyDropPickupSlot {
  id: string;
  label: string;
  max_orders: number;
  reserved_orders?: number;
  remaining_slots?: number;
}

export interface WeeklyDropDeliveryZone {
  id: string;
  name: string;
  zips: string[];
  fee_cents: number;
  min_order_cents: number;
}

export interface WeeklyDropFlavor {
  id: string;
  name_en: string;
  name_es?: string;
  color?: string;
  monogram?: string;
  image_url?: string | null;
  description_en?: string;
  description_es?: string;
  cost_cents?: number;
}

export interface WeeklyDropPack {
  id: string;
  label_en: string;
  label_es?: string;
  qty: number;
  price_cents: number;
}

export interface WeeklyDropLineItem {
  productId?: string;
  weeklyItemId?: string;
  name: string;
  name_en?: string;
  name_es?: string;
  emoji?: string;
  qty: number;
  price: number;
  flavorNote?: string;
  flavors?: { flavor_id: string; name_en?: string; name_es?: string; qty: number }[];
}

export interface WeeklyDropItem {
  id: string;
  drop_id?: string;
  product_id?: string | null;
  name_en: string;
  name_es?: string;
  description_en?: string;
  description_es?: string;
  price_cents: number;
  unit_label_en?: string;
  unit_label_es?: string;
  image_url?: string | null;
  max_qty: number;
  max_per_order: number;
  sort_order?: number;
  sold_qty?: number;
  held_qty?: number;
  remaining_qty?: number;
  material_cost_cents?: number;
  packaging_cost_cents?: number;
  label_cost_cents?: number;
  overhead_cost_cents?: number;
  labor_minutes?: number;
  batch_yield?: number;
  item_type?: "standard" | "cookie_box";
  box_size?: number | null;
  flavors_json?: string | null;
  packs_json?: string | null;
}

export interface WeeklyDrop {
  id: string;
  title_en: string;
  title_es: string;
  subtitle_en: string;
  subtitle_es: string;
  status: WeeklyDropStatus;
  theme?: WeeklyDropTheme;
  resolved_theme?: "default" | "christmas" | "new_year";
  state?: WeeklyDropState;
  opens_at: string;
  closes_at: string;
  pickup_date: string;
  pickup_address_hint: string;
  pickup_address_full: string;
  hero_image_url?: string | null;
  pickup_slots: WeeklyDropPickupSlot[];
  delivery_enabled: boolean;
  delivery_window: string;
  delivery_max_orders: number;
  delivery_remaining?: number;
  delivery_zones: WeeklyDropDeliveryZone[];
  meetup_enabled: boolean;
  meetup_label: string;
  meetup_location: string;
  meetup_window: string;
  meetup_fee_cents: number;
  meetup_min_order_cents: number;
  meetup_max_orders: number;
  meetup_remaining?: number;
  paid_order_count?: number;
  items: WeeklyDropItem[];
  created_at?: string;
  updated_at?: string;
}

export interface WeeklyDropOrder {
  id: number;
  customer_name: string;
  phone: string | null;
  email: string | null;
  pickup_date: string;
  pickup_time: string | null;
  items_json: string;
  subtotal_cents: number;
  delivery_fee_cents: number;
  total_cents: number;
  payment_method: string;
  payment_status: string;
  status: string;
  notes: string | null;
  fulfillment_type: "pickup" | "meetup" | "delivery" | null;
  fulfillment_slot_id: string | null;
  fulfillment_label: string | null;
  delivery_address: string | null;
  delivery_zip: string | null;
  delivery_zone_name: string | null;
  created_at: string;
}

export interface WeeklyDropSubscriber {
  id: number;
  email: string;
  name: string | null;
  phone: string | null;
  vote_item: string | null;
  drop_id: string | null;
  language: "en" | "es";
  created_at: string;
}

export interface WeeklyDropAnalytics {
  total_views: number;
  unique_visitors: number;
  views_24h: number;
  visitors_24h: number;
  added_to_cart: number;
  started_checkout: number;
  paid_orders: number;
  conversion_pct: number;
  by_source: Array<{
    source: string;
    views: number;
    visitors: number;
    added_to_cart: number;
    paid_orders: number;
  }>;
  by_device: {
    mobile: number;
    desktop: number;
  };
  top_cart_items: Array<{
    item_id: string;
    adds: number;
  }>;
}

export type SupportMessageStatus = "new" | "replied" | "resolved" | "archived";
export type SupportSenderId = "jeff" | "bex" | "orders";

export interface SupportMessageEntry {
  role: "customer" | "assistant" | "staff";
  text: string;
  sender_label?: string;
  sender_email?: string;
  channel?: "web" | "email" | "chat";
  images?: string[];
  at?: string;
}

export interface SupportMessage {
  id: number;
  quote_id?: number | null;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  topic: string;
  page_path: string;
  language: "en" | "es";
  status: SupportMessageStatus;
  messages: SupportMessageEntry[];
  last_reply_from: string | null;
  last_replied_at: string | null;
  created_at: string;
  updated_at: string;
}
