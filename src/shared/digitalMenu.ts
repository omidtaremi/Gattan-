/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type DigitalMenuLanguage = 'fa' | 'en';
export type DigitalMenuCurrencyMode = 'toman' | 'rial';
export type DigitalMenuUnavailableMode = 'badge' | 'hide';
export type CatalogChannel = 'cafe' | 'online';

export interface BilingualOption {
  id: string;
  labelFa: string;
  labelEn: string;
}

export const ALLERGEN_OPTIONS: BilingualOption[] = [
  { id: 'gluten', labelFa: 'گلوتن (گندم)', labelEn: 'Gluten' },
  { id: 'dairy', labelFa: 'لبنیات', labelEn: 'Dairy' },
  { id: 'nuts', labelFa: 'مغزیجات', labelEn: 'Tree Nuts' },
  { id: 'eggs', labelFa: 'تخم‌مرغ', labelEn: 'Eggs' },
  { id: 'sesame', labelFa: 'کنجد', labelEn: 'Sesame' },
  { id: 'soy', labelFa: 'سویا', labelEn: 'Soy' },
  { id: 'peanuts', labelFa: 'بادام‌زمینی', labelEn: 'Peanuts' },
];

export const DIETARY_OPTIONS: BilingualOption[] = [
  { id: 'signature', labelFa: 'ویژه گاتان', labelEn: 'House Signature' },
  { id: 'fresh_daily', labelFa: 'پخت تازه روزانه', labelEn: 'Baked Fresh Daily' },
  { id: 'vegetarian', labelFa: 'گیاهی', labelEn: 'Vegetarian' },
  { id: 'vegan', labelFa: 'وگان', labelEn: 'Vegan' },
  { id: 'sugar_free', labelFa: 'بدون قند افزوده', labelEn: 'No Added Sugar' },
  { id: 'gluten_free', labelFa: 'بدون گلوتن', labelEn: 'Gluten-Free' },
];

export type ProductAttributeKind = 'health' | 'feature';

export interface ProductAttributeDefinition {
  id: string;
  labelFa: string;
  labelEn: string;
  descriptionFa?: string;
  descriptionEn?: string;
  kind: ProductAttributeKind;
  isActive: boolean;
  showInCafeMenu?: boolean;
  showInOnlineStore?: boolean;
  displayOrder: number;
}

export interface CatalogCollection {
  id: string;
  titleFa: string;
  titleEn?: string;
  descriptionFa?: string;
  descriptionEn?: string;
  productIds: string[];
  isActive: boolean;
  showInCafeMenu?: boolean;
  showInOnlineStore?: boolean;
  displayOrder: number;
}

export const DEFAULT_PRODUCT_ATTRIBUTES: ProductAttributeDefinition[] = [
  {
    id: 'signature',
    labelFa: 'ویژه گاتان',
    labelEn: 'House Signature',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'feature',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 10,
  },
  {
    id: 'fresh_daily',
    labelFa: 'پخت تازه روزانه',
    labelEn: 'Baked Fresh Daily',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'feature',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 20,
  },
  {
    id: 'vegetarian',
    labelFa: 'گیاهی',
    labelEn: 'Vegetarian',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'health',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 30,
  },
  {
    id: 'vegan',
    labelFa: 'وگان',
    labelEn: 'Vegan',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'health',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 40,
  },
  {
    id: 'sugar_free',
    labelFa: 'بدون شکر افزوده',
    labelEn: 'No Added Sugar',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'health',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 50,
  },
  {
    id: 'gluten_free',
    labelFa: 'بدون گلوتن',
    labelEn: 'Gluten-Free',
    descriptionFa: '',
    descriptionEn: '',
    kind: 'health',
    isActive: true,
    showInCafeMenu: true,
    showInOnlineStore: true,
    displayOrder: 60,
  },
];

/**
 * Optional quick-add presets for admins (NEVER auto-seeded or auto-assigned to products).
 */
export const SUGGESTED_HEALTH_ATTRIBUTES: Array<
  Pick<ProductAttributeDefinition, 'id' | 'labelFa' | 'labelEn' | 'kind'>
> = [
  { id: 'low_sugar', labelFa: 'کم‌شکر', labelEn: 'Low Sugar', kind: 'health' },
  { id: 'sugar_free', labelFa: 'بدون شکر افزوده', labelEn: 'No Added Sugar', kind: 'health' },
  { id: 'whole_grain', labelFa: 'سبوس‌دار', labelEn: 'Whole Grain', kind: 'health' },
  { id: 'high_fiber', labelFa: 'پرفیبر', labelEn: 'High Fiber', kind: 'health' },
  { id: 'gluten_free', labelFa: 'بدون گلوتن', labelEn: 'Gluten-Free', kind: 'health' },
  { id: 'vegetarian', labelFa: 'گیاهی', labelEn: 'Vegetarian', kind: 'health' },
  { id: 'high_protein', labelFa: 'پروتئین بالا', labelEn: 'High Protein', kind: 'health' },
  { id: 'natural_sourdough', labelFa: 'خمیرترش طبیعی', labelEn: 'Natural Sourdough', kind: 'health' },
];

export interface DigitalMenuGalleryItem {
  id: string;
  imageUrl: string;
  captionFa: string;
  captionEn: string;
}

export interface DigitalMenuAppearance {
  cafeNameFa: string;
  cafeNameEn: string;
  taglineFa: string;
  taglineEn: string;
  /** Optional custom Hero main headline shown on Online Shop (falls back to default Stitch headline) */
  heroTitleFa?: string;
  heroTitleEn?: string;
  /** Optional custom Brand Story section heading, body & editorial photo */
  storyTitleFa?: string;
  storyTitleEn?: string;
  storyBodyFa?: string;
  storyBodyEn?: string;
  storyImageUrl?: string;
  /** Optional up to 4 custom non-product gallery photos with FA/EN captions */
  galleryImages?: DigitalMenuGalleryItem[];
  logoUrl: string;
  coverImageUrl: string;
  backgroundColor: string;
  primaryColor: string;
  secondaryColor: string;
  defaultLanguage: DigitalMenuLanguage;
  currencyMode: DigitalMenuCurrencyMode;
  unavailableBehavior: DigitalMenuUnavailableMode;
  showPrices: boolean;
  showFeaturedSection: boolean;
  publicBaseUrl: string;
  sourcePeriodId: string;
  addressFa: string;
  addressEn: string;
  hoursFa: string;
  hoursEn: string;
  instagramHandle: string;
  phoneDisplay: string;
  waiterNoticeFa: string;
  waiterNoticeEn: string;
}

/**
 * Dedicated customer-facing category owned exclusively by the shared Digital Menu / Online Store catalog
 * (independent of internal ERP ProductCategory / production departments).
 * Supports strictly 2 levels: Main Category (`parentId: null | undefined`) and Subcategory (`parentId: string`).
 */
export interface DigitalMenuCategory {
  id: string;
  /** Parent main category ID when this record is a subcategory; null/undefined for top-level main categories */
  parentId?: string | null;
  nameFa: string;
  nameEn: string;
  descriptionFa?: string;
  descriptionEn?: string;
  /** Optional custom cover image for this category card on the Online Storefront */
  imageUrl?: string;
  visible: boolean;
  /** Independent channel publishing toggles (legacy records without these fields fall back to `visible`) */
  showInCafeMenu?: boolean;
  showInOnlineStore?: boolean;
  displayOrder: number;
}

/**
 * Legacy type retained only for backward-compatibility with older backups.
 */
export interface DigitalMenuCategorySetting {
  categoryId: string;
  visible: boolean;
  displayOrder: number;
  nameFaOverride?: string;
  nameEn?: string;
  descriptionFa?: string;
  descriptionEn?: string;
}

export type ProductSaleTypeMode = 'weight' | 'count' | 'unit';
export type ProductSaleUnit = 'گرم' | 'کیلو' | 'عدد' | 'بسته' | 'پرس' | 'سایر';
export type PackagingCapacityUnit = 'گرم' | 'کیلو' | 'عدد' | 'پرس';

export interface ProductPackagingOption {
  id: string;
  title: string;
  feeRial: number;
  isActive: boolean;
  isDefault: boolean;
  capacityValue?: number;
  capacityUnit?: PackagingCapacityUnit;
  capacityLabel?: string;
  displayOrder: number;
}

export interface ProductSaleTypeConfig {
  id: string;
  title: string;
  mode: ProductSaleTypeMode;
  saleUnit: ProductSaleUnit;
  saleQuantity: number;
  /** Equivalent quantity in the ERP base product's unit (e.g. 500g of 'کیلو' => 0.5; 4-pack of 'عدد' => 4) */
  baseEquivalentQty: number;
  isActive: boolean;
  isDefault: boolean;
  displayOrder: number;
  packagingOptions: ProductPackagingOption[];
}

