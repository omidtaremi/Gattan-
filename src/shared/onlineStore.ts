/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Shared types, state machines, validation helpers, and defaults for:
 *  - Gatan Online Storefront (/shop & /shop/track)
 *  - Online Order Management, Inventory Caps, Delivery & Iranian Gateways
 *  - Unified CRM Extensions & Follow-ups
 *  - Transactional & Consent-Gated Promotional SMS
 */

import type { CurrencyDisplayMode } from './currency.ts';

export type OnlineOrderType = 'retail' | 'custom_cake';
export type FulfillmentType = 'delivery' | 'pickup';

export type OnlineOrderStatus =
  | 'pending_payment'
  | 'new'
  | 'confirmed'
  | 'preparing'
  | 'ready'
  | 'out_for_delivery'
  | 'delivered'
  | 'completed'
  | 'cancelled';

export type OnlinePaymentMethod =
  | 'zarinpal'
  | 'idpay'
  | 'pos_on_delivery'
  | 'cash_pickup';

export type OnlinePaymentStatus =
  | 'unpaid'
  | 'pending_gateway'
  | 'pending_pos_on_delivery'
  | 'paid'
  | 'failed'
  | 'refunded';

export type OnlineDeliveryStatus =
  | 'not_applicable'
  | 'pending_assign'
  | 'assigned'
  | 'picked_up'
  | 'delivered'
  | 'failed';

export type PaymentGatewayProvider = 'zarinpal' | 'idpay';
export type SmsProviderType = 'none' | 'kavenegar' | 'melipayamak';
export type SmsCategory = 'transactional' | 'promotional' | 'test';

export interface DeliveryZoneConfig {
  id: string;
  name: string;
  feeRial: number;
  freeAboveRial: number;
  estimatedMinutes: number;
  isActive: boolean;
}

export interface ProductOptionChoice {
  id: string;
  label: string;
  priceDeltaRial: number;
}

export interface ProductOptionGroup {
  id: string;
  title: string;
  required: boolean;
  choices: ProductOptionChoice[];
}

export interface OnlineBranchSettings {
  branchId: string;
  enabled: boolean;
  acceptingOrders: boolean;
  allowDelivery: boolean;
  allowPickup: boolean;
  allowPosOnDelivery: boolean;
  allowCashPickup: boolean;
  allowOnlineGateway: boolean;
  currencyMode: CurrencyDisplayMode;
  minOrderRial: number;
  packagingFeeRial: number;
  defaultPrepMinutes: number;
  reservationTimeoutMinutes: number;
  openHour: string; // e.g. "08:00"
  closeHour: string; // e.g. "22:30"
  closedMessageFa: string;
  storeNoticeFa: string;
  supportPhone: string;
  pickupAddressFa: string;
  deliveryZones: DeliveryZoneConfig[];
  timeSlots: string[];
  updatedAt?: string;
}

export interface OnlineProductInventoryRecord {
  branchId: string;
  productId: string;
  onlineEnabled: boolean;
  trackInventory: boolean;
  dailyCap: number;
  availableQty: number;
  reservedQty: number;
  prepMinutes: number;
  maxPerOrder: number;
  isCustomOrder: boolean;
  options: ProductOptionGroup[];
  lastResetDate?: string;
  updatedAt?: string;
}

export interface PublicShopProduct {
  id: string;
  categoryId: string;
  code: string;
  nameFa: string;
  nameEn: string;
  descriptionFa: string;
  descriptionEn: string;
  imageUrl: string;
  priceRial: number;
  unit: string;
  weightGrams: number | null;
  featured: boolean;
  isAvailable: boolean;
  trackInventory: boolean;
  remainingQty: number | null;
  prepMinutes: number;
  maxPerOrder: number;
  isCustomOrder: boolean;
  allergens: string[];
  dietaryLabels: string[];
  options: ProductOptionGroup[];
  displayOrder: number;
}

