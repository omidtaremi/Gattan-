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
import type {
  DigitalMenuGalleryItem,
  PackagingCapacityUnit,
  ProductPackagingOption,
  ProductSaleTypeConfig,
  ProductSaleTypeMode,
  ProductSaleUnit,
  PublicCatalogAttribute,
  PublicCatalogCollection,
  PublicMenuSubcategory,
} from './digitalMenu.ts';

export {
  calculateSaleTypeLinePricing,
  computeBaseEquivalentQty,
  formatBaseQtyFa,
  formatQuantityFa,
  getActiveSaleTypes,
  getProductStartingPriceRial,
  resolveDefaultSaleSelection,
  roundBaseQty,
  sanitizeProductPackagingOptions,
  sanitizeProductSaleTypes,
  type DigitalMenuGalleryItem,
  type PackagingCapacityUnit,
  type ProductPackagingOption,
  type ProductSaleTypeConfig,
  type ProductSaleTypeMode,
  type ProductSaleUnit,
  type PublicCatalogAttribute,
  type PublicCatalogCollection,
  type PublicMenuSubcategory,
  type SaleTypeLinePricingResult,
} from './digitalMenu.ts';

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

export type DeliveryPricingMode = 'distance' | 'tiered';

export interface DeliveryZoneConfig {
  id: string;
  name: string;
  feeRial: number;
  freeAboveRial: number;
  estimatedMinutes: number;
  isActive: boolean;
}

export interface DeliveryDistanceTier {
  id: string;
  label: string;
  maxKm: number;
  feeRial: number;
  freeAboveRial: number;
  estimatedMinutes: number;
}

export interface AutoDeliveryQuote {
  deliverable: boolean;
  reason?: string;
  pricingMode: DeliveryPricingMode;
  straightDistanceKm: number;
  roadDistanceKm: number;
  maxRadiusKm: number;
  baseFeeRial: number;
  rawFeeRial: number;
  feeRial: number;
  isFreeDelivery: boolean;
  freeAboveRial: number;
  remainingForFreeRial: number;
  estimatedMinutes: number;
  tierLabel: string;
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
  // Geo & Automatic Distance Delivery Pricing
  branchLat: number | null;
  branchLng: number | null;
  deliveryPricingMode: DeliveryPricingMode;
  deliveryBaseFeeRial: number;
  deliveryIncludedKm: number;
  deliveryPerKmRial: number;
  deliveryRoadFactor: number;
  deliveryMaxRadiusKm: number;
  deliveryFreeAboveRial: number;
  deliveryRoundingStepRial: number;
  deliveryPeakMultiplier: number;
  deliveryAvgSpeedKmh: number;
  deliveryTiers: DeliveryDistanceTier[];
  requireCustomerLogin: boolean;
  allowPromoCodes: boolean;
  updatedAt?: string;
}

export interface ShopBranchGeoInfo {
  id: string;
  slug: string;
  name: string;
  address: string;
  phone: string;
  lat: number | null;
  lng: number | null;
  maxRadiusKm: number;
  acceptingOrders: boolean;
  allowDelivery: boolean;
  allowPickup: boolean;
}

export interface ShopCustomerAddress {
  id: string;
  label: string;
  address: string;
  plaque?: string;
  unit?: string;
  floor?: string;
  lat: number;
  lng: number;
  isDefault?: boolean;
}

export type CustomerGender = 'مرد' | 'زن';

export function normalizeCustomerGender(raw: unknown): CustomerGender | '' {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s === 'مرد' || s === 'آقا' || s === 'آقای' || s === 'male' || s === 'm') return 'مرد';
  if (s === 'زن' || s === 'خانم' || s === 'female' || s === 'f') return 'زن';
  return '';
}