/**
 * Opt-in reference to an existing ERP Product (single source of truth for pricing).
 * Only products explicitly added to `config.products` are included in the Digital Menu.
 */
export interface DigitalMenuProductSetting {
  productId: string;
  /** Single primary/main category ID */
  menuCategoryId: string;
  /** Optional subcategory ID belonging to `menuCategoryId` */
  menuSubcategoryId?: string;
  visible: boolean;
  /** Independent channel publishing toggles (legacy records without these fields fall back to `visible`) */
  showInCafeMenu?: boolean;
  showInOnlineStore?: boolean;
  /** Optional legacy takeaway/delivery packaging surcharge in Rials applied when product has no sale types */
  onlinePackagingFeeRial?: number;
  /** Configured online store sale types & per-sale-type allowed packaging options */
  onlineSaleTypes?: ProductSaleTypeConfig[];
  /** Marks product as having custom per-product sale/packaging config protected during bulk apply */
  hasCustomOnlineSaleTypes?: boolean;
  featured: boolean;
  isAvailable: boolean;
  displayOrder: number;
  imageUrl?: string;
  nameFaOverride?: string;
  nameEn?: string;
  descriptionFa?: string;
  descriptionEn?: string;
  allergens?: string[];
  /** Multi-select product attribute & health filter IDs referencing `config.attributes` */
  dietaryLabels?: string[];
}

export function isMainCategory(cat: Pick<DigitalMenuCategory, 'parentId'>): boolean {
  return !cat.parentId || !String(cat.parentId).trim();
}

export function isSubcategory(cat: Pick<DigitalMenuCategory, 'parentId'>): boolean {
  return Boolean(cat.parentId && String(cat.parentId).trim());
}

export function getMainCategories(categories: DigitalMenuCategory[]): DigitalMenuCategory[] {
  return (Array.isArray(categories) ? categories : [])
    .filter((c) => isMainCategory(c))
    .sort((a, b) => a.displayOrder - b.displayOrder);
}

export function getSubcategoriesForParent(
  categories: DigitalMenuCategory[],
  parentId: string
): DigitalMenuCategory[] {
  if (!parentId) return [];
  return (Array.isArray(categories) ? categories : [])
    .filter((c) => c.parentId === parentId)
    .sort((a, b) => a.displayOrder - b.displayOrder);
}

export function getCategoryFullLabelFa(
  categories: DigitalMenuCategory[],
  mainId?: string | null,
  subId?: string | null
): string {
  const safe = Array.isArray(categories) ? categories : [];
  const main = mainId ? safe.find((c) => c.id === mainId) : undefined;
  const sub = subId ? safe.find((c) => c.id === subId) : undefined;
  if (main && sub) return `${main.nameFa} › ${sub.nameFa}`;
  if (main) return main.nameFa;
  if (sub) return sub.nameFa;
  return 'بدون دسته‌بندی';
}

export function isCategoryEnabledForChannel(
  cat: Pick<DigitalMenuCategory, 'visible' | 'showInCafeMenu' | 'showInOnlineStore'>,
  channel: CatalogChannel
): boolean {
  if (channel === 'cafe') {
    return cat.showInCafeMenu !== undefined ? Boolean(cat.showInCafeMenu) : cat.visible !== false;
  }
  return cat.showInOnlineStore !== undefined ? Boolean(cat.showInOnlineStore) : cat.visible !== false;
}

export function isProductEnabledForChannel(
  setting: Pick<DigitalMenuProductSetting, 'visible' | 'showInCafeMenu' | 'showInOnlineStore'>,
  channel: CatalogChannel
): boolean {
  if (channel === 'cafe') {
    return setting.showInCafeMenu !== undefined ? Boolean(setting.showInCafeMenu) : setting.visible !== false;
  }
  return setting.showInOnlineStore !== undefined ? Boolean(setting.showInOnlineStore) : setting.visible !== false;
}

export function isAttributeEnabledForChannel(
  attr: Pick<ProductAttributeDefinition, 'isActive' | 'showInCafeMenu' | 'showInOnlineStore'>,
  channel: CatalogChannel
): boolean {
  if (!attr.isActive) return false;
  if (channel === 'cafe') {
    return attr.showInCafeMenu !== undefined ? Boolean(attr.showInCafeMenu) : true;
  }
  return attr.showInOnlineStore !== undefined ? Boolean(attr.showInOnlineStore) : true;
}

export function isCollectionEnabledForChannel(
  col: Pick<CatalogCollection, 'isActive' | 'showInCafeMenu' | 'showInOnlineStore'>,
  channel: CatalogChannel
): boolean {
  if (!col.isActive) return false;
  if (channel === 'cafe') {
    return col.showInCafeMenu !== undefined ? Boolean(col.showInCafeMenu) : true;
  }
  return col.showInOnlineStore !== undefined ? Boolean(col.showInOnlineStore) : true;
}

export const DIGITAL_MENU_SCHEMA_VERSION = 2;

export interface DigitalMenuConfig {
  schemaVersion?: number;
  enabled: boolean;
  updatedAt?: string;
  appearance: DigitalMenuAppearance;
  menuCategories: DigitalMenuCategory[];
  /** Admin-managed product attributes & health filters (independent from categories) */
  attributes?: ProductAttributeDefinition[];
  /** Admin-managed curated collections & consumption occasions (independent from categories) */
  collections?: CatalogCollection[];
  /** @deprecated Legacy ERP category overrides (unused in standalone menu-category mode) */
  categories?: Record<string, DigitalMenuCategorySetting>;
  /** Opt-in map of ERP productId -> Digital Menu display settings & assigned menuCategoryId */
  products: Record<string, DigitalMenuProductSetting>;
}

export interface PublicMenuSubcategory {
  id: string;
  parentId: string;
  nameFa: string;
  nameEn: string;
  descriptionFa: string;
  descriptionEn: string;
  displayOrder: number;
  productCount: number;
}

export interface PublicMenuCategory {
  id: string;
  parentId: null;
  nameFa: string;
  nameEn: string;
  descriptionFa: string;
  descriptionEn: string;
  imageUrl?: string;
  displayOrder: number;
  productCount: number;
  subcategories: PublicMenuSubcategory[];
}

export interface PublicCatalogAttribute {
  id: string;
  labelFa: string;
  labelEn: string;
  descriptionFa: string;
  descriptionEn: string;
  kind: ProductAttributeKind;
  displayOrder: number;
  productCount: number;
}

export interface PublicCatalogCollection {
  id: string;
  titleFa: string;
  titleEn: string;
  descriptionFa: string;
  descriptionEn: string;
  displayOrder: number;
  productIds: string[];
  productCount: number;
}

export interface PublicMenuProduct {
  id: string;
  /** Primary (main) category ID */
  categoryId: string;
  /** Optional subcategory ID belonging to `categoryId` */
  subcategoryId: string | null;
  code: string;
  nameFa: string;
  nameEn: string;
  descriptionFa: string;
  descriptionEn: string;
  imageUrl: string;
  priceRials: number;
  displayPrice: number;
  unit: string;
  weightGrams: number | null;
  featured: boolean;
  isAvailable: boolean;
  displayOrder: number;
  allergens: string[];
  /** Assigned attribute/health IDs matching `payload.attributes` */
  dietaryLabels: string[];
  /** IDs of active public collections containing this product */
  collectionIds: string[];
  onlinePackagingFeeRial?: number;
  saleTypes?: ProductSaleTypeConfig[];
}

export interface PublicDigitalMenuPayload {
  enabled: boolean;
  generatedAt: string;
  updatedAt: string;
  sourcePeriodId: string;
  sourcePeriodName: string;
  appearance: {
    cafeNameFa: string;
    cafeNameEn: string;
    taglineFa: string;
    taglineEn: string;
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
    defaultLanguage: DigitalMenuLanguage;
    currencyMode: DigitalMenuCurrencyMode;
    unavailableBehavior: DigitalMenuUnavailableMode;
    showPrices: boolean;
    showFeaturedSection: boolean;
    addressFa: string;
    addressEn: string;
    hoursFa: string;
    hoursEn: string;
    instagramHandle: string;
    phoneDisplay: string;
    waiterNoticeFa: string;
    waiterNoticeEn: string;
  };
  categories: PublicMenuCategory[];
  attributes: PublicCatalogAttribute[];
  collections: PublicCatalogCollection[];
  products: PublicMenuProduct[];
}