export interface PublicShopCatalogPayload {
  branchId: string;
  branchName: string;
  branchSlug: string;
  storeEnabled: boolean;
  acceptingOrders: boolean;
  isWithinHours: boolean;
  settings: OnlineBranchSettings;
  appearance: {
    cafeNameFa: string;
    cafeNameEn: string;
    taglineFa: string;
    logoUrl: string;
    coverImageUrl: string;
    backgroundColor: string;
    primaryColor: string;
    secondaryColor: string;
    addressFa: string;
    hoursFa: string;
    phoneDisplay: string;
    instagramHandle: string;
  };
  availablePaymentMethods: Array<{
    method: OnlinePaymentMethod;
    label: string;
    description: string;
    enabled: boolean;
    provider?: PaymentGatewayProvider;
  }>;
  categories: Array<{
    id: string;
    nameFa: string;
    nameEn: string;
    descriptionFa: string;
    productCount: number;
  }>;
  products: PublicShopProduct[];
  generatedAt: string;
}

export interface OnlineOrderItemRecord {
  id: string;
  orderId: string;
  productId: string;
  productCode: string;
  productName: string;
  unit: string;
  quantity: number;
  unitPriceRial: number;
  optionsDeltaRial: number;
  lineTotalRial: number;
  selectedOptions: Array<{ groupTitle: string; choiceLabel: string; priceDeltaRial: number }>;
  itemNote: string;
}

export interface OnlineOrderEventRecord {
  id: string;
  orderId: string;
  eventType: string;
  fromStatus?: string;
  toStatus?: string;
  actorType: 'customer' | 'staff' | 'system' | 'gateway';
  actorName: string;
  note?: string;
  createdAt: string;
}

export interface OnlineDeliveryRecord {
  orderId: string;
  branchId: string;
  courierName: string;
  courierPhone: string;
  zoneId?: string;
  zoneName: string;
  feeRial: number;
  assignedAt?: string;
  dispatchedAt?: string;
  deliveredAt?: string;
  deliveryNote?: string;
}

export interface OnlinePaymentTxRecord {
  id: string;
  orderId: string;
  branchId: string;
  method: OnlinePaymentMethod;
  gatewayProvider?: PaymentGatewayProvider | null;
  amountRial: number;
  gatewayCurrency: 'IRR' | 'IRT';
  status: 'initiated' | 'pending' | 'verified' | 'failed' | 'cancelled' | 'refunded';
  authority?: string;
  refId?: string;
  cardPanMasked?: string;
  posTerminalId?: string;
  posTerminalName?: string;
  posRrn?: string;
  treasuryReceiptId?: string;
  confirmedBy?: string;
  failureReason?: string;
  createdAt: string;
  updatedAt: string;
}

export interface OnlineOrderRecord {
  id: string;
  branchId: string;
  publicOrderCode: string;
  orderType: OnlineOrderType;
  orderStatus: OnlineOrderStatus;
  paymentMethod: OnlinePaymentMethod;
  paymentStatus: OnlinePaymentStatus;
  fulfillmentType: FulfillmentType;
  deliveryStatus: OnlineDeliveryStatus;
  customerId?: string;
  customerName: string;
  customerMobile: string;
  deliveryZoneId?: string;
  deliveryZoneName?: string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  requestedSlot?: string;
  subtotalRial: number;
  deliveryFeeRial: number;
  packagingFeeRial: number;
  discountRial: number;
  totalRial: number;
  stockReserved: boolean;
  reservationExpiresAt?: string;
  linkedProductionOrderId?: string;
  staffNotes?: string;
  createdAt: string;
  updatedAt: string;
  items: OnlineOrderItemRecord[];
  events?: OnlineOrderEventRecord[];
  delivery?: OnlineDeliveryRecord | null;
  payments?: OnlinePaymentTxRecord[];
}

export interface PaymentGatewayPublicConfig {
  provider: PaymentGatewayProvider;
  labelFa: string;
  enabled: boolean;
  sandbox: boolean;
  configuredViaEnv: boolean;
  hasCredentials: boolean;
  merchantIdMasked: string;
  callbackBaseUrl: string;
  currency: 'IRR' | 'IRT';
  updatedAt?: string;
}

export interface SmsPublicConfig {
  provider: SmsProviderType;
  enabled: boolean;
  transactionalEnabled: boolean;
  promotionalEnabled: boolean;
  configuredViaEnv: boolean;
  hasApiKey: boolean;
  apiKeyMasked: string;
  senderLine: string;
  username?: string;
  maxBatchSize: number;
  updatedAt?: string;
}