export interface ShopCustomerProfile {
  id: string;
  mobile: string;
  mobileVerified: boolean;
  fullName: string;
  gender?: CustomerGender | '';
  birthdayJalali: string;
  defaultBranchId?: string;
  savedAddresses: ShopCustomerAddress[];
  marketingSmsOptIn: boolean;
  verifiedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CustomerProfileMissingField = 'fullName' | 'gender' | 'birthdayJalali';

function isPlaceholderCustomerNameShared(nameRaw: string, mobileRaw?: string): boolean {
  const clean = String(nameRaw || '').trim();
  if (!clean || clean.length < 2) return true;
  if (mobileRaw) {
    const cleanDigits = clean.replace(/\D/g, '');
    const mobileDigits = String(mobileRaw).replace(/\D/g, '');
    if (cleanDigits && mobileDigits && cleanDigits === mobileDigits) return true;
  }
  if (clean === 'مشتری فروشگاه آنلاین' || clean.startsWith('مشتری آنلاین')) return true;
  return false;
}

/**
 * Returns the exact list of required customer profile fields that are still missing
 * among `fullName`, `gender`, and `birthdayJalali`.
 * Empty array means the customer's profile is complete and can sign straight in without prompts.
 */
export function getMissingCustomerProfileFields(
  profile:
    | {
        fullName?: string | null;
        mobile?: string | null;
        gender?: CustomerGender | '' | string | null;
        birthdayJalali?: string | null;
      }
    | null
    | undefined
): CustomerProfileMissingField[] {
  if (!profile) return ['fullName', 'gender', 'birthdayJalali'];
  const missing: CustomerProfileMissingField[] = [];
  if (isPlaceholderCustomerNameShared(String(profile.fullName || ''), String(profile.mobile || ''))) {
    missing.push('fullName');
  }
  if (!normalizeCustomerGender(profile.gender)) {
    missing.push('gender');
  }
  const bday = String(profile.birthdayJalali || '')
    .trim()
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  if (!/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(bday)) {
    missing.push('birthdayJalali');
  }
  return missing;
}

export type CourierVehicleType = 'motor' | 'car' | 'bike' | 'agency';
export type CourierEmploymentType = 'inhouse_salary' | 'inhouse_commission' | 'freelance' | 'agency';
export type CourierPayModel = 'fixed_per_trip' | 'percent_of_fee' | 'base_plus_trip' | 'per_km';
export type CourierAvailability = 'available' | 'busy' | 'off_duty';
export type CourierSettlementType = 'wage_payout' | 'cod_handover' | 'advance' | 'bonus' | 'deduction';

export interface OnlineCourierRecord {
  id: string;
  branchId: string;
  fullName: string;
  mobile: string;
  nationalId: string;
  vehicleType: CourierVehicleType;
  vehiclePlate: string;
  employmentType: CourierEmploymentType;
  payModel: CourierPayModel;
  fixedTripWageRial: number;
  commissionPercent: number;
  perKmWageRial: number;
  baseMonthlySalaryRial: number;
  bankName: string;
  bankCardNo: string;
  bankIban: string;
  availability: CourierAvailability;
  isActive: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
  // Computed live financial metrics
  metrics?: {
    totalTrips: number;
    deliveredTrips: number;
    activeTrips: number;
    totalDistanceKm: number;
    totalCustomerFeesRial: number;
    totalEarnedWageRial: number;
    totalTipsRial: number;
    unsettledWageRial: number;
    unsettledCodRial: number;
    totalAdjustmentsRial: number;
    totalPaidOutRial: number;
    netPayableRial: number;
  };
}

export interface CourierSettlementRecord {
  id: string;
  branchId: string;
  courierId: string;
  courierName: string;
  type: CourierSettlementType;
  amountRial: number;
  paymentMethod: 'bank_transfer' | 'cash' | 'pos' | 'offset';
  referenceNo: string;
  note: string;
  linkedOrderIds: string[];
  linkedExpenseId?: string;
  linkedTreasuryId?: string;
  createdBy: string;
  createdAt: string;
}

export interface CourierFinanceSummary {
  totalCouriers: number;
  activeCouriers: number;
  availableCouriers: number;
  totalTrips: number;
  deliveredTrips: number;
  totalDistanceKm: number;
  avgDistanceKm: number;
  totalCustomerDeliveryFeesRial: number;
  totalCourierWagesRial: number;
  totalCourierTipsRial: number;
  deliveryProfitLossRial: number;
  totalUnsettledWagesRial: number;
  totalUnsettledCodRial: number;
  totalSettledPayoutsRial: number;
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
  subcategoryId?: string | null;
  code: string;
  nameFa: string;
  nameEn: string;
  descriptionFa: string;
  descriptionEn: string;
  imageUrl: string;
  priceRial: number;
  packagingFeeRial?: number;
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
  collectionIds?: string[];
  options: ProductOptionGroup[];
  saleTypes: ProductSaleTypeConfig[];
  displayOrder: number;
  ratingAvg?: number;
  reviewCount?: number;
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
    taglineEn?: string;
    heroTitleFa?: string;
    heroTitleEn?: string;
    storyTitleFa?: string;
    storyTitleEn?: string;
    storyBodyFa?: string;
    storyBodyEn?: string;
    storyImageUrl?: string;
    galleryImages?: DigitalMenuGalleryItem[];
    logoUrl: string;
    coverImageUrl: string;
    backgroundColor: string;
    primaryColor: string;
    secondaryColor: string;
    addressFa: string;
    addressEn?: string;
    hoursFa: string;
    hoursEn?: string;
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
    imageUrl?: string;
    productCount: number;
    subcategories?: PublicMenuSubcategory[];
  }>;
  attributes?: PublicCatalogAttribute[];
  collections?: PublicCatalogCollection[];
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
  /** ERP base unit price in Rials at purchase time */
  baseUnitPriceRial?: number;
  /** Per-unit sale type base price in Rials (baseUnitPriceRial * baseEquivalentPerUnit) */
  unitPriceRial: number;
  optionsDeltaRial: number;
  /** Product-only line subtotal: (unitPriceRial + optionsDeltaRial) * quantity */
  lineBaseTotalRial?: number;
  /** Per-unit packaging fee in Rials */
  packagingFeeRial?: number;
  /** Total packaging fee for this line: packagingFeeRial * quantity */
  packagingTotalRial?: number;
  /** Final line total including base + options + packaging */
  lineTotalRial: number;
  saleTypeId?: string;
  saleTypeTitle?: string;
  saleTypeMode?: ProductSaleTypeMode;
  saleUnitLabel?: string;
  saleUnitQty?: number;
  /** Base product unit equivalent per 1 purchased unit (e.g. 0.5 kg or 4 pcs) */
  baseEquivalentPerUnit?: number;
  /** Total base product equivalent consumed by this line: quantity * baseEquivalentPerUnit */
  baseEquivalentTotal?: number;
  packagingOptionId?: string;
  packagingTitle?: string;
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
  courierId?: string;
  courierName: string;
  courierPhone: string;
  zoneId?: string;
  zoneName: string;
  feeRial: number;
  distanceKm?: number | null;
  customerLat?: number | null;
  customerLng?: number | null;
  courierWageRial: number;
  courierTipRial: number;
  codExpectedRial: number;
  codCollectedRial: number;
  codMethod?: string;
  codSettled: boolean;
  wageSettled: boolean;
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
  status: 'initiated' | 'pending' | 'verifying' | 'verified' | 'failed' | 'cancelled' | 'refunded';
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
  customerAccountId?: string;
  customerName: string;
  customerMobile: string;
  deliveryZoneId?: string;
  deliveryZoneName?: string;
  deliveryAddress?: string;
  deliveryNotes?: string;
  customerLat?: number | null;
  customerLng?: number | null;
  deliveryDistanceKm?: number | null;
  deliveryEstimatedMinutes?: number | null;
  requestedSlot?: string;
  subtotalRial: number;
  deliveryFeeRial: number;
  packagingFeeRial: number;
  discountRial: number;
  promoCode?: string;
  grossTotalRial?: number;
  walletCreditUsedRial?: number;
  totalRial: number;
  cashbackCampaignId?: string | null;
  cashbackCampaignName?: string | null;
  cashbackRewardRial?: number;
  cashbackExpiresAt?: string | null;
  cashbackAwardedAt?: string | null;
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

export type PromoDiscountType = 'percent' | 'fixed_rial';

export interface OnlinePromoCodeRecord {
  id: string;
  branchId: string;
  code: string;
  titleFa: string;
  discountType: PromoDiscountType;
  discountValue: number; // percent (1-100) or fixed Rials
  maxDiscountRial: number; // 0 = unlimited (used for percent)
  minOrderRial: number;
  maxUsesTotal: number; // 0 = unlimited
  maxUsesPerCustomer: number; // 0 = unlimited
  usedCount: number;
  startsAt?: string | null;
  expiresAt?: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PromoValidationResult {
  valid: boolean;
  code: string;
  titleFa?: string;
  discountType?: PromoDiscountType;
  discountValue?: number;
  discountRial: number;
  messageFa: string;
}

export type ProductReviewStatus = 'pending' | 'approved' | 'rejected';

export interface OnlineProductReviewRecord {
  id: string;
  branchId: string;
  productId: string;
  productName?: string;
  authorName: string;
  rating: number; // 1..5
  comment: string;
  isVerifiedBuyer: boolean;
  status: ProductReviewStatus;
  adminReply?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ProductRatingSummary {
  productId: string;
  avgRating: number;
  reviewCount: number;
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
  kavenegarOtpTemplateFromEnv?: string;
  updatedAt?: string;
}

export interface SmsTemplateRecord {
  id: string;
  branchId: string;
  eventKey:
    | 'otp_login'
    | 'order_created'
    | 'payment_verified'
    | 'order_confirmed'
    | 'order_preparing'
    | 'order_ready_pickup'
    | 'order_out_for_delivery'
    | 'order_delivered'
    | 'order_cancelled'
    | 'cashback_awarded';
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
  segment: 'all_opted_in' | 'vip' | 'loyal' | 'at_risk' | 'recent_online' | 'custom_list';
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
  /** کانال مشتری: حضوری فروشگاه | فروشگاه آنلاین | هر دو */
  customerSource?: 'in_store' | 'online_store' | 'both';
  hasOnlineAccount?: boolean;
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

export const DEFAULT_DELIVERY_TIERS: DeliveryDistanceTier[] = [
  {
    id: 'tier-1',
    label: 'شعاع تا ۳ کیلومتر',
    maxKm: 3,
    feeRial: 350_000,
    freeAboveRial: 5_000_000,
    estimatedMinutes: 30,
  },
  {
    id: 'tier-2',
    label: 'شعاع ۳ تا ۷ کیلومتر',
    maxKm: 7,
    feeRial: 600_000,
    freeAboveRial: 8_000_000,
    estimatedMinutes: 45,
  },
  {
    id: 'tier-3',
    label: 'شعاع ۷ تا ۱۵ کیلومتر',
    maxKm: 15,
    feeRial: 950_000,
    freeAboveRial: 0,
    estimatedMinutes: 60,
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
  minOrderRial: 0,
  packagingFeeRial: 0,
  defaultPrepMinutes: 30,
  reservationTimeoutMinutes: 20,
  openHour: '00:00',
  closeHour: '00:00',
  closedMessageFa: 'در حال حاضر خارج از ساعات سفارش‌گیری آنلاین هستیم. لطفاً در ساعات کاری شعبه مجدداً تلاش کنید.',
  storeNoticeFa: 'پخت تازه روزانه نان، شیرینی، فینگرفود و کافه گاتان — ارسال فوری با پیک یا تحویل حضوری در شعبه.',
  supportPhone: '',
  pickupAddressFa: '',
  deliveryZones: DEFAULT_DELIVERY_ZONES,
  timeSlots: ['فوری (اولین زمان ممکن)', 'صبح (۹ تا ۱۲)', 'ظهر (۱۲ تا ۱۵)', 'عصر (۱۵ تا ۱۹)', 'شب (۱۹ تا ۲۲)'],
  branchLat: 35.7219,
  branchLng: 51.3347,
  deliveryPricingMode: 'distance',
  deliveryBaseFeeRial: 350_000,
  deliveryIncludedKm: 2,
  deliveryPerKmRial: 100_000,
  deliveryRoadFactor: 1.28,
  deliveryMaxRadiusKm: 15,
  deliveryFreeAboveRial: 5_000_000,
  deliveryRoundingStepRial: 50_000,
  deliveryPeakMultiplier: 1.0,
  deliveryAvgSpeedKmh: 24,
  deliveryTiers: DEFAULT_DELIVERY_TIERS,
  requireCustomerLogin: true,
  allowPromoCodes: true,
};

export const DEFAULT_SMS_TEMPLATES: Array<Omit<SmsTemplateRecord, 'id' | 'branchId'>> = [
  {
    eventKey: 'otp_login',
    titleFa: 'کد تأیید ورود / ثبت‌نام مشتری (OTP)',
    bodyTemplate: 'کد تأیید ورود شما به فروشگاه آنلاین گاتان: {{otpCode}} (اعتبار ۵ دقیقه)',
    enabled: true,
  },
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
  {
    eventKey: 'cashback_awarded',
    titleFa: 'تخصیص پاداش کش‌بک به کیف پول',
    bodyTemplate:
      '{{customerName}} عزیز، مبلغ {{cashbackToman}} تومان کش‌بک ({{campaignName}}) به کیف پول شما اضافه شد و تا تاریخ {{expiresAtJalali}} قابل‌استفاده است.',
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

export const COURIER_VEHICLE_LABELS: Record<CourierVehicleType, string> = {
  motor: 'موتورسیکلت',
  car: 'خودرو سواری',
  bike: 'دوچرخه / اسکوتر',
  agency: 'پیک برون‌سپاری / آژانس',
};

export const COURIER_EMPLOYMENT_LABELS: Record<CourierEmploymentType, string> = {
  inhouse_salary: 'پیک ثابت (حقوق پایه)',
  inhouse_commission: 'پیک اختصاصی (پورسانتی / سفری)',
  freelance: 'پیک آزاد',
  agency: 'شرکت پیک / اسنپ‌باکس / آژانس',
};

export const COURIER_PAY_MODEL_LABELS: Record<CourierPayModel, string> = {
  percent_of_fee: 'درصدی از کرایه ارسال',
  fixed_per_trip: 'مبلغ ثابت به ازای هر سفر',
  base_plus_trip: 'حقوق پایه + پورسانت هر سفر',
  per_km: 'نرخ به ازای هر کیلومتر',
};

export const COURIER_AVAILABILITY_LABELS: Record<CourierAvailability, string> = {
  available: 'آماده ارسال',
  busy: 'در حال ارسال',
  off_duty: 'آفلاین / استراحت',
};

export const COURIER_SETTLEMENT_TYPE_LABELS: Record<CourierSettlementType, string> = {
  wage_payout: 'پرداخت دستمزد و کرایه پیک',
  cod_handover: 'تحویل وجه دریافتی از مشتری (COD)',
  advance: 'مساعده به پیک',
  bonus: 'پاداش / انعام',
  deduction: 'کسورات / جریمه',
};

export function isValidGeoCoord(lat: unknown, lng: unknown): boolean {
  const la = Number(lat);
  const ln = Number(lng);
  return (
    Number.isFinite(la) &&
    Number.isFinite(ln) &&
    la >= -90 &&
    la <= 90 &&
    ln >= -180 &&
    ln <= 180 &&
    !(la === 0 && ln === 0)
  );
}

/**
 * Great-circle distance in kilometers between two WGS84 points.
 */
export function calculateHaversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371.0088;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

/**
 * Authoritative automatic delivery fee calculation used identically on client & server.
 * Zero manual zone picking required from the customer.
 */
export function calculateAutoDeliveryQuote(params: {
  settings: Pick<
    OnlineBranchSettings,
    | 'branchLat'
    | 'branchLng'
    | 'deliveryPricingMode'
    | 'deliveryBaseFeeRial'
    | 'deliveryIncludedKm'
    | 'deliveryPerKmRial'
    | 'deliveryRoadFactor'
    | 'deliveryMaxRadiusKm'
    | 'deliveryFreeAboveRial'
    | 'deliveryRoundingStepRial'
    | 'deliveryPeakMultiplier'
    | 'deliveryAvgSpeedKmh'
    | 'deliveryTiers'
    | 'defaultPrepMinutes'
  >;
  customerLat: number;
  customerLng: number;
  subtotalRial: number;
}): AutoDeliveryQuote {
  const { settings, customerLat, customerLng } = params;
  const subtotalRial = Math.max(0, Math.round(Number(params.subtotalRial || 0)));
  const branchLat = isValidGeoCoord(settings.branchLat, settings.branchLng)
    ? Number(settings.branchLat)
    : 35.7219;
  const branchLng = isValidGeoCoord(settings.branchLat, settings.branchLng)
    ? Number(settings.branchLng)
    : 51.3347;

  const roadFactor = Math.max(1, Math.min(2.2, Number(settings.deliveryRoadFactor || 1.28)));
  const maxRadiusKm = Math.max(1, Math.min(100, Number(settings.deliveryMaxRadiusKm || 15)));
  const avgSpeedKmh = Math.max(8, Math.min(60, Number(settings.deliveryAvgSpeedKmh || 24)));
  const prepMinutes = Math.max(5, Number(settings.defaultPrepMinutes || 30));
  const roundingStep = Math.max(10_000, Math.round(Number(settings.deliveryRoundingStepRial || 50_000)));
  const peakMultiplier = Math.max(0.5, Math.min(3, Number(settings.deliveryPeakMultiplier || 1)));

  const straightDistanceKm = calculateHaversineKm(branchLat, branchLng, customerLat, customerLng);
  const roadDistanceKm = Math.round(straightDistanceKm * roadFactor * 10) / 10;

  if (roadDistanceKm > maxRadiusKm) {
    return {
      deliverable: false,
      reason: `فاصله تقریبی شما (${roadDistanceKm.toFixed(1)} کیلومتر) خارج از شعاع پوشش این شعبه (حداکثر ${maxRadiusKm} کیلومتر) است. لطفاً شعبه نزدیک‌تر یا تحویل حضوری را انتخاب کنید.`,
      pricingMode: settings.deliveryPricingMode || 'distance',
      straightDistanceKm,
      roadDistanceKm,
      maxRadiusKm,
      baseFeeRial: Math.round(Number(settings.deliveryBaseFeeRial || 0)),
      rawFeeRial: 0,
      feeRial: 0,
      isFreeDelivery: false,
      freeAboveRial: Math.round(Number(settings.deliveryFreeAboveRial || 0)),
      remainingForFreeRial: 0,
      estimatedMinutes: prepMinutes + Math.ceil((roadDistanceKm / avgSpeedKmh) * 60),
      tierLabel: 'خارج از محدوده ارسال',
    };
  }

  const mode: DeliveryPricingMode = settings.deliveryPricingMode === 'tiered' ? 'tiered' : 'distance';
  const rideMinutes = Math.max(8, Math.ceil((roadDistanceKm / avgSpeedKmh) * 60));

  if (mode === 'tiered') {
    const tiers = (
      Array.isArray(settings.deliveryTiers) && settings.deliveryTiers.length > 0
        ? settings.deliveryTiers
        : DEFAULT_DELIVERY_TIERS
    )
      .slice()
      .sort((a, b) => a.maxKm - b.maxKm);

    const matched = tiers.find((t) => roadDistanceKm <= t.maxKm) || tiers[tiers.length - 1];
    const baseFee = Math.max(0, Math.round(Number(matched.feeRial || 0)));
    const rawFee = Math.round(baseFee * peakMultiplier);
    const roundedFee = Math.round(rawFee / roundingStep) * roundingStep;
    const freeAbove = Math.max(0, Math.round(Number(matched.freeAboveRial || 0)));
    const isFree = freeAbove > 0 && subtotalRial >= freeAbove;

    return {
      deliverable: true,
      pricingMode: 'tiered',
      straightDistanceKm,
      roadDistanceKm,
      maxRadiusKm,
      baseFeeRial: baseFee,
      rawFeeRial: roundedFee,
      feeRial: isFree ? 0 : roundedFee,
      isFreeDelivery: isFree,
      freeAboveRial: freeAbove,
      remainingForFreeRial: freeAbove > 0 ? Math.max(0, freeAbove - subtotalRial) : 0,
      estimatedMinutes: Math.max(prepMinutes + 10, Number(matched.estimatedMinutes || prepMinutes + rideMinutes)),
      tierLabel: `${matched.label} (${roadDistanceKm.toFixed(1)} کیلومتر)`,
    };
  }

  // Distance formula: base fee + extraKm * perKmRial, multiplied by peakMultiplier and rounded cleanly
  const baseFeeRial = Math.max(0, Math.round(Number(settings.deliveryBaseFeeRial || 350_000)));
  const includedKm = Math.max(0, Number(settings.deliveryIncludedKm ?? 2));
  const perKmRial = Math.max(0, Math.round(Number(settings.deliveryPerKmRial || 100_000)));
  const extraKm = Math.max(0, roadDistanceKm - includedKm);
  const rawUnrounded = (baseFeeRial + extraKm * perKmRial) * peakMultiplier;
  const roundedFee = Math.max(0, Math.round(rawUnrounded / roundingStep) * roundingStep);
  const freeAboveRial = Math.max(0, Math.round(Number(settings.deliveryFreeAboveRial || 0)));
  const isFreeDelivery = freeAboveRial > 0 && subtotalRial >= freeAboveRial;

  return {
    deliverable: true,
    pricingMode: 'distance',
    straightDistanceKm,
    roadDistanceKm,
    maxRadiusKm,
    baseFeeRial,
    rawFeeRial: roundedFee,
    feeRial: isFreeDelivery ? 0 : roundedFee,
    isFreeDelivery,
    freeAboveRial,
    remainingForFreeRial: freeAboveRial > 0 ? Math.max(0, freeAboveRial - subtotalRial) : 0,
    estimatedMinutes: prepMinutes + rideMinutes,
    tierLabel: `محاسبه هوشمند فاصله (${roadDistanceKm.toFixed(1)} کیلومتر)`,
  };
}

/**
 * Calculates courier wage for a trip based on courier's configured pay model.
 */
export function calculateCourierTripWage(
  courier: Pick<
    OnlineCourierRecord,
    'payModel' | 'fixedTripWageRial' | 'commissionPercent' | 'perKmWageRial'
  >,
  customerDeliveryFeeRial: number,
  distanceKm?: number | null
): number {
  const fee = Math.max(0, Math.round(Number(customerDeliveryFeeRial || 0)));
  const km = Math.max(0, Number(distanceKm || 0));
  switch (courier.payModel) {
    case 'fixed_per_trip':
    case 'base_plus_trip':
      return Math.max(0, Math.round(Number(courier.fixedTripWageRial || 0)));
    case 'per_km': {
      const rate = Math.max(0, Math.round(Number(courier.perKmWageRial || 0)));
      const minBase = Math.max(0, Math.round(Number(courier.fixedTripWageRial || 0)));
      return Math.max(minBase, Math.round(km * rate));
    }
    case 'percent_of_fee':
    default: {
      const pct = Math.max(0, Math.min(100, Number(courier.commissionPercent || 80)));
      // If customer got free delivery (fee === 0), fallback to fixedTripWageRial so courier still gets paid fairly
      if (fee <= 0) {
        return Math.max(0, Math.round(Number(courier.fixedTripWageRial || 300_000)));
      }
      return Math.round((fee * pct) / 100);
    }
  }
}

export function findNearestBranch(
  branches: ShopBranchGeoInfo[],
  lat: number,
  lng: number
): Array<ShopBranchGeoInfo & { distanceKm: number; roadDistanceKm: number; inCoverage: boolean }> {
  return branches
    .map((b) => {
      const hasGeo = isValidGeoCoord(b.lat, b.lng);
      const distanceKm = hasGeo ? calculateHaversineKm(lat, lng, Number(b.lat), Number(b.lng)) : 9999;
      const roadDistanceKm = hasGeo ? Math.round(distanceKm * 1.28 * 10) / 10 : 9999;
      const inCoverage = hasGeo ? roadDistanceKm <= (b.maxRadiusKm || 15) : true;
      return { ...b, distanceKm, roadDistanceKm, inCoverage };
    })
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