export const DEFAULT_DIGITAL_MENU_CATEGORIES: DigitalMenuCategory[] = [
  {
    id: 'dmcat-hot-coffee',
    nameFa: 'قهوه گرم',
    nameEn: 'Hot Coffee',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 10,
  },
  {
    id: 'dmcat-iced-coffee',
    nameFa: 'قهوه سرد',
    nameEn: 'Iced Coffee',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 20,
  },
  {
    id: 'dmcat-tea-infusions',
    nameFa: 'چای و دمنوش',
    nameEn: 'Tea & Infusions',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 30,
  },
  {
    id: 'dmcat-cold-drinks',
    nameFa: 'نوشیدنی‌های سرد',
    nameEn: 'Cold Drinks',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 40,
  },
  {
    id: 'dmcat-pastries',
    nameFa: 'کروسان و شیرینی',
    nameEn: 'Pastries',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 50,
  },
  {
    id: 'dmcat-cakes-desserts',
    nameFa: 'کیک و دسر',
    nameEn: 'Cakes & Desserts',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 60,
  },
  {
    id: 'dmcat-breakfast',
    nameFa: 'صبحانه',
    nameEn: 'Breakfast',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 70,
  },
  {
    id: 'dmcat-sandwiches',
    nameFa: 'ساندویچ و غذاهای سبک',
    nameEn: 'Sandwiches & Light Meals',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 80,
  },
  {
    id: 'dmcat-finger-food',
    nameFa: 'فینگر فود و اسنک',
    nameEn: 'Finger Food & Snacks',
    descriptionFa: '',
    descriptionEn: '',
    visible: true,
    displayOrder: 90,
  },
];

export const DEFAULT_DIGITAL_MENU_APPEARANCE: DigitalMenuAppearance = {
  cafeNameFa: 'نان، شیرینی و کافه گاتان',
  cafeNameEn: 'Gatan Bakery & Café',
  taglineFa: 'پخت تازه روزانه نان‌های آرتیزان، شیرینی‌های فرانسوی، فینگرفود و قهوه تخصصی',
  taglineEn: 'Daily artisan breads, French patisserie, handcrafted finger food & specialty coffee',
  heroTitleFa: '',
  heroTitleEn: '',
  storyTitleFa: '',
  storyTitleEn: '',
  storyBodyFa: '',
  storyBodyEn: '',
  storyImageUrl: '',
  galleryImages: [],
  logoUrl: '',
  coverImageUrl: '',
  backgroundColor: '#F8F3EB',
  primaryColor: '#362419',
  secondaryColor: '#B8814D',
  defaultLanguage: 'fa',
  currencyMode: 'toman',
  unavailableBehavior: 'badge',
  showPrices: true,
  showFeaturedSection: true,
  publicBaseUrl: '',
  sourcePeriodId: '',
  addressFa: '',
  addressEn: '',
  hoursFa: 'همه‌روزه از ۸:۰۰ تا ۲۲:۳۰',
  hoursEn: 'Daily, 08:00 – 22:30',
  instagramHandle: '',
  phoneDisplay: '',
  waiterNoticeFa: 'برای ثبت سفارش، لطفاً با همکاران سالن کافه هماهنگ بفرمایید.',
  waiterNoticeEn: 'To place your order, please speak with a member of our café team.',
};

export const DEFAULT_DIGITAL_MENU_CONFIG: DigitalMenuConfig = {
  schemaVersion: DIGITAL_MENU_SCHEMA_VERSION,
  enabled: true,
  appearance: { ...DEFAULT_DIGITAL_MENU_APPEARANCE },
  menuCategories: DEFAULT_DIGITAL_MENU_CATEGORIES.map((c) => ({ ...c, parentId: null })),
  attributes: DEFAULT_PRODUCT_ATTRIBUTES.map((a) => ({ ...a })),
  collections: [],
  products: {},
};

const VALID_ALLERGEN_IDS = new Set(ALLERGEN_OPTIONS.map((a) => a.id));

const SAFE_DATA_IMAGE_REGEX = /^data:image\/(jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;
const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export function isValidHexColor(value: unknown): boolean {
  return typeof value === 'string' && HEX_COLOR_REGEX.test(value.trim());
}

/**
 * Validates image URLs strictly to prevent XSS (blocks javascript:, data:text/html, data:image/svg+xml, etc.).
 */
export function isSafeMenuImageUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > 3_500_000) return false;
  if (SAFE_DATA_IMAGE_REGEX.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith('/') && !trimmed.startsWith('//') && !trimmed.includes('..')) {
    return /^\/[A-Za-z0-9/_\-.%]+$/.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isSafePublicBaseUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (trimmed.length > 300) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function clampString(value: unknown, maxLen: number, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, maxLen);
}

function clampOrder(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(-9999, Math.min(99999, Math.round(num)));
}

const VALID_SALE_MODES = new Set<ProductSaleTypeMode>(['weight', 'count', 'unit']);
const VALID_SALE_UNITS = new Set<ProductSaleUnit>(['گرم', 'کیلو', 'عدد', 'بسته', 'پرس', 'سایر']);
const VALID_CAP_UNITS = new Set<PackagingCapacityUnit>(['گرم', 'کیلو', 'عدد', 'پرس']);

export function roundBaseQty(value: number, decimals = 3): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** decimals;
  return Math.round((num + Number.EPSILON) * factor) / factor;
}

export function formatQuantityFa(value: number, maxDecimals = 3): string {
  const rounded = roundBaseQty(value, maxDecimals);
  const str = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(maxDecimals).replace(/\.?0+$/, '');
  return str
    .replace('.', '٫')
    .replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
}

export function formatBaseQtyFa(value: number, baseUnit: string): string {
  const unitLabel = baseUnit === 'کیلو' ? 'کیلوگرم' : baseUnit || 'عدد';
  return `${formatQuantityFa(value, 3)} ${unitLabel}`;
}

export function computeBaseEquivalentQty(
  baseProductUnit: string,
  mode: ProductSaleTypeMode,
  saleUnit: ProductSaleUnit,
  saleQuantity: number,
  manualBaseEquivalent?: number
): number {
  const qty = Number(saleQuantity);
  const safeQty = Number.isFinite(qty) && qty > 0 ? qty : 1;
  const isKiloBase = baseProductUnit === 'کیلو';

  if (isKiloBase) {
    if (saleUnit === 'گرم') {
      return Math.max(0.001, roundBaseQty(safeQty / 1000, 4));
    }
    if (saleUnit === 'کیلو') {
      return Math.max(0.001, roundBaseQty(safeQty, 4));
    }
    if (Number.isFinite(Number(manualBaseEquivalent)) && Number(manualBaseEquivalent) > 0) {
      return Math.max(0.001, roundBaseQty(Number(manualBaseEquivalent), 4));
    }
    return Math.max(0.001, roundBaseQty(safeQty, 4));
  }

  // Base unit is 'عدد'
  if (mode === 'count' && (saleUnit === 'عدد' || saleUnit === 'بسته')) {
    if (saleUnit === 'بسته' && Number.isFinite(Number(manualBaseEquivalent)) && Number(manualBaseEquivalent) > 0) {
      return Math.max(0.001, roundBaseQty(Number(manualBaseEquivalent), 4));
    }
    return Math.max(0.001, roundBaseQty(safeQty, 4));
  }
  if (Number.isFinite(Number(manualBaseEquivalent)) && Number(manualBaseEquivalent) > 0) {
    return Math.max(0.001, roundBaseQty(Number(manualBaseEquivalent), 4));
  }
  return Math.max(0.001, roundBaseQty(safeQty, 4));
}