export interface SmsTemplateRecord {
  id: string;
  branchId: string;
  eventKey:
    | 'order_created'
    | 'payment_verified'
    | 'order_confirmed'
    | 'order_preparing'
    | 'order_ready_pickup'
    | 'order_out_for_delivery'
    | 'order_delivered'
    | 'order_cancelled';
  titleFa: string;
  bodyTemplate: string;
  providerTemplateName?: string;
  enabled: boolean;
  updatedAt?: string;
}

export interface SmsLogRecord {
  id: string;
  branchId: string;
  category: SmsCategory;
  provider: SmsProviderType;
  recipientMobile: string;
  recipientName?: string;
  orderId?: string;
  campaignId?: string;
  messageBody: string;
  status: 'sent' | 'failed' | 'skipped_unconfigured' | 'skipped_no_consent';
  providerMessageId?: string;
  errorMessage?: string;
  actorName?: string;
  createdAt: string;
}

export interface SmsCampaignRecord {
  id: string;
  branchId: string;
  title: string;
  segment: 'all_opted_in' | 'vip' | 'loyal' | 'at_risk' | 'recent_online';
  messageBody: string;
  targetCount: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  status: 'completed' | 'partial' | 'failed' | 'unconfigured';
  createdBy: string;
  createdAt: string;
}

export interface CrmCustomerExtension {
  branchId: string;
  mobile: string;
  customerId?: string;
  savedAddresses: Array<{ id: string; label: string; address: string; zoneId?: string }>;
  tags: string[];
  marketingSmsOptIn: boolean;
  marketingConsentAt?: string;
  marketingConsentSource?: string;
  acquisitionChannel: 'in_store' | 'online_shop' | 'digital_menu' | 'instagram' | 'referral' | 'other';
  birthdayJalali?: string;
  notes?: string;
  updatedAt?: string;
}

export interface CrmFollowupRecord {
  id: string;
  branchId: string;
  customerMobile: string;
  customerName?: string;
  orderId?: string;
  type: 'complaint' | 'followup' | 'vip_note';
  status: 'open' | 'in_progress' | 'resolved';
  summary: string;
  resolutionNote?: string;
  assignedTo?: string;
  createdBy: string;
  createdAt: string;
  resolvedAt?: string;
}

export type CrmRfmSegment = 'vip' | 'loyal' | 'new' | 'at_risk' | 'inactive';

export interface UnifiedCrmCustomerProfile {
  key: string;
  mobile: string;
  customerId?: string;
  code?: string;
  name: string;
  type?: string;
  address?: string;
  onlineOrdersCount: number;
  onlineSpentRial: number;
  productionOrdersCount: number;
  productionSpentRial: number;
  inStoreSalesCount: number;
  inStoreSpentRial: number;
  totalOrdersCount: number;
  totalSpentRial: number;
  avgOrderValueRial: number;
  lastOrderAt?: string;
  daysSinceLastOrder: number | null;
  rfmSegment: CrmRfmSegment;
  extension: CrmCustomerExtension;
  openFollowupsCount: number;
}

export interface CrmAnalyticsSummary {
  totalCustomers: number;
  onlineBuyersCount: number;
  repeatBuyersCount: number;
  repeatRatePercent: number;
  marketingOptInCount: number;
  totalOnlineRevenueRial: number;
  totalCombinedRevenueRial: number;
  averageOnlineBasketRial: number;
  segmentCounts: Record<CrmRfmSegment, number>;
  channelCounts: Record<string, number>;
  openComplaintsCount: number;
}

export const DEFAULT_DELIVERY_ZONES: DeliveryZoneConfig[] = [
  {
    id: 'zone-near',
    name: 'محدوده نزدیک (تا ۳ کیلومتر)',
    feeRial: 350_000,
    freeAboveRial: 5_000_000,
    estimatedMinutes: 30,
    isActive: true,
  },
  {
    id: 'zone-mid',
    name: 'محدوده میانی (۳ تا ۷ کیلومتر)',
    feeRial: 600_000,
    freeAboveRial: 8_000_000,
    estimatedMinutes: 45,
    isActive: true,
  },
  {
    id: 'zone-far',
    name: 'سایر نقاط شهر',
    feeRial: 900_000,
    freeAboveRial: 0,
    estimatedMinutes: 60,
    isActive: true,
  },
];

export const DEFAULT_ONLINE_BRANCH_SETTINGS: Omit<OnlineBranchSettings, 'branchId'> = {
  enabled: true,
  acceptingOrders: true,
  allowDelivery: true,
  allowPickup: true,
  allowPosOnDelivery: true,
  allowCashPickup: true,
  allowOnlineGateway: true,
  currencyMode: 'toman',
  minOrderRial: 500_000,
  packagingFeeRial: 0,
  defaultPrepMinutes: 30,
  reservationTimeoutMinutes: 20,
  openHour: '08:00',
  closeHour: '22:30',
  closedMessageFa: 'در حال حاضر خارج از ساعات سفارش‌گیری آنلاین هستیم. ساعات کاری همه‌روزه از ۸ تا ۲۲:۳۰ می‌باشد.',
  storeNoticeFa: 'پخت تازه روزانه نان، شیرینی، فینگرفود و کافه گاتان — ارسال فوری با پیک یا تحویل حضوری در شعبه.',
  supportPhone: '',
  pickupAddressFa: '',
  deliveryZones: DEFAULT_DELIVERY_ZONES,
  timeSlots: ['فوری (اولین زمان ممکن)', 'صبح (۹ تا ۱۲)', 'ظهر (۱۲ تا ۱۵)', 'عصر (۱۵ تا ۱۹)', 'شب (۱۹ تا ۲۲)'],
};

export const DEFAULT_SMS_TEMPLATES: Array<Omit<SmsTemplateRecord, 'id' | 'branchId'>> = [
  {
    eventKey: 'order_created',
    titleFa: 'ثبت سفارش جدید',
    bodyTemplate: '{{customerName}} عزیز، سفارش {{orderCode}} در گاتان ثبت شد. مبلغ: {{totalToman}} تومان. پیگیری: {{trackingUrl}}',
    enabled: true,
  },
  {
    eventKey: 'payment_verified',
    titleFa: 'تأیید پرداخت آنلاین / کارت‌خوان',
    bodyTemplate: 'پرداخت سفارش {{orderCode}} به مبلغ {{totalToman}} تومان در گاتان با موفقیت تأیید شد.',
    enabled: true,
  },
  {
    eventKey: 'order_confirmed',
    titleFa: 'تأیید سفارش توسط شعبه',
    bodyTemplate: 'سفارش {{orderCode}} شما در گاتان تأیید شد و در نوبت آماده‌سازی قرار گرفت.',
    enabled: true,
  },
  {
    eventKey: 'order_preparing',
    titleFa: 'شروع آماده‌سازی سفارش',
    bodyTemplate: 'سفارش {{orderCode}} شما در حال آماده‌سازی و بسته‌بندی تازه در گاتان است.',
    enabled: false,
  },
  {
    eventKey: 'order_ready_pickup',
    titleFa: 'آماده تحویل حضوری',
    bodyTemplate: '{{customerName}} عزیز، سفارش {{orderCode}} آماده تحویل حضوری در شعبه گاتان است.',
    enabled: true,
  },
  {
    eventKey: 'order_out_for_delivery',
    titleFa: 'تحویل به پیک و ارسال',
    bodyTemplate: 'سفارش {{orderCode}} گاتان تحویل پیک شد و به‌زودی به دست شما می‌رسد.',
    enabled: true,
  },
  {
    eventKey: 'order_delivered',
    titleFa: 'تحویل نهایی سفارش',
    bodyTemplate: 'سفارش {{orderCode}} تحویل داده شد. نوش جان! از همراهی شما با گاتان سپاسگزاریم.',
    enabled: false,
  },
  {
    eventKey: 'order_cancelled',
    titleFa: 'لغو سفارش',
    bodyTemplate: 'سفارش {{orderCode}} شما در گاتان لغو شد. در صورت نیاز با پشتیبانی شعبه تماس بگیرید.',
    enabled: true,
  },
];

export const ORDER_STATUS_LABELS: Record<OnlineOrderStatus, string> = {
  pending_payment: 'در انتظار پرداخت آنلاین',
  new: 'سفارش جدید',
  confirmed: 'تأیید شده',
  preparing: 'در حال آماده‌سازی',
  ready: 'آماده تحویل',
  out_for_delivery: 'در مسیر ارسال (پیک)',
  delivered: 'تحویل داده شده',
  completed: 'تکمیل شده',
  cancelled: 'لغو شده',
};