export function sanitizeProductPackagingOptions(raw: unknown): ProductPackagingOption[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const out: ProductPackagingOption[] = [];

  for (let i = 0; i < raw.length && out.length < 30; i++) {
    const item = raw[i] as Partial<ProductPackagingOption> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const title = clampString(item.title, 100, '');
    if (!title) continue;
    let id = clampString(item.id, 80, '') || `pkg-${i + 1}`;
    if (seenIds.has(id)) id = `${id}-${i + 1}`;
    seenIds.add(id);

    const rawFee = Number(item.feeRial ?? 0);
    const feeRial = Number.isFinite(rawFee) && rawFee > 0 ? Math.min(50_000_000, Math.round(rawFee)) : 0;
    const rawCap = Number(item.capacityValue ?? 0);
    const capacityValue = Number.isFinite(rawCap) && rawCap > 0 ? Math.min(100_000, roundBaseQty(rawCap, 3)) : undefined;
    const capacityUnit =
      typeof item.capacityUnit === 'string' && VALID_CAP_UNITS.has(item.capacityUnit as PackagingCapacityUnit)
        ? (item.capacityUnit as PackagingCapacityUnit)
        : undefined;
    const capacityLabel = clampString(item.capacityLabel, 80, '') || undefined;

    out.push({
      id,
      title,
      feeRial,
      isActive: item.isActive !== false,
      isDefault: Boolean(item.isDefault),
      capacityValue,
      capacityUnit: capacityValue ? capacityUnit : undefined,
      capacityLabel,
      displayOrder: clampOrder(item.displayOrder, (i + 1) * 10),
    });
  }

  out.sort((a, b) => a.displayOrder - b.displayOrder);

  // Ensure at most one active option is default; if none active is default, promote first active
  let defaultAssigned = false;
  for (const opt of out) {
    if (!opt.isActive) {
      opt.isDefault = false;
      continue;
    }
    if (opt.isDefault && !defaultAssigned) {
      defaultAssigned = true;
    } else if (opt.isDefault && defaultAssigned) {
      opt.isDefault = false;
    }
  }
  if (!defaultAssigned) {
    const firstActive = out.find((o) => o.isActive);
    if (firstActive) firstActive.isDefault = true;
  }

  return out;
}

export function sanitizeProductSaleTypes(
  raw: unknown,
  baseProductUnit?: string
): ProductSaleTypeConfig[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const out: ProductSaleTypeConfig[] = [];

  for (let i = 0; i < raw.length && out.length < 30; i++) {
    const item = raw[i] as Partial<ProductSaleTypeConfig> | null | undefined;
    if (!item || typeof item !== 'object') continue;
    const title = clampString(item.title, 100, '');
    if (!title) continue;
    let id = clampString(item.id, 80, '') || `st-${i + 1}`;
    if (seenIds.has(id)) id = `${id}-${i + 1}`;
    seenIds.add(id);

    const mode: ProductSaleTypeMode =
      typeof item.mode === 'string' && VALID_SALE_MODES.has(item.mode as ProductSaleTypeMode)
        ? (item.mode as ProductSaleTypeMode)
        : 'count';
    const saleUnit: ProductSaleUnit =
      typeof item.saleUnit === 'string' && VALID_SALE_UNITS.has(item.saleUnit as ProductSaleUnit)
        ? (item.saleUnit as ProductSaleUnit)
        : mode === 'weight'
        ? 'گرم'
        : mode === 'unit'
        ? 'پرس'
        : 'عدد';
    const rawQty = Number(item.saleQuantity ?? 1);
    const saleQuantity = Number.isFinite(rawQty) && rawQty > 0 ? Math.min(100_000, roundBaseQty(rawQty, 3)) : 1;

    const rawBaseEq = Number(item.baseEquivalentQty ?? 0);
    const baseEquivalentQty =
      Number.isFinite(rawBaseEq) && rawBaseEq > 0
        ? Math.min(10_000, Math.max(0.001, roundBaseQty(rawBaseEq, 4)))
        : computeBaseEquivalentQty(baseProductUnit || 'عدد', mode, saleUnit, saleQuantity);

    out.push({
      id,
      title,
      mode,
      saleUnit,
      saleQuantity,
      baseEquivalentQty,
      isActive: item.isActive !== false,
      isDefault: Boolean(item.isDefault),
      displayOrder: clampOrder(item.displayOrder, (i + 1) * 10),
      packagingOptions: sanitizeProductPackagingOptions(item.packagingOptions),
    });
  }

  out.sort((a, b) => a.displayOrder - b.displayOrder);

  let defaultAssigned = false;
  for (const st of out) {
    if (!st.isActive) {
      st.isDefault = false;
      continue;
    }
    if (st.isDefault && !defaultAssigned) {
      defaultAssigned = true;
    } else if (st.isDefault && defaultAssigned) {
      st.isDefault = false;
    }
  }
  if (!defaultAssigned) {
    const firstActive = out.find((s) => s.isActive);
    if (firstActive) firstActive.isDefault = true;
  }

  return out;
}

export function getActiveSaleTypes(
  saleTypes?: ProductSaleTypeConfig[] | null
): ProductSaleTypeConfig[] {
  if (!Array.isArray(saleTypes) || saleTypes.length === 0) return [];
  const active = saleTypes
    .filter((st) => st && st.isActive !== false && Number(st.baseEquivalentQty) > 0)
    .map((st) => {
      const activePkgs = (Array.isArray(st.packagingOptions) ? st.packagingOptions : [])
        .filter((p) => p && p.isActive !== false)
        .sort((a, b) => a.displayOrder - b.displayOrder);
      // Normalize default packaging among active options
      const hasDef = activePkgs.some((p) => p.isDefault);
      const normalizedPkgs = activePkgs.map((p, idx) => ({
        ...p,
        isDefault: hasDef ? Boolean(p.isDefault) : idx === 0,
      }));
      return {
        ...st,
        packagingOptions: normalizedPkgs,
      };
    })
    .sort((a, b) => a.displayOrder - b.displayOrder);

  const hasDefSt = active.some((s) => s.isDefault);
  return active.map((s, idx) => ({
    ...s,
    isDefault: hasDefSt ? Boolean(s.isDefault) : idx === 0,
  }));
}

export function resolveDefaultSaleSelection(
  saleTypes?: ProductSaleTypeConfig[] | null
): {
  activeSaleTypes: ProductSaleTypeConfig[];
  saleType: ProductSaleTypeConfig | null;
  packagingOption: ProductPackagingOption | null;
} {
  const activeSaleTypes = getActiveSaleTypes(saleTypes);
  if (activeSaleTypes.length === 0) {
    return { activeSaleTypes: [], saleType: null, packagingOption: null };
  }
  const saleType = activeSaleTypes.find((s) => s.isDefault) || activeSaleTypes[0];
  const packagingOption =
    saleType.packagingOptions.find((p) => p.isDefault) || saleType.packagingOptions[0] || null;
  return { activeSaleTypes, saleType, packagingOption };
}

export interface SaleTypeLinePricingResult {
  baseUnitPriceRial: number;
  baseEquivalentPerUnit: number;
  baseEquivalentTotal: number;
  saleTypeBasePriceRial: number;
  optionsDeltaRial: number;
  packagingFeeRial: number;
  unitFinalPriceRial: number;
  lineBaseTotalRial: number;
  packagingTotalRial: number;
  lineTotalRial: number;
}

/**
 * Authoritative line pricing formula used identically on client and server:
 *   saleTypeBasePrice = round(baseUnitPrice * baseEquivalentPerUnit)
 *   unitFinalPrice    = saleTypeBasePrice + optionsDelta + packagingFee
 *   lineBaseTotal     = (saleTypeBasePrice + optionsDelta) * quantity
 *   packagingTotal    = packagingFee * quantity
 *   lineTotal         = lineBaseTotal + packagingTotal
 */
export function calculateSaleTypeLinePricing(params: {
  baseUnitPriceRial: number;
  saleType?: Pick<ProductSaleTypeConfig, 'baseEquivalentQty'> | null;
  packagingOption?: Pick<ProductPackagingOption, 'feeRial'> | null;
  optionsDeltaRial?: number;
  quantity: number;
  legacyPackagingFeeRial?: number;
}): SaleTypeLinePricingResult {
  const baseUnitPriceRial = Math.max(0, Math.round(Number(params.baseUnitPriceRial || 0)));
  const qty = Math.max(1, Math.round(Number(params.quantity || 1)));
  const optionsDeltaRial = Math.max(0, Math.round(Number(params.optionsDeltaRial || 0)));

  const hasSaleType = Boolean(params.saleType);
  const baseEquivalentPerUnit = hasSaleType
    ? Math.max(0.001, roundBaseQty(Number(params.saleType!.baseEquivalentQty || 1), 4))
    : 1;
  const saleTypeBasePriceRial = Math.max(0, Math.round(baseUnitPriceRial * baseEquivalentPerUnit));
  const packagingFeeRial = hasSaleType
    ? params.packagingOption
      ? Math.max(0, Math.round(Number(params.packagingOption.feeRial || 0)))
      : 0
    : Math.max(0, Math.round(Number(params.legacyPackagingFeeRial || 0)));

  const unitFinalPriceRial = saleTypeBasePriceRial + optionsDeltaRial + packagingFeeRial;
  const lineBaseTotalRial = (saleTypeBasePriceRial + optionsDeltaRial) * qty;
  const packagingTotalRial = packagingFeeRial * qty;
  const lineTotalRial = lineBaseTotalRial + packagingTotalRial;
  const baseEquivalentTotal = roundBaseQty(baseEquivalentPerUnit * qty, 3);

  return {
    baseUnitPriceRial,
    baseEquivalentPerUnit,
    baseEquivalentTotal,
    saleTypeBasePriceRial,
    optionsDeltaRial,
    packagingFeeRial,
    unitFinalPriceRial,
    lineBaseTotalRial,
    packagingTotalRial,
    lineTotalRial,
  };
}