export const PAYMENT_STATUS_LABELS: Record<OnlinePaymentStatus, string> = {
  unpaid: 'پرداخت‌نشده',
  pending_gateway: 'در انتظار درگاه',
  pending_pos_on_delivery: 'کارت‌خوان هنگام تحویل',
  paid: 'پرداخت‌شده',
  failed: 'ناموفق',
  refunded: 'مستردشده',
};

export const PAYMENT_METHOD_LABELS: Record<OnlinePaymentMethod, string> = {
  zarinpal: 'درگاه آنلاین زرین‌پال',
  idpay: 'درگاه آنلاین آیدی‌پی',
  pos_on_delivery: 'کارت‌خوان هنگام تحویل',
  cash_pickup: 'پرداخت حضوری در شعبه',
};

export const DELIVERY_STATUS_LABELS: Record<OnlineDeliveryStatus, string> = {
  not_applicable: 'تحویل حضوری',
  pending_assign: 'در انتظار تخصیص پیک',
  assigned: 'پیک تخصیص یافت',
  picked_up: 'تحویل به پیک',
  delivered: 'تحویل به مشتری',
  failed: 'عدم تحویل',
};

export const ALLOWED_ORDER_TRANSITIONS: Record<OnlineOrderStatus, OnlineOrderStatus[]> = {
  pending_payment: ['new', 'confirmed', 'cancelled'],
  new: ['confirmed', 'preparing', 'cancelled'],
  confirmed: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'out_for_delivery', 'cancelled'],
  ready: ['out_for_delivery', 'delivered', 'completed', 'cancelled'],
  out_for_delivery: ['delivered', 'completed', 'cancelled'],
  delivered: ['completed'],
  completed: [],
  cancelled: [],
};

export function canTransitionOrderStatus(
  from: OnlineOrderStatus,
  to: OnlineOrderStatus
): boolean {
  if (from === to) return true;
  return (ALLOWED_ORDER_TRANSITIONS[from] || []).includes(to);
}

/**
 * Normalizes Persian/Arabic digits and Iranian mobile numbers to canonical 11-digit `09XXXXXXXXX`.
 */
export function normalizeIranianMobile(raw: unknown): string {
  const str = String(raw || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[\s\-().+]/g, '');

  if (!str) return '';
  if (str.startsWith('00989') && str.length === 14) return `0${str.slice(4)}`;
  if (str.startsWith('989') && str.length === 12) return `0${str.slice(2)}`;
  if (str.startsWith('9') && str.length === 10) return `0${str}`;
  if (str.startsWith('09') && str.length === 11) return str;
  return str;
}

export function isValidIranianMobile(mobile: string): boolean {
  return /^09\d{9}$/.test(normalizeIranianMobile(mobile));
}

export function maskSecret(value: string): string {
  const clean = String(value || '').trim();
  if (!clean) return '';
  if (clean.length <= 6) return '••••••';
  return `${clean.slice(0, 3)}••••••${clean.slice(-3)}`;
}

export function isWithinStoreHours(openHour: string, closeHour: string, now = new Date()): boolean {
  const parseMinutes = (hhmm: string): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
    if (!m) return null;
    const h = Number(m[1]);
    const min = Number(m[2]);
    if (h < 0 || h > 24 || min < 0 || min > 59) return null;
    return h * 60 + min;
  };

  const start = parseMinutes(openHour);
  const end = parseMinutes(closeHour);
  if (start === null || end === null || start === end) return true;

  // Evaluate in Asia/Tehran time when Intl supports it
  let curMinutes = now.getHours() * 60 + now.getMinutes();
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Tehran',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const hPart = Number(parts.find((p) => p.type === 'hour')?.value);
    const mPart = Number(parts.find((p) => p.type === 'minute')?.value);
    if (Number.isFinite(hPart) && Number.isFinite(mPart)) {
      curMinutes = hPart * 60 + mPart;
    }
  } catch {
    // fallback to local server clock
  }

  if (end > start) {
    return curMinutes >= start && curMinutes <= end;
  }
  // Overnight window (e.g., 18:00 to 02:00)
  return curMinutes >= start || curMinutes <= end;
}