export function getProductStartingPriceRial(
  baseUnitPriceRial: number,
  saleTypes?: ProductSaleTypeConfig[] | null,
  legacyPackagingFeeRial = 0
): { minTotalRial: number; minBaseRial: number; hasMultipleVariants: boolean } {
  const active = getActiveSaleTypes(saleTypes);
  if (active.length === 0) {
    const base = Math.max(0, Math.round(Number(baseUnitPriceRial || 0)));
    const pkg = Math.max(0, Math.round(Number(legacyPackagingFeeRial || 0)));
    return { minTotalRial: base + pkg, minBaseRial: base, hasMultipleVariants: false };
  }

  let minTotalRial = Number.POSITIVE_INFINITY;
  let minBaseRial = Number.POSITIVE_INFINITY;
  let variantCount = 0;

  for (const st of active) {
    const stBase = Math.max(0, Math.round(Number(baseUnitPriceRial || 0) * st.baseEquivalentQty));
    if (stBase < minBaseRial) minBaseRial = stBase;
    if (st.packagingOptions.length === 0) {
      variantCount += 1;
      if (stBase < minTotalRial) minTotalRial = stBase;
    } else {
      for (const pkg of st.packagingOptions) {
        variantCount += 1;
        const tot = stBase + Math.max(0, Math.round(Number(pkg.feeRial || 0)));
        if (tot < minTotalRial) minTotalRial = tot;
      }
    }
  }

  return {
    minTotalRial: Number.isFinite(minTotalRial) ? minTotalRial : Math.max(0, Math.round(baseUnitPriceRial)),
    minBaseRial: Number.isFinite(minBaseRial) ? minBaseRial : Math.max(0, Math.round(baseUnitPriceRial)),
    hasMultipleVariants: variantCount > 1,
  };
}

export function sanitizeDigitalMenuConfig(input: unknown): DigitalMenuConfig {
  const raw = (input && typeof input === 'object' ? input : {}) as Partial<DigitalMenuConfig>;
  const rawApp = (raw.appearance && typeof raw.appearance === 'object'
    ? raw.appearance
    : {}) as Partial<DigitalMenuAppearance>;

  const logoCandidate = typeof rawApp.logoUrl === 'string' ? rawApp.logoUrl.trim() : '';
  const coverCandidate = typeof rawApp.coverImageUrl === 'string' ? rawApp.coverImageUrl.trim() : '';
  const storyImgCandidate = typeof rawApp.storyImageUrl === 'string' ? rawApp.storyImageUrl.trim() : '';
  const baseUrlCandidate = typeof rawApp.publicBaseUrl === 'string' ? rawApp.publicBaseUrl.trim().replace(/\/+$/, '') : '';
  const sanitizedGallery: DigitalMenuGalleryItem[] = Array.isArray(rawApp.galleryImages)
    ? rawApp.galleryImages
        .slice(0, 4)
        .map((item, idx) => {
          const obj = (item && typeof item === 'object' ? item : {}) as Partial<DigitalMenuGalleryItem>;
          const imgCand = typeof obj.imageUrl === 'string' ? obj.imageUrl.trim() : '';
          return {
            id: clampString(obj.id, 64, `gallery-${idx + 1}`) || `gallery-${idx + 1}`,
            imageUrl: isSafeMenuImageUrl(imgCand) ? imgCand : '',
            captionFa: clampString(obj.captionFa, 140, ''),
            captionEn: clampString(obj.captionEn, 140, ''),
          };
        })
    : [];

  const appearance: DigitalMenuAppearance = {
    cafeNameFa: clampString(rawApp.cafeNameFa, 120, DEFAULT_DIGITAL_MENU_APPEARANCE.cafeNameFa) || DEFAULT_DIGITAL_MENU_APPEARANCE.cafeNameFa,
    cafeNameEn: clampString(rawApp.cafeNameEn, 120, DEFAULT_DIGITAL_MENU_APPEARANCE.cafeNameEn) || DEFAULT_DIGITAL_MENU_APPEARANCE.cafeNameEn,
    taglineFa: clampString(rawApp.taglineFa, 240, DEFAULT_DIGITAL_MENU_APPEARANCE.taglineFa),
    taglineEn: clampString(rawApp.taglineEn, 240, DEFAULT_DIGITAL_MENU_APPEARANCE.taglineEn),
    heroTitleFa: clampString(rawApp.heroTitleFa, 160, ''),
    heroTitleEn: clampString(rawApp.heroTitleEn, 160, ''),
    storyTitleFa: clampString(rawApp.storyTitleFa, 160, ''),
    storyTitleEn: clampString(rawApp.storyTitleEn, 160, ''),
    storyBodyFa: clampString(rawApp.storyBodyFa, 600, ''),
    storyBodyEn: clampString(rawApp.storyBodyEn, 600, ''),
    storyImageUrl: isSafeMenuImageUrl(storyImgCandidate) ? storyImgCandidate : '',
    galleryImages: sanitizedGallery,
    logoUrl: isSafeMenuImageUrl(logoCandidate) ? logoCandidate : '',
    coverImageUrl: isSafeMenuImageUrl(coverCandidate) ? coverCandidate : '',
    backgroundColor: isValidHexColor(rawApp.backgroundColor)
      ? rawApp.backgroundColor!.trim()
      : DEFAULT_DIGITAL_MENU_APPEARANCE.backgroundColor,
    primaryColor: isValidHexColor(rawApp.primaryColor)
      ? rawApp.primaryColor!.trim()
      : DEFAULT_DIGITAL_MENU_APPEARANCE.primaryColor,
    secondaryColor: isValidHexColor(rawApp.secondaryColor)
      ? rawApp.secondaryColor!.trim()
      : DEFAULT_DIGITAL_MENU_APPEARANCE.secondaryColor,
    defaultLanguage: rawApp.defaultLanguage === 'en' ? 'en' : 'fa',
    currencyMode: rawApp.currencyMode === 'rial' ? 'rial' : 'toman',
    unavailableBehavior: rawApp.unavailableBehavior === 'hide' ? 'hide' : 'badge',
    showPrices: rawApp.showPrices !== false,
    showFeaturedSection: rawApp.showFeaturedSection !== false,
    publicBaseUrl: isSafePublicBaseUrl(baseUrlCandidate) ? baseUrlCandidate : '',
    sourcePeriodId: clampString(rawApp.sourcePeriodId, 64, ''),
    addressFa: clampString(rawApp.addressFa, 220, ''),
    addressEn: clampString(rawApp.addressEn, 220, ''),
    hoursFa: clampString(rawApp.hoursFa, 120, DEFAULT_DIGITAL_MENU_APPEARANCE.hoursFa),
    hoursEn: clampString(rawApp.hoursEn, 120, DEFAULT_DIGITAL_MENU_APPEARANCE.hoursEn),
    instagramHandle: clampString(rawApp.instagramHandle, 80, '').replace(/^@+/, ''),
    phoneDisplay: clampString(rawApp.phoneDisplay, 60, ''),
    waiterNoticeFa:
      clampString(rawApp.waiterNoticeFa, 200, DEFAULT_DIGITAL_MENU_APPEARANCE.waiterNoticeFa) ||
      DEFAULT_DIGITAL_MENU_APPEARANCE.waiterNoticeFa,
    waiterNoticeEn:
      clampString(rawApp.waiterNoticeEn, 200, DEFAULT_DIGITAL_MENU_APPEARANCE.waiterNoticeEn) ||
      DEFAULT_DIGITAL_MENU_APPEARANCE.waiterNoticeEn,
  };

  // Standalone Digital Menu Categories (strict 2-level hierarchy: main categories + subcategories)
  // Seed defaults ONLY when undefined (never overwrite an intentional empty list or inject unsolicited categories)
  let menuCategories: DigitalMenuCategory[];
  if (Array.isArray(raw.menuCategories)) {
    const seenCatIds = new Set<string>();
    const rawList: Array<DigitalMenuCategory & { _rawParentId: string | null }> = [];
    raw.menuCategories.forEach((cat, idx) => {
      if (!cat || typeof cat !== 'object') return;
      const id = clampString(cat.id, 120) || `dmcat-${idx + 1}`;
      if (seenCatIds.has(id)) return;
      const nameFa = clampString(cat.nameFa, 120, '');
      const nameEn = clampString(cat.nameEn, 120, '');
      if (!nameFa && !nameEn) return;
      seenCatIds.add(id);
      const showInCafeMenu = cat.showInCafeMenu !== undefined ? Boolean(cat.showInCafeMenu) : cat.visible !== false;
      const showInOnlineStore = cat.showInOnlineStore !== undefined ? Boolean(cat.showInOnlineStore) : cat.visible !== false;
      const rawParent = typeof cat.parentId === 'string' ? clampString(cat.parentId, 120, '') : '';
      const catImgCandidate = typeof cat.imageUrl === 'string' ? cat.imageUrl.trim() : '';
      rawList.push({
        id,
        parentId: null,
        _rawParentId: rawParent && rawParent !== id ? rawParent : null,
        nameFa: nameFa || nameEn,
        nameEn,
        descriptionFa: clampString(cat.descriptionFa, 260, ''),
        descriptionEn: clampString(cat.descriptionEn, 260, ''),
        imageUrl: isSafeMenuImageUrl(catImgCandidate) ? catImgCandidate : '',
        visible: showInCafeMenu || showInOnlineStore,
        showInCafeMenu,
        showInOnlineStore,
        displayOrder: clampOrder(cat.displayOrder, (idx + 1) * 10),
      });
    });

    // Enforce strict max 2 levels:
    // 1) Identify top-level main categories (no valid parentId in seenCatIds, or parent itself has a parent)
    const rawById = new Map(rawList.map((c) => [c.id, c]));
    const mainIds = new Set<string>();
    for (const c of rawList) {
      if (!c._rawParentId || !rawById.has(c._rawParentId)) {
        mainIds.add(c.id);
      }
    }
    // Resolve valid 2nd-level parentId (clamp any accidental 3rd level to its root main category, or promote to main if cyclic)
    menuCategories = rawList.map((c) => {
      let resolvedParentId: string | null = null;
      if (c._rawParentId && rawById.has(c._rawParentId)) {
        if (mainIds.has(c._rawParentId)) {
          resolvedParentId = c._rawParentId;
        } else {
          const grandParent = rawById.get(c._rawParentId)?._rawParentId;
          if (grandParent && mainIds.has(grandParent) && grandParent !== c.id) {
            resolvedParentId = grandParent;
          } else {
            // Cyclic reference fallback: treat as main category
            mainIds.add(c.id);
            resolvedParentId = null;
          }
        }
      }
      const { _rawParentId: _ignored, ...clean } = c;
      return {
        ...clean,
        parentId: resolvedParentId,
      };
    });

    // Keep main categories sorted by displayOrder, and subcategories sorted by displayOrder under their parent
    const mains = menuCategories
      .filter((c) => !c.parentId)
      .sort((a, b) => a.displayOrder - b.displayOrder);
    const subsByParent = new Map<string, DigitalMenuCategory[]>();
    for (const c of menuCategories) {
      if (!c.parentId) continue;
      const list = subsByParent.get(c.parentId) || [];
      list.push(c);
      subsByParent.set(c.parentId, list);
    }
    const ordered: DigitalMenuCategory[] = [];
    for (const main of mains) {
      ordered.push(main);
      const subs = (subsByParent.get(main.id) || []).sort((a, b) => a.displayOrder - b.displayOrder);
      ordered.push(...subs);
    }
    menuCategories = ordered;
  } else {
    menuCategories = DEFAULT_DIGITAL_MENU_CATEGORIES.map((c) => ({
      ...c,
      parentId: null,
      showInCafeMenu: true,
      showInOnlineStore: true,
    }));
  }

  const categoryById = new Map(menuCategories.map((c) => [c.id, c]));

  // Configurable Product Attributes & Health Filters:
  // Idempotent migration: when `raw.attributes === undefined` (v1 legacy data), seed from DEFAULT_PRODUCT_ATTRIBUTES
  // so every existing product's `dietaryLabels` stays 100% intact without auto-tagging any product.
  let attributes: ProductAttributeDefinition[];
  if (Array.isArray(raw.attributes)) {
    const seenAttrIds = new Set<string>();
    attributes = [];
    raw.attributes.forEach((attr, idx) => {
      if (!attr || typeof attr !== 'object') return;
      const id = clampString(attr.id, 80) || `attr-${idx + 1}`;
      if (seenAttrIds.has(id)) return;
      const labelFa = clampString(attr.labelFa, 80, '');
      const labelEn = clampString(attr.labelEn, 80, '');
      if (!labelFa && !labelEn) return;
      seenAttrIds.add(id);
      const isActive = attr.isActive !== false;
      const showInCafeMenu = attr.showInCafeMenu !== undefined ? Boolean(attr.showInCafeMenu) : true;
      const showInOnlineStore = attr.showInOnlineStore !== undefined ? Boolean(attr.showInOnlineStore) : true;
      attributes.push({
        id,
        labelFa: labelFa || labelEn,
        labelEn,
        descriptionFa: clampString(attr.descriptionFa, 260, ''),
        descriptionEn: clampString(attr.descriptionEn, 260, ''),
        kind: attr.kind === 'health' ? 'health' : 'feature',
        isActive,
        showInCafeMenu,
        showInOnlineStore,
        displayOrder: clampOrder(attr.displayOrder, (idx + 1) * 10),
      });
    });
    attributes.sort((a, b) => a.displayOrder - b.displayOrder);
  } else {
    attributes = DEFAULT_PRODUCT_ATTRIBUTES.map((a) => ({ ...a }));
  }

  const validAttributeIds = new Set(attributes.map((a) => a.id));

  const products: Record<string, DigitalMenuProductSetting> = {};
  if (raw.products && typeof raw.products === 'object') {
    for (const [key, val] of Object.entries(raw.products)) {
      const prodId = clampString(key, 120);
      if (!prodId || !val || typeof val !== 'object') continue;
      const entry = val as Partial<DigitalMenuProductSetting>;
      const imgCandidate = typeof entry.imageUrl === 'string' ? entry.imageUrl.trim() : '';
      const allergens = Array.isArray(entry.allergens)
        ? Array.from(new Set(entry.allergens.filter((a): a is string => typeof a === 'string' && VALID_ALLERGEN_IDS.has(a))))
        : [];
      const dietaryLabels = Array.isArray(entry.dietaryLabels)
        ? Array.from(new Set(entry.dietaryLabels.filter((d): d is string => typeof d === 'string' && validAttributeIds.has(d))))
        : [];
      const showInCafeMenu = entry.showInCafeMenu !== undefined ? Boolean(entry.showInCafeMenu) : entry.visible !== false;
      const showInOnlineStore = entry.showInOnlineStore !== undefined ? Boolean(entry.showInOnlineStore) : entry.visible !== false;
      const rawPkgFee = Number(entry.onlinePackagingFeeRial || 0);
      const onlinePackagingFeeRial =
        Number.isFinite(rawPkgFee) && rawPkgFee > 0 ? Math.min(50_000_000, Math.round(rawPkgFee)) : 0;
      const onlineSaleTypes = sanitizeProductSaleTypes(entry.onlineSaleTypes);

      // Normalize 2-level category assignment:
      // - `menuCategoryId` MUST reference a top-level main category (or empty if unassigned)
      // - `menuSubcategoryId` MUST reference a subcategory whose `parentId === menuCategoryId` (or empty)
      let menuCategoryId = clampString(entry.menuCategoryId, 120, '');
      let menuSubcategoryId = clampString(entry.menuSubcategoryId, 120, '');

      const assignedMain = menuCategoryId ? categoryById.get(menuCategoryId) : undefined;
      if (assignedMain && assignedMain.parentId) {
        // Legacy or migrated entry pointed directly at a subcategory -> promote parent as main & keep sub
        menuSubcategoryId = assignedMain.id;
        menuCategoryId = assignedMain.parentId;
      }

      if (menuSubcategoryId) {
        const assignedSub = categoryById.get(menuSubcategoryId);
        if (!assignedSub || !assignedSub.parentId || assignedSub.parentId !== menuCategoryId) {
          menuSubcategoryId = '';
        }
      }

      products[prodId] = {
        productId: prodId,
        menuCategoryId,
        menuSubcategoryId: menuSubcategoryId || undefined,
        visible: showInCafeMenu || showInOnlineStore,
        showInCafeMenu,
        showInOnlineStore,
        onlinePackagingFeeRial,
        onlineSaleTypes,
        hasCustomOnlineSaleTypes: Boolean(entry.hasCustomOnlineSaleTypes),
        featured: Boolean(entry.featured),
        isAvailable: entry.isAvailable !== false,
        displayOrder: clampOrder(entry.displayOrder, 0),
        imageUrl: isSafeMenuImageUrl(imgCandidate) ? imgCandidate : '',
        nameFaOverride: clampString(entry.nameFaOverride, 140, ''),
        nameEn: clampString(entry.nameEn, 140, ''),
        descriptionFa: clampString(entry.descriptionFa, 600, ''),
        descriptionEn: clampString(entry.descriptionEn, 600, ''),
        allergens,
        dietaryLabels,
      };
    }
  }

  // Curated Collections / Consumption Occasions (independent of categories; empty by default)
  const collections: CatalogCollection[] = [];
  if (Array.isArray(raw.collections)) {
    const seenColIds = new Set<string>();
    raw.collections.forEach((col, idx) => {
      if (!col || typeof col !== 'object') return;
      const id = clampString(col.id, 100) || `col-${idx + 1}`;
      if (seenColIds.has(id)) return;
      const titleFa = clampString(col.titleFa, 120, '');
      const titleEn = clampString(col.titleEn, 120, '');
      if (!titleFa && !titleEn) return;
      seenColIds.add(id);
      const rawProductIds = Array.isArray(col.productIds) ? col.productIds : [];
      const productIds = Array.from(
        new Set(
          rawProductIds
            .map((pid) => clampString(pid, 120, ''))
            .filter((pid) => Boolean(pid))
        )
      ).slice(0, 300);
      const isActive = col.isActive !== false;
      const showInCafeMenu = col.showInCafeMenu !== undefined ? Boolean(col.showInCafeMenu) : true;
      const showInOnlineStore = col.showInOnlineStore !== undefined ? Boolean(col.showInOnlineStore) : true;
      collections.push({
        id,
        titleFa: titleFa || titleEn,
        titleEn,
        descriptionFa: clampString(col.descriptionFa, 260, ''),
        descriptionEn: clampString(col.descriptionEn, 260, ''),
        productIds,
        isActive,
        showInCafeMenu,
        showInOnlineStore,
        displayOrder: clampOrder(col.displayOrder, (idx + 1) * 10),
      });
    });
    collections.sort((a, b) => a.displayOrder - b.displayOrder);
  }

  return {
    schemaVersion: DIGITAL_MENU_SCHEMA_VERSION,
    enabled: raw.enabled !== false,
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim() ? raw.updatedAt : new Date().toISOString(),
    appearance,
    menuCategories,
    attributes,
    collections,
    products,
  };
}

export interface ErpPeriodLike {
  id: string;
  name: string;
  isActive?: boolean;
}

export interface ErpCategoryLike {
  id: string;
  periodId: string;
  name: string;
}

export interface ErpProductLike {
  id: string;
  periodId: string;
  code?: string;
  name: string;
  categoryId: string;
  unit?: string;
  salePrice?: number;
  approvedPrice?: number;
  weight?: number;
  isWip?: boolean;
}

/**
 * Single-source-of-truth live price calculation directly from ERP Product record.
 * Approved price takes priority when > 0; otherwise uses ERP salePrice.
 */
export function resolveLiveErpPriceRials(product: Pick<ErpProductLike, 'salePrice' | 'approvedPrice'>): number {
  const approved = Number(product.approvedPrice || 0);
  if (Number.isFinite(approved) && approved > 0) {
    return Math.round(approved);
  }
  const sale = Number(product.salePrice || 0);
  return Number.isFinite(sale) && sale > 0 ? Math.round(sale) : 0;
}

export function convertPriceForDisplay(priceRials: number, currencyMode: DigitalMenuCurrencyMode): number {
  if (!Number.isFinite(priceRials) || priceRials <= 0) return 0;
  return currencyMode === 'toman' ? Math.round(priceRials / 10) : Math.round(priceRials);
}

/**
 * Determines which ERP period should supply live product prices to the public menu.
 */
export function resolveDigitalMenuPeriod(
  periods: ErpPeriodLike[],
  products: ErpProductLike[],
  preferredPeriodId?: string
): { id: string; name: string } {
  const safePeriods = Array.isArray(periods) ? periods : [];
  if (preferredPeriodId) {
    const matched = safePeriods.find((p) => p.id === preferredPeriodId);
    if (matched) return { id: matched.id, name: matched.name };
  }

  const nonWipByPeriod = new Set(
    (Array.isArray(products) ? products : [])
      .filter((p) => !p.isWip && p.periodId)
      .map((p) => p.periodId)
  );

  const activeWithProducts = [...safePeriods]
    .reverse()
    .find((p) => p.isActive !== false && nonWipByPeriod.has(p.id));
  if (activeWithProducts) {
    return { id: activeWithProducts.id, name: activeWithProducts.name };
  }

  const anyWithProducts = [...safePeriods].reverse().find((p) => nonWipByPeriod.has(p.id));
  if (anyWithProducts) {
    return { id: anyWithProducts.id, name: anyWithProducts.name };
  }

  const firstActive = safePeriods.find((p) => p.isActive !== false) || safePeriods[0];
  if (firstActive) {
    return { id: firstActive.id, name: firstActive.name };
  }

  return { id: '', name: '' };
}

/**
 * Pure projection builder:
 * - Uses ONLY standalone Digital Menu categories (`config.menuCategories`) — NOT ERP product categories or production departments.
 * - Uses ONLY opt-in products explicitly added to `config.products` (zero ERP products shown by default).
 * - Resolves live ERP price & metadata directly from the original ERP Product record (single source of truth).
 * - NEVER exposes cogsPrice, accountId, barcode, targetMargin, suppliers, users, or internal notes.
 */
export function buildPublicDigitalMenuPayload(input: {
  periods?: ErpPeriodLike[];
  productCategories?: ErpCategoryLike[];
  products?: ErpProductLike[];
  digitalMenu?: DigitalMenuConfig | null;
  channel?: CatalogChannel;
}): PublicDigitalMenuPayload {
  const channel: CatalogChannel = input.channel === 'online' ? 'online' : 'cafe';
  const config = sanitizeDigitalMenuConfig(input.digitalMenu || DEFAULT_DIGITAL_MENU_CONFIG);
  const periods = Array.isArray(input.periods) ? input.periods : [];
  const allProducts = Array.isArray(input.products) ? input.products : [];

  const resolvedPeriod = resolveDigitalMenuPeriod(
    periods,
    allProducts,
    config.appearance.sourcePeriodId
  );

  // Build fast lookup map of non-WIP ERP products, preferring the resolved period when IDs match
  const erpProductById = new Map<string, ErpProductLike>();
  for (const p of allProducts) {
    if (!p || !p.id || p.isWip) continue;
    const existing = erpProductById.get(p.id);
    if (!existing || (resolvedPeriod.id && p.periodId === resolvedPeriod.id)) {
      erpProductById.set(p.id, p);
    }
  }

  // Visible top-level main categories enabled for the requested channel in configured order
  const visibleMainCategories = config.menuCategories
    .filter((c) => isMainCategory(c) && isCategoryEnabledForChannel(c, channel))
    .sort((a, b) => a.displayOrder - b.displayOrder);
  const visibleMainIdSet = new Set(visibleMainCategories.map((c) => c.id));

  // All subcategories grouped by parent (keeping track of both all and channel-visible)
  const subcategoryById = new Map<string, DigitalMenuCategory>();
  const visibleSubcategoriesByParent = new Map<string, DigitalMenuCategory[]>();
  for (const c of config.menuCategories) {
    if (!c.parentId || !visibleMainIdSet.has(c.parentId)) continue;
    subcategoryById.set(c.id, c);
    if (isCategoryEnabledForChannel(c, channel)) {
      const list = visibleSubcategoriesByParent.get(c.parentId) || [];
      list.push(c);
      visibleSubcategoriesByParent.set(c.parentId, list);
    }
  }
  for (const list of visibleSubcategoriesByParent.values()) {
    list.sort((a, b) => a.displayOrder - b.displayOrder);
  }

  // Channel-active attributes
  const activeChannelAttributes = (config.attributes || [])
    .filter((attr) => isAttributeEnabledForChannel(attr, channel))
    .sort((a, b) => a.displayOrder - b.displayOrder);
  const activeAttributeIdSet = new Set(activeChannelAttributes.map((a) => a.id));

  // Channel-active curated collections
  const activeChannelCollections = (config.collections || [])
    .filter((col) => isCollectionEnabledForChannel(col, channel))
    .sort((a, b) => a.displayOrder - b.displayOrder);

  // Project ONLY opt-in products enabled for the requested channel
  const projectedProducts: Array<PublicMenuProduct & { _origIdx: number }> = [];
  const productSettingsList = Object.values(config.products);

  for (let idx = 0; idx < productSettingsList.length; idx++) {
    const setting = productSettingsList[idx];
    if (!setting || !setting.productId || !isProductEnabledForChannel(setting, channel)) continue;
    if (!setting.menuCategoryId || !visibleMainIdSet.has(setting.menuCategoryId)) {
      continue;
    }

    // If product is assigned to a subcategory that is disabled for this channel, respect channel visibility
    let resolvedSubcategoryId: string | null = null;
    if (setting.menuSubcategoryId) {
      const subCat = subcategoryById.get(setting.menuSubcategoryId);
      if (subCat && subCat.parentId === setting.menuCategoryId) {
        if (!isCategoryEnabledForChannel(subCat, channel)) {
          continue;
        }
        resolvedSubcategoryId = subCat.id;
      }
    }

    const erpProd = erpProductById.get(setting.productId);
    if (!erpProd) continue;

    const isAvailable = setting.isAvailable !== false;
    if (!isAvailable && channel === 'cafe' && config.appearance.unavailableBehavior === 'hide') {
      continue;
    }

    const priceRials = resolveLiveErpPriceRials(erpProd);
    const displayPrice = convertPriceForDisplay(priceRials, config.appearance.currencyMode);
    const nameFa = (setting.nameFaOverride || '').trim() || erpProd.name;
    const nameEn = (setting.nameEn || '').trim();
    const weightNum = Number(erpProd.weight || 0);
    const filteredDietaryLabels = (Array.isArray(setting.dietaryLabels) ? setting.dietaryLabels : []).filter((id) =>
      activeAttributeIdSet.has(id)
    );

    projectedProducts.push({
      id: erpProd.id,
      categoryId: setting.menuCategoryId,
      subcategoryId: resolvedSubcategoryId,
      code: String(erpProd.code || '').trim(),
      nameFa,
      nameEn,
      descriptionFa: (setting.descriptionFa || '').trim(),
      descriptionEn: (setting.descriptionEn || '').trim(),
      imageUrl: setting.imageUrl && isSafeMenuImageUrl(setting.imageUrl) ? setting.imageUrl : '',
      priceRials,
      displayPrice,
      unit: erpProd.unit === 'کیلو' ? 'کیلو' : 'عدد',
      weightGrams: Number.isFinite(weightNum) && weightNum > 0 ? Math.round(weightNum) : null,
      featured: Boolean(setting.featured),
      isAvailable,
      displayOrder: setting.displayOrder,
      allergens: Array.isArray(setting.allergens) ? setting.allergens : [],
      dietaryLabels: filteredDietaryLabels,
      collectionIds: [],
      onlinePackagingFeeRial: setting.onlinePackagingFeeRial || 0,
      saleTypes: channel === 'online' ? getActiveSaleTypes(setting.onlineSaleTypes) : undefined,
      _origIdx: idx,
    });
  }

  projectedProducts.sort((a, b) => a.displayOrder - b.displayOrder || a._origIdx - b._origIdx);

  const projectedProductIdSet = new Set(projectedProducts.map((p) => p.id));

  // Build non-empty collections & map collectionIds onto products
  const productCollectionMap = new Map<string, string[]>();
  const finalCollections: PublicCatalogCollection[] = [];
  for (const col of activeChannelCollections) {
    const matchingIds = col.productIds.filter((pid) => projectedProductIdSet.has(pid));
    if (matchingIds.length === 0) continue;
    finalCollections.push({
      id: col.id,
      titleFa: col.titleFa,
      titleEn: (col.titleEn || '').trim(),
      descriptionFa: (col.descriptionFa || '').trim(),
      descriptionEn: (col.descriptionEn || '').trim(),
      displayOrder: col.displayOrder,
      productIds: matchingIds,
      productCount: matchingIds.length,
    });
    for (const pid of matchingIds) {
      const list = productCollectionMap.get(pid) || [];
      list.push(col.id);
      productCollectionMap.set(pid, list);
    }
  }

  const countByCategory = new Map<string, number>();
  const countBySubcategory = new Map<string, number>();
  const countByAttribute = new Map<string, number>();

  for (const p of projectedProducts) {
    countByCategory.set(p.categoryId, (countByCategory.get(p.categoryId) || 0) + 1);
    if (p.subcategoryId) {
      countBySubcategory.set(p.subcategoryId, (countBySubcategory.get(p.subcategoryId) || 0) + 1);
    }
    for (const attrId of p.dietaryLabels) {
      countByAttribute.set(attrId, (countByAttribute.get(attrId) || 0) + 1);
    }
    p.collectionIds = productCollectionMap.get(p.id) || [];
  }

  const finalCategories: PublicMenuCategory[] = visibleMainCategories
    .map((c) => {
      const subs = (visibleSubcategoriesByParent.get(c.id) || [])
        .map((sub) => ({
          id: sub.id,
          parentId: c.id,
          nameFa: sub.nameFa,
          nameEn: sub.nameEn,
          descriptionFa: (sub.descriptionFa || '').trim(),
          descriptionEn: (sub.descriptionEn || '').trim(),
          displayOrder: sub.displayOrder,
          productCount: countBySubcategory.get(sub.id) || 0,
        }))
        .filter((sub) => sub.productCount > 0);
      return {
        id: c.id,
        parentId: null as null,
        nameFa: c.nameFa,
        nameEn: c.nameEn,
        descriptionFa: (c.descriptionFa || '').trim(),
        descriptionEn: (c.descriptionEn || '').trim(),
        imageUrl: (c.imageUrl || '').trim() || undefined,
        displayOrder: c.displayOrder,
        productCount: countByCategory.get(c.id) || 0,
        subcategories: subs,
      };
    })
    .filter((c) => c.productCount > 0);

  const finalAttributes: PublicCatalogAttribute[] = activeChannelAttributes
    .map((attr) => ({
      id: attr.id,
      labelFa: attr.labelFa,
      labelEn: attr.labelEn,
      descriptionFa: (attr.descriptionFa || '').trim(),
      descriptionEn: (attr.descriptionEn || '').trim(),
      kind: attr.kind,
      displayOrder: attr.displayOrder,
      productCount: countByAttribute.get(attr.id) || 0,
    }))
    .filter((attr) => attr.productCount > 0);

  const finalProducts: PublicMenuProduct[] = projectedProducts.map(({ _origIdx: _ignored, ...rest }) => rest);

  return {
    enabled: config.enabled,
    generatedAt: new Date().toISOString(),
    updatedAt: config.updatedAt || new Date().toISOString(),
    sourcePeriodId: resolvedPeriod.id,
    sourcePeriodName: resolvedPeriod.name,
    appearance: {
      cafeNameFa: config.appearance.cafeNameFa,
      cafeNameEn: config.appearance.cafeNameEn,
      taglineFa: config.appearance.taglineFa,
      taglineEn: config.appearance.taglineEn,
      heroTitleFa: config.appearance.heroTitleFa || '',
      heroTitleEn: config.appearance.heroTitleEn || '',
      storyTitleFa: config.appearance.storyTitleFa || '',
      storyTitleEn: config.appearance.storyTitleEn || '',
      storyBodyFa: config.appearance.storyBodyFa || '',
      storyBodyEn: config.appearance.storyBodyEn || '',
      storyImageUrl: config.appearance.storyImageUrl || '',
      galleryImages: config.appearance.galleryImages || [],
      logoUrl: config.appearance.logoUrl,
      coverImageUrl: config.appearance.coverImageUrl,
      backgroundColor: config.appearance.backgroundColor,
      primaryColor: config.appearance.primaryColor,
      secondaryColor: config.appearance.secondaryColor,
      defaultLanguage: config.appearance.defaultLanguage,
      currencyMode: config.appearance.currencyMode,
      unavailableBehavior: config.appearance.unavailableBehavior,
      showPrices: config.appearance.showPrices,
      showFeaturedSection: config.appearance.showFeaturedSection,
      addressFa: config.appearance.addressFa,
      addressEn: config.appearance.addressEn,
      hoursFa: config.appearance.hoursFa,
      hoursEn: config.appearance.hoursEn,
      instagramHandle: config.appearance.instagramHandle,
      phoneDisplay: config.appearance.phoneDisplay,
      waiterNoticeFa: config.appearance.waiterNoticeFa,
      waiterNoticeEn: config.appearance.waiterNoticeEn,
    },
    categories: finalCategories,
    attributes: finalAttributes,
    collections: finalCollections,
    products: finalProducts,
  };
}
