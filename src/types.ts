/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export type { BranchDefinition } from './shared/branches';

export interface PeriodOpeningImportMeta {
  sourcePeriodId: string;
  sourcePeriodName?: string;
  importedAt: string;
  importedBy?: string;
  financialVoucherId?: string;
  financialVoucherNo?: string;
  inventoryAuditId?: string;
  inventoryMovementCount?: number;
  mode?: 'merge' | 'replace';
}

export interface Period {
  id: string; // e.g., "1405-01"
  name: string; // e.g., "دوره فروردین ۱۴۰۵"
  isActive: boolean;
  createdAt: string;
  startDate?: string;
  endDate?: string;
  isDefault?: boolean;
  isLocked?: boolean;
  lockedAt?: string;
  lockedBy?: string;
  unlockedAt?: string;
  unlockedBy?: string;
  lockReason?: string;
  openingImportMeta?: PeriodOpeningImportMeta;
}

export interface ItemCategory {
  id: string;
  periodId: string;
  name: string;
}

export interface Warehouse {
  id: string;
  periodId: string;
  name: string;
  code?: string;
  location?: string;
  isActive?: boolean;
}

export type ItemStorageType = '' | 'خشک' | 'یخچالی' | 'فریزری';
export type ItemShelfLifePreset =
  | ''
  | '1d'
  | '3d'
  | '7d'
  | '14d'
  | '30d'
  | '90d'
  | '180d'
  | '365d'
  | 'over_365d'
  | 'custom';
export type ItemRecipeConsumptionUnit = 'کیلو' | 'گرم' | 'لیتر' | 'عدد';

export interface Item {
  id: string;
  periodId: string;
  code: string;
  accountId: string; // کد حسابداری
  name: string;
  categoryId: string; // From ItemCategory
  unit: 'عددی' | 'کیلویی' | string; // default 'کیلویی' / primary unit
  purchaseUnit?: string; // واحد خرید کالا (جداگانه تعریف‌شده؛ می‌تواند تعیین نشده باشد)
  purchaseConversionFactor?: number; // ضریب تبدیل واحد خرید کالا به واحد سنجش اصلی (پیش‌فرض 1)
  barcode: string;
  systemBarcode?: string; // بارکد شناسه سیستمی
  packageType: 'کارتن' | 'گونی' | 'سطل' | 'حلب' | string; // default 'کارتن'
  qtyPerPackage: number; // default 1
  weightPerPackage: number; // default 1 (ضریب تبدیل واحد خرید کالا)
  packWeight?: number; // وزن هر بسته (مخصوص کالاهای کیلویی، پیش‌فرض 1)
  reorderThreshold: number;
  price: number; // قیمت خرید پیش‌فرض / قیمت ریالی
  isActive: boolean;
  warehouse?: string; // انبار محل کالا
  // Optional extended specifications (collapsed by default in UI)
  brandName?: string; // نام برند
  containerWeightGrams?: number; // وزن ظرف یا بسته‌بندی به گرم (پیش‌فرض 0)
  storageType?: ItemStorageType; // نوع نگهداری: خشک، یخچالی، فریزری (پیش‌فرض تعیین نشده)
  shelfLifePreset?: ItemShelfLifePreset; // مدت تاریخ انقضا برای کنترل ضایعات (پیش‌فرض تعیین نشده)
  shelfLifeCustomDays?: number; // تعداد روز دلخواه برای تاریخ انقضا
  isAllergenic?: boolean; // عنوان کالا حساسیت‌زا (پیش‌فرض غیرفعال)
  allergens?: string[]; // لیست حساسیت‌زاهای انتخاب‌شده در صورت فعال بودن
  technicalSpecs?: string; // مشخصات فنی مواد تخصصی
  usableInRecipe?: boolean; // قابلیت مصرف در دستور تولید (پیش‌فرض فعال)
  standardWastePercent?: number; // ضریب پرت استاندارد به درصد (پیش‌فرض 0)
  recipeConsumptionUnit?: ItemRecipeConsumptionUnit; // واحد مصرف در دستور تولید (کیلو، گرم، لیتر، عدد)
  recipeConsumptionFactor?: number; // ضریب مصرف نسبت به واحد سنجش اصلی (پیش‌فرض 1)
  vatStatus?: 'exempt' | 'taxable' | 'special_rate'; // وضعیت مالیات بر ارزش افزوده پیش‌فرض کالا
  vatSpecialRatePercent?: number; // درصد مالیات خاص (در صورت انتخاب نرخ خاص)
  // Parent / Sub-item hierarchy & Saman integration fields (additive, backward-compatible)
  parentItemId?: string | null; // اگر مقدار داشته باشد، این رکورد زیرکالای کالای اصلی مشخص‌شده است
  isParentItem?: boolean; // نشانگر کالای اصلی (سطح فرمول و حساب کنترل حسابداری)
  controlAccountId?: string; // کد/شناسه حساب کنترل حسابداری در سطح کالا اصلی
  defaultSupplierId?: string; // تأمین‌کننده پیش‌فرض زیرکالا
  samanAccountingCode?: string; // کد حسابداری/تفصیلی سامان جهت تطبیق و انتقال خرید
  formulaBackupRefs?: ItemFormulaBackupRef[]; // سابقه ارجاعات فرمول بهای تمام‌شده پیش از تبدیل به زیرکالا جهت بازگشت دقیق
}

export interface ItemFormulaBackupRef {
  formulaId: string;
  productId: string;
  location: 'ingredients' | 'batchSpec';
  index: number;
  originalMaterialKey: string;
  replacedWithParentId: string;
  savedAt: string;
}

export type ItemConversionMode = 'to_sub_item' | 'to_standalone';

export interface ItemConversionAuditRecord {
  id: string;
  periodId: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  mode: ItemConversionMode;
  fromParentItemId?: string | null;
  toParentItemId?: string | null;
  mergeStrategy?: 'keep_history_on_self' | 'repoint_formulas_to_parent' | 'detach_sub_items' | 'transfer_stock_to_target';
  impactSummary: {
    affectedFormulaCount: number;
    affectedPurchaseCount: number;
    affectedStockCountRows: number;
    affectedSubItemCount: number;
    hadBarcode: boolean;
    hadSamanCode: boolean;
  };
  performedBy: string;
  performedAt: string;
  notes?: string;
}

export interface PurchaseInvoiceItem {
  itemId: string;
  qty: number;
  price: number; // خرید ثبت شده
  packageCount: number;
}

export interface SepidarSourceMeta {
  sourceSystem?: 'sepidar' | string; // مبدأ همگام‌سازی (مثلاً 'sepidar')
  sourceLabel?: string; // برچسب نمایشی مبدأ (مثلاً 'سپیدار')
  sepidarSourceId?: string; // شناسه رکورد در پایگاه‌داده سپیدار
  sepidarSourceCode?: string; // کد اصلی رکورد در سپیدار (حفظ‌شده با صفر ابتدایی بدون تغییر کد ERP)
}

export interface PurchaseInvoice extends SepidarSourceMeta {
  id: string;
  periodId: string;
  supplierId: string;
  date: string; // Jalali DATE, e.g. "1405/01/15"
  items: PurchaseInvoiceItem[];
  invoiceNumber: string;
  supplierName?: string;
  totalAmount?: number;
  notes?: string;
}

export interface StockCountAudit {
  id: string;
  auditNo?: string;
  periodId: string;
  title: string;
  date: string; // Jalali
  auditType?: 'opening' | 'closing' | 'mid_period' | 'interim'; // پایان ماه | میان‌دوره | ابتدای ماه (قدیمی)
  jalaliYear?: number;
  jalaliMonth?: number;
  carriedToPeriodId?: string;
  carriedToAuditId?: string;
  status?: 'draft' | 'approved' | 'adjusted';
  approvedBy?: string;
  approvedAt?: string;
  adjustedAt?: string;
  adjustedWarehouseId?: string;
  adjustedSummary?: string;
}

export type StockCountUnitMode = 'purchase' | 'primary';

export interface StockCount {
  id: string;
  auditId: string;
  periodId: string;
  itemId: string;
  entityKind?: 'item' | 'product'; // پیش‌فرض item (زیرکالا/ماده اولیه)؛ product برای محصولات نهایی
  countUnitMode?: StockCountUnitMode; // واحد شمارش: purchase (واحد شمارش خرید - پیش‌فرض) | primary (واحد شمارش اصلی)
  fullPackages: number; // تعداد بسته کامل یا مقدار کامل
  looseQty: number; // مقدار جزئی / بسته‌های باز در واحد اصلی
  openPackageRemainderQty?: number; // مقدار باقی‌مانده بسته‌های باز در واحد اصلی (جهت شفافیت)
  totalCalculatedQty: number; // مجموع حجم شمارش شده بر حسب واحد اصلی
  bookQtySnapshot?: number; // موجودی دفتری در لحظه شمارش
  varianceQty?: number; // مغایرت شمارش (واقعی منهای دفتری)
  value: number; // value in Rials
  warehouse?: string; // انبار محل شمارش
  shelfLocation?: string; // قفسه یا جایگاه در انبار
  countDate?: string; // تاریخ یا زمان شمارش
  notes?: string; // توضیحات و یادداشت شمارش
}

export interface SupplierBankAccount {
  bankName: string;
  accountNo: string;
  shaba: string;
  cardNo: string;
}

export interface Supplier extends SepidarSourceMeta {
  id: string;
  periodId: string;
  code?: string;
  accountingCode?: string; // کد تفصیلی / حسابداری تأمین‌کننده (جهت تطبیق قطعی با حسابداری Saman)
  name: string;
  phone: string;
  address: string;
  bankAccounts: SupplierBankAccount[];
  isActive: boolean;
  suppliedItemIds: string[]; // List of standard Item IDs
}

export interface CustomerBankAccount {
  bankName: string;
  accountNo: string;
  shaba: string;
  cardNo: string;
  accountHolder?: string;
}

export interface CustomerCategory {
  id: string;
  periodId?: string;
  name: string; // e.g. 'فروشگاه‌های زنجیره‌ای', 'عمده‌فروشان', 'خرده‌فروشان', 'سازمانی و ارگانی', 'کافه‌ها و هتل‌ها', 'VIP'
  code?: string;
  defaultDiscountPercent?: number; // درصد تخفیف پیش‌فرض
  defaultPaymentTerm?: string;
  description?: string;
}

export type CustomerChannelSource = 'in_store' | 'online_store' | 'both';

export interface CustomerAddress {
  id: string;
  label: string; // e.g. 'منزل', 'محل کار', 'فروشگاه', 'انبار'
  address: string;
  plaque?: string; // پلاک
  unit?: string; // واحد
  floor?: string; // طبقه
  postalCode?: string;
  receiverName?: string;
  receiverPhone?: string;
  lat?: number;
  lng?: number;
  note?: string;
  isDefault?: boolean;
}

export interface Customer extends SepidarSourceMeta {
  id: string;
  periodId: string;
  code: string; // کد مشتری مثلا C-101
  accountingCode?: string; // کد معین / تفصیلی حسابداری
  name: string; // نام شخص یا عنوان واحد تجاری
  type: 'حقیقی' | 'حقوقی' | 'فروشگاه' | 'سازمانی'; // نوع مشتری
  /** کانال / منبع مشتری: حضوری فروشگاه | فروشگاه آنلاین | هر دو */
  customerSource?: CustomerChannelSource;
  /** آیا حساب تاییدشده در فروشگاه آنلاین دارد */
  hasOnlineAccount?: boolean;
  /** وضعیت تایید شماره موبایل با پیامک */
  mobileVerified?: boolean;
  /** تاریخ تایید شماره موبایل */
  verifiedAt?: string;
  /** جنسیت مشتری (مرد / زن) */
  gender?: 'مرد' | 'زن' | '';
  /** تاریخ تولد شمسی (مثال: 1370/05/15) */
  birthdayJalali?: string;
  /** تایید دریافت پیامک اطلاع‌رسانی و تخفیف */
  marketingSmsOptIn?: boolean;
  /** شناسه شعبه پیش‌فرض در فروشگاه آنلاین */
  defaultBranchId?: string;
  categoryId?: string; // شناسه گروه مشتری
  contactPerson?: string; // نام رابط / مدیر خرید
  nationalId?: string; // کد ملی شخص یا شناسه ملی شرکت
  economicCode?: string; // کد اقتصادی
  registrationNo?: string; // شماره ثبت
  phone: string; // تلفن همراه اصلی
  tel?: string; // تلفن ثابت
  additionalPhones?: string[]; // سایر شماره‌های تماس (درج‌شده پس از ادغام یا از سپیدار)
  fax?: string;
  email?: string;
  province?: string; // استان
  city?: string; // شهر
  postalCode?: string; // کد پستی ۱۰ رقمی
  address: string; // نشانی دقیق
  deliveryAddress?: string; // نشانی تحویل بار
  /** لیست آدرس‌های متعدد مشتری (همگام با آدرس‌های فروشگاه آنلاین) */
  addresses?: CustomerAddress[];
  discountPercent?: number; // درصد تخفیف اختصاصی
  creditLimit?: number; // سقف اعتبار مالی به ریال
  settlementPeriodDays?: number; // مهلت تسویه به روز (پیش‌فرض ۰)
  paymentTerms?: 'نقدی' | 'چک ۳۰ روزه' | 'چک ۶۰ روزه' | 'چک ۹۰ روزه' | 'اعتباری'; // نحوه تسویه پیش‌فرض
  salesAgent?: string; // بازاریاب یا کارشناس فروش
  bankAccounts?: CustomerBankAccount[]; // اطلاعات حساب‌های بانکی
  isActive: boolean; // وضعیت فعال بودن
  status?: 'active' | 'inactive' | 'blocked'; // وضعیت
  blockReason?: string; // دلیل مسدودی
  notes?: string; // یادداشت‌ها و مشخصات اعتباری
  preferredProductIds?: string[]; // محصولات پرتکرار / مورد علاقه
  createdAt?: string;
  updatedAt?: string;
}

export interface Department {
  id: string;
  periodId: string;
  name: string;
  code?: string;
  targetMargin?: number;
  isShared?: boolean;
}

export interface ProductCategory {
  id: string;
  periodId: string;
  name: string;
  targetMargin?: number;
  departmentId?: string; // Mapped production Department ID
  isPurchased?: boolean; // سازگاری با نسخه‌های قبلی: true برای خریداری و خریداری (تبدیلی)
  defaultSupplyType?: ProductSupplyType; // نوع تامین پیش‌فرض گروه کالا: produced (تولیدی) | resale (خریداری) | repackaged (خریداری تبدیلی)
}

export type ProductSupplyType = 'produced' | 'resale' | 'repackaged';

export interface ProductConsumerPriceBatch {
  id: string;
  price: number; // قیمت مصرف‌کننده (ریال)
  recordedAt: string; // تاریخ ثبت (شمسی)
  recordedBy?: string; // نام ثبت‌کننده یا تحویل‌گیرنده
  orderId?: string; // شناسه سفارش خرید در صورت ثبت هنگام تحویل کالا
  orderLineId?: string; // شناسه ردیف سفارش خرید
  isActive: boolean; // آیا موجودی با این قیمت مصرف‌کننده هنوز در فروشگاه فعال است؟
  notes?: string;
}

export type ProductSalePriceChangeSource =
  | 'manual'
  | 'excel_import'
  | 'cogs_pricing'
  | 'sepidar_sync'
  | 'initial';

export interface ProductSalePriceHistoryEntry {
  id: string;
  previousPrice: number | null; // قیمت فروش قبلی (ریال) - برای رکورد پایه null است
  newPrice: number; // قیمت فروش جدید (ریال)
  priceDiff: number; // اختلاف ریالی نسبت به قیمت قبلی
  priceDiffPercent: number | null; // درصد تغییر نسبت به قیمت قبلی
  changedAtIso: string; // زمان دقیق ثبت (ISO UTC)
  changedAtJalali: string; // تاریخ و ساعت شمسی (مثلاً ۱۴۰۴/۰۵/۱۲ - ۱۴:۳۵)
  source: ProductSalePriceChangeSource;
  sourceLabel: string;
  changedBy?: string;
  note?: string;
}

export interface Product extends SepidarSourceMeta {
  id: string;
  periodId: string;
  code: string;
  accountId: string;
  samanAccountingCode?: string; // کد حسابداری/تفصیلی سامان جهت تطبیق با حسابداری سامان
  name: string;
  categoryId: string; // From ProductCategory
  unit: 'عدد' | 'کیلو'; // default 'عدد'
  barcode: string;
  barcodeType?: 'simple' | 'weighted_composite' | 'count_composite'; // نوع بارکد: ساده (ثابت) یا ترکیبی/متغیر (وزنی یا تعدادی ترازوی دیبال)
  itemIdentifierCode?: string; // کد شناسایی ۵ رقمی در ساختار بارکد متغیر (مثلاً 00123)
  dibalPluCode?: number; // کد PLU متناظر در ترازوی دیبال
  sku?: string; // کد کالا
  packageType: 'سلفون' | 'شیرینک' | 'لانچ باکس' | 'جعبه'; // default 'سلفون'
  qtyPerPackage: number; // default 1
  weightPerPackage: number; // default 1
  packWeight?: number; // وزن هر بسته (مخصوص محصولات کیلویی، پیش‌فرض 1)
  salePrice: number;
  cogsPrice: number; // Calculated or manually specified
  purchaseCost?: number; // بهای خرید پایه کالاهای خریداری‌شده (بدون فرمول تولید) جهت جلوگیری از خطای تجمعی سربار
  weight?: number; // وزن محصول (به گرم)
  approvedPrice?: number; // قیمت فروش تایید شده مصوب
  isWip?: boolean; // آیا کالای در جریان ساخت است یاخیر
  isPurchased?: boolean; // true = کالای خریداری (حقوق مستقیم صفر)، false = کالای تولیدی، undefined = تبعیت از دسته‌بندی
  productSupplyType?: ProductSupplyType; // نوع تامین محصول: produced (تولیدی)، resale (خریداری/بازرگانی مستقیم)، repackaged (خریداری با بسته‌بندی مجدد)
  linkedItemId?: string; // شناسه شناسنامه کالا (Item.id) متصل به محصول بازرگانی مستقیم (رابطه ۱ به ۱)
  consumerPrice?: number; // آخرین قیمت مصرف‌کننده فعال (ریال)
  consumerPriceBatches?: ProductConsumerPriceBatch[]; // پارت‌های فعال و سوابق قیمت مصرف‌کننده
  salePriceHistory?: ProductSalePriceHistoryEntry[]; // تاریخچه تغییرات قیمت فروش محصول نهایی
}

export interface SalesPeriod {
  id: string;
  periodId: string;
  name: string; // Monthly name, e.g., "فروردین"
  startDate: string;
  endDate: string;
}

export interface ProductSale extends SepidarSourceMeta {
  id: string;
  salesPeriodId: string;
  periodId: string;
  productId: string;
  qtySold: number; // تعداد یا کیلو فروش رفته
  discount: number; // تخفیف
  preDiscountAmount: number; // مبلغ فروش قبل از تخفیف
  netSalesAmount: number; // مبلغ خالص فروش
  month?: number; // 1-12 ماه مالی
  year?: number; // سال مالی
}

export interface UnitConversion {
  id: string;
  periodId: string;
  rawMaterialId: string; // Item ID
  purchaseUnit: string; // Unit from Item (e.g., "کیلویی")
  consumptionUnit: string; // unit used in recipe (e.g. "گرم")
  factor: number; // e.g. 1000 (1 kg = 1000g)
}

export type LinkedFormulaPriceBasis = 'material_only' | 'full_cogs' | 'sale_price';

export interface ProductFormulaItem {
  rawMaterialId: string; // کد معین حسابداری ماده اولیه یا کد حسابداری نیمه‌ساخته/محصول لینک‌شده (یا شناسه در صورت نبود کد)
  quantity: number; // مصرف بر اساس واحد مصرف
  excludeFromBatchWeight?: boolean; // عدم تأثیر وزنی در وزن بچ تولید (صرفاً ریالی، مانند لیبل یا بسته‌بندی)
  /** مبنای قیمت‌گذاری محصول/فرمول لینک‌شده (پیش‌فرض: صرفاً قیمت مواد اولیه) */
  linkedPriceBasis?: LinkedFormulaPriceBasis;
  /** در صورت لینک فقط یک مرحله از فرمول محصول مبدأ، شناسه همان مرحله نگهداری می‌شود */
  linkedSourceStageId?: string;
  /** کلید اقلام حذف‌شده از زیرفرمول لینک‌شده فقط در همین فرمول (بدون تغییر در محصول مبدأ) */
  excludedLinkedKeys?: string[];
}

export interface DailyProductionSegment {
  id: string;
  periodId: string;
  productId: string;
  startTime: string; // "hh:mm"
  endTime: string; // "hh:mm"
  producedQty: number;
}

export interface ProductFormulaBatchSpec {
  ingredients: ProductFormulaItem[]; // مقادیر واقعی مصرف‌شده در بچ تولید (ثابت و بدون تغییر پس از تبدیل به وزن هدف)
  outputWeight?: number; // وزن فرآورده نهایی تولیدشده در بچ (گرم)؛ در صورت خالی بودن، مجموع وزن مواد بچ مبنا قرار می‌گیرد
  wastagePercent?: number; // درصد افت پخت / ضایعات فرآیند (%)
  targetWeight?: number; // وزن چانه یا کالای هدف تبدیل (گرم)
  updatedAt?: string;
}

export type FormulaLaborMode = 'none' | 'product' | 'per_stage';

export interface ProductFormulaStage {
  id: string;
  name: string;                          // مثلاً: «پخت بیسکویت»، «مربا و شکلات»، «تزیین و روکش»
  ingredients: ProductFormulaItem[];     // مواد خام یا ارجاع به نیمه‌ساخته (با excludeFromBatchWeight برای بسته‌بندی)
  outputWeight?: number;                 // وزن واقعی سالم خروجی این مرحله (گرم)
  outputQty?: number;                    // تعداد سالم خروجی (برای محصولات عددی مثل نان)
  scrapWeight?: number;                  // وزن خراب‌شده/شکسته/سوخته (گرم - اختیاری)
  scrapQty?: number;                     // تعداد خراب‌شده/شکسته (اختیاری)
  saveAsWip?: boolean;                   // آیا این مرحله در محصولات دیگر هم مصرف می‌شود یا انبار می‌شود؟
  linkedWipProductId?: string;           // شناسه کالای نیمه‌ساخته متصل در صورت saveAsWip
  laborSectionId?: string;               // زیربخش تولید (ProductionSection) برای حالت per_stage
  laborStaffCount?: number;              // تعداد پرسنل درگیر این مرحله
  laborMinutes?: number;                 // مدت زمان این مرحله (دقیقه)
  notes?: string;
}

export interface ProductFormula {
  id: string;
  periodId: string;
  productId: string; // کد حسابداری محصول (یا شناسه در صورت نبود کد)
  ingredients: ProductFormulaItem[];
  batchSpec?: ProductFormulaBatchSpec; // اطلاعات ذخیره‌شده بچ تولید اختصاصی همین فرمول
  stages?: ProductFormulaStage[];
  laborAllocationMode?: FormulaLaborMode;
  productionSectionId?: string;
  productLaborStaffCount?: number;
  productLaborMinutes?: number;
  packagingItems?: ProductFormulaItem[];
  name?: string;
  isActive?: boolean;
}

export interface PersonnelChild {
  gender: 'پسر' | 'دختر';
  age: number;
  subjectToAllowance: boolean;
  isStudent?: boolean;
}

export interface PersonnelCategory {
  id: string;
  periodId?: string;
  name: string;
}

export interface Personnel {
  id: string; // local code / system id
  periodId: string;
  employeeCode: string;
  accountCode?: string;
  nationalId?: string;
  insuranceCode?: string;
  fatherName?: string;
  birthDate?: string;
  birthPlace?: string;
  center?: string;
  project?: string;
  complementaryInsurance?: boolean;
  yearsBase?: number;
  entryDate?: string;
  seniorityBaseStartDate?: string; // تاریخ شروع محاسبه پایه سنوات (پیش‌فرض برابر با تاریخ ورود پرسنل)
  insuranceDate?: string;
  dailyYearsDifference?: number;
  bankName?: string;
  bankAccount?: string;
  shaba?: string;
  cardNo?: string;
  hasInsurance?: boolean;
  isInsuranceOnly?: boolean; // صرفاً بیمه — بدون کارکرد و بازیافتی از شخص
  employerPremium3?: number; // حق بیمه ۳ درصد بیکاری
  employerPremium?: number; // حق بیمه کارفرما ۲۰ درصد
  workerPremium?: number; // حق بیمه کارگر ۷ درصد
  attractionAllowance?: number; // حق جذب
  baseSalaryInsurance?: number; // حقوق پایه بیمه
  dailyWage?: number;
  isDailyWage?: boolean;
  contractDailyWageAmount?: number;
  taxShare?: number;
  childrenCount?: number;
  isMarried?: boolean;
  fixedAllowances?: number;
  firstName?: string;
  lastName?: string;
  fullName?: string;
  mobile?: string;
  role?: string;
  isActive: boolean;
  departureDate?: string; // تاریخ ترک کار (مثلاً 1405/04/15)
  departureReason?: string; // علت ترک کار (استعفا، پایان قرارداد، اخراج، توافقی، سایر)
  baseSalary?: number;
  insuranceHistory?: string | number;
  bankAccounts?: PersonnelBankAccount[];
  capabilities?: string[];
  attendanceCode?: string;
  postalCode?: string;
  jobAllowance?: number;
  isSubjectToEmployerPremium?: boolean;
  isSubjectToUnemploymentPremium?: boolean;
  isSubjectToWorkerPremium?: boolean;
  gender?: 'مرد' | 'زن';
  maritalStatus?: 'مجرد' | 'متاهل';
  childrenList?: PersonnelChild[];
  address?: string;
  emergencyMobile?: string;
  insuranceHistoryDays?: number;
  personnelCategoryId?: string;
  militaryStatus?: 'اتمام' | 'غیبت' | 'معافیت' | 'نامشخص' | '';
  hasNationalCardCopy?: boolean;
  hasBirthCertificatePagesCopy?: boolean;
  hasPhoto?: boolean;
  hasSocialSecurityRegistrationForm?: boolean;
  hasPromissoryNote?: boolean;
  hasHealthCard?: boolean;
  hasPreEmploymentExam?: boolean;
  promissoryNoteNumber?: string;
  promissoryNoteIssuerName?: string;
  promissoryNoteAmount?: number;
  hasSupplementaryInsurance?: boolean;
  supplementaryInsuranceDate?: string;
  supplementaryInsurancePremium?: number;
  contractStartDate?: string;
  contractEndDate?: string;
  contractDurationMonths?: number;
  contractBaseSalary?: number;
  contractDailySalary?: number;
  birthCertificateNumber?: string;
  dailySalaryInsurance?: number;
  shiftScheduleType?: 'rotating' | 'fixed';
  fixedShiftId?: string;
  insuranceSortOrder?: number; // ردیف نمایش اختصاصی در لیست بیمه تأمین اجتماعی
  samanSortOrder?: number; // ردیف نمایش اختصاصی در لیست حسابداری سامان
  personnel?: any; // Nested personnel object to save all fields
}

export interface PersonnelContract {
  id: string;
  employeeCode: string; // Dynamic reference to personnel
  periodId: string;
  contractStartDate: string;
  contractEndDate: string;
  contractDurationMonths: number;
  contractBaseSalary: number;
  contractDailySalary?: number;
  contractDailyWageAmount?: number;
  contractDailyInsuranceSalary?: number;
  contractBaseInsuranceSalary?: number;
  contractSeniorityBase?: number;
  calculatedWorkerPremium?: number; // سهم کارگر ۷٪
  calculatedEmployerPremium20?: number; // سهم کارفرما ۲۰٪
  calculatedUnemploymentPremium3?: number; // بیمه بیکاری ۳٪
  calculatedTotalEmployerPremium23?: number; // مجموع سهم کارفرما و بیکاری ۲۳٪
  role: string;
  positionId?: string; // ارجاع ساختاریافته به OrgPosition در همان دوره مالی (اختیاری جهت سازگاری با قراردادهای قدیمی)
  // Metadata & notes:
  notes?: string;
  createdAt?: string;

  // Personal fields captured at contract time (optional snapshot or loaded from profile):
  fullName?: string;
  nationalId?: string;
  fatherName?: string;
  birthDate?: string;
  postalCode?: string;
  address?: string;
  mobile?: string;
  insuranceCode?: string;
  militaryStatus?: string;
  promissoryNoteNumber?: string;
  promissoryNoteAmount?: number;
  jobAllowance?: number;
  hasAgreedMonthlyNet?: boolean; // آیا مبلغ توافقی فعال است؟
  agreedMonthlyNetAmount?: number; // مبلغ خالص پرداختی توافقی (ریال - ماهانه یا روزانه بسته به مبنا)
  agreedBasisDays?: 1 | 30 | 31; // مبنای توافق (۱ روزه با ضریب ۲۶ روز کارکرد، ۳۰ روزه یا ۳۱ روزه)
  contract?: any; // Nested contract object to save salary & wage info
  salaryBaseRateId?: string; // شناسه دوره ثوابت و نرخ پایه دستمزد متناظر قرارداد
  isActive?: boolean; // وضعیت فعال بودن قرارداد (همیشه آخرین قرارداد هر پرسنل فعال است)
}

export type OrgPositionCostType =
  | 'direct_production'    // تولیدی مستقیم
  | 'indirect_production'  // تولیدی غیرمستقیم / سرپرستی کارگاه
  | 'admin_sales';         // اداری، مالی و فروش

export interface OrgPosition {
  id: string;
  periodId: string;
  code?: string;                              // کد اختیاری سمت (مثلاً POS-101)
  title: string;                              // عنوان سمت (مثلاً «استادکار خشک‌کاری»)
  parentId?: string;                          // سمت مافوق جهت چیدمان درختی خودکار
  departmentId?: string;                      // ارجاع به Department
  productionSectionId?: string;               // ارجاع به ProductionSection (زیربخش تولید)
  costType: OrgPositionCostType;              // نوع شغل برای حسابداری و بهای تمام‌شده
  headcountCapacity: number;                  // ظرفیت مصوب نفرات (حداقل 1)
  jobSummary?: string;                        // شرح وظایف کوتاه جهت درج خودکار در قرارداد
  defaultResponsibilityAllowance?: number;    // حق مسئولیت/سرپرستی پیش‌فرض (اختیاری)
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}


export interface ShiftAssignment {
  id: string;
  periodId?: string; // Scoped to period
  year?: number; // Scoped to fiscal year
  month?: number; // Scoped to Jalali month (1-12)
  dayName: string; // 'شنبه' etc.
  shiftId: string;
  deptId: string; // This represents sectionId now
  employeeCode: string;
  isSubstitute?: boolean;
  substitutedEmployeeCode?: string;
  isOnLeave?: boolean;
  isSurplus?: boolean;
  date?: string;
  employeeId?: string;
}

export interface ProductionSection {
  id: string;
  periodId?: string;
  name: string;
  minStaff: number; // minimum staff requirement
  startTime?: string; // added start time for section
  endTime?: string;   // added end time for section
  canBeEmpty?: boolean;
  departmentCategoryId?: string; // assigned production department ID
}

export interface ShiftScheme {
  id: string;
  periodId?: string;
  name: string;
  isActive: boolean;
  productionSections?: ProductionSection[];
  shiftAssignments?: ShiftAssignment[];
  personnelCapabilities?: Record<string, string[]>; // employeeCode -> array of sectionIds
}

export interface PersonnelBankAccount {
  bankName: string;
  accountNo: string;
  shaba: string;
  cardNo: string;
}

export interface PayrollPeriod {
  id: string;
  periodId: string;
  title: string;
  dateRange: string;
  month?: number;
  year?: number;
  status?: 'ثبت شده' | 'پیش‌نویس' | 'بسته شده';
  registeredAt?: string;
  totalEmployees?: number;
  totalNetPayable?: number;
  totalInsurance?: number;
  totalCost?: number;
  attendancePerformanceSnapshot?: any[];
}

export interface PayrollItem {
  id: string;
  payrollPeriodId?: string;
  periodId: string;
  employeeCode: string;
  month?: number;
  year?: number;
  baseSalary?: number;
  housingAllowance?: number;
  foodAllowance?: number;
  childAllowance?: number;
  overtimeHoursAmount?: number;
  deductionsAmount?: number;
  employerInsurance23?: number;
  payableAmount: number;
  employerPensionShare?: number; // بیمه کارفرما سهم ۲۰ درصد
  employerUnemploymentShare?: number; // بیمه بیکاری سهم ۳ درصد
  totalPayrollCost?: number; // جمع کل حقوق و بیمه

  // Detailed calculation fields (ریز محاسبات حقوق و دستمزد)
  attendanceDaysWorked?: number;
  workDaysCount?: number;
  insuranceDaysCount?: number;
  dailyBaseSalary?: number;
  dailyInsuranceSalary?: number;
  workedHours?: number;
  workedHoursHM?: string;
  overtimeHours?: number;
  overtimeHoursHM?: string;
  overtimePay?: number;
  fridayWorkHours?: number;
  fridayWorkHoursHM?: string;
  fridayWorkPay?: number;
  holidayWorkHours?: number;
  holidayWorkHoursHM?: string;
  holidayWorkPay?: number;
  marriageAllowance?: number;
  seniorityBase?: number;
  jobAllowance?: number;
  monthlyEidi?: number;
  monthlyYearsBenefit?: number;
  grossSalary?: number;
  workerInsurance7?: number;
  payrollTax?: number;
  supplementaryInsurance?: number;
  delayFineDeduction?: number;
  normalManagementDeductionHours?: number;
  normalManagementDeductionMinutes?: number;
  normalManagementDeductionHM?: string;
  managementOtDeductionHours?: number;
  managementOtDeductionMinutes?: number;
  managementOtDeductionHM?: string;
  insurableBase?: number;
  insuranceMonthlyBaseSalary?: number;
  insuranceMonthlyBenefits?: number;
  taxableBase?: number;
  totalInsurance30?: number;
  isInsuranceOnly?: boolean; // صرفاً بیمه — بدون کارکرد و بدون اثر روی COGS
  insuranceReceivableFromEmployee?: number; // طلب شرکت از شخص بابت کل حق بیمه ۳۰٪
  extraInsuranceDays?: number; // تعداد روز بیمه مازاد بر روز کارکرد
  extraInsuranceDeduction?: number; // مابه‌التفاوت سهم بیمه کارفرما (۲۳٪) بابت روزهای مازاد که از پرسنل کسر می‌شود
  // Contract snapshot captured at payroll registration/lock time
  contractId?: string;
  contractStartDate?: string;
  contractEndDate?: string;
  contractRole?: string;
  salaryBaseRateId?: string;
}

export interface SalaryBaseRate {
  id: string;
  periodId: string; // Scoped period ID
  year: string; // "سال" (e.g. "1405", "1404")
  title?: string; // عنوان اختیاری دوره ثوابت (مثلاً «نیمه اول ۱۴۰۵»)
  startDate?: string; // تاریخ شروع اعتبار دوره به شمسی (YYYY/MM/DD)
  endDate?: string; // تاریخ پایان اعتبار دوره به شمسی (YYYY/MM/DD)
  dailyBaseSalary: number; // "حقوق پایه روزانه"
  hourlyBaseSalary?: number; // "پایه حقوق ساعتی"
  dailyInsuranceSalary: number; // "حقوق پایه روزانه بیمه"
  housingAllowance: number; // "حق مسکن"
  foodAllowance: number; // "کمک هزینه اقلام مصرفی (حق بن)"
  childAllowance: number; // "حق اولاد"
  baseYearsRate?: number; // منسوخ - برای سازگاری با بکاپ‌های قدیمی
  marriageAllowance: number; // "حق تاهل"
  taxableAmount: number; // "مبلغ مشمول مالیات"
  overtimeHourlyRate: number; // "مبلغ اضافه کاری ساعتی"
  fridayWorkHourlyRate?: number; // "حق جمعه کاری ساعتی (۴۰٪ حقوق پایه روزانه)"
  holidayWorkHourlyRate?: number; // "حق تعطیل کاری ساعتی"
  monthlyLeaveHours?: string; // "مرخصی ساعتی ماهانه" (فرمت HH:MM، پیش‌فرض 15:53)
}

export interface SeniorityRateRule {
  id: string;
  periodId?: string;
  seniorityYears: number; // سابقه (سال)
  dailyRate: number;      // مبلغ پایه سنوات روزانه
  fiscalYear: string;     // سال مالی
  startDate?: string;     // تاریخ شروع اعتبار به شمسی (YYYY/MM/DD)
  endDate?: string;       // تاریخ پایان اعتبار به شمسی (YYYY/MM/DD)
}

export interface PersonnelAllocation {
  id: string;
  periodId: string;
  employeeCode: string;
  departmentCategoryId: string; // Department / ProductCategory ID
  productionSectionId?: string; // زیربخش مستقل تولید (مثلاً «خشک‌کاری» زیرمجموعه «شیرینی»)
  sharePercent?: number;        // سهم درصدی (پیش‌فرض 100؛ برای پرسنل مشترک بین چند بخش)
  salaryShare?: number;         // Specific salary if specified, otherwise split evenly
  updatedAt?: string;
}

export interface PeriodOverhead {
  id: string;
  periodId: string;
  month?: number; // 1-12 ماه مالی
  year?: number; // سال مالی
  operational: number; // هزینه های عملیاتی
  distributionSales: number; // توزیع و فروش
  financial: number; // مالی
  administrative: number; // اداری
  returnsOfExpense: number; // برگشت از هزینه (که کسر می‌شود)
  transferredAccountingCogs?: number; // بهای تمام شده انتقالی از سیستم حسابداری (فیلد کنترل)
}

export interface SalesTransaction extends SepidarSourceMeta {
  id: string;
  periodId: string; // Scoped period ID
  invoiceNumber?: string; // شماره فاکتور
  customerName?: string; // نام مشتری
  customerCode?: string; // کد مشتری
  productCode: string; // کد کالا
  dateStr: string; // تاریخ
  productName: string; // نام کالا
  categoryName?: string; // گروه کالا
  qtySold: number; // تعداد فروش
  unitPrice: number; // فی
  discount: number; // تخفیف
  salesAmount: number; // مبلغ فروش
  time?: string; // زمان فروش (ساعت)
  hour: number; // ساعت (0-23)
  dayOfMonth: number; // روز ماه (1-31)
  weekday: string; // روز هفته
  productId?: string; // ID کالا متناظر در کاتالوگ
  categoryId?: string; // ID دسته محصول متناظر
  month?: number; // ماه مالی ۱ تا ۱۲
  year?: number; // سال مالی
  isReturn?: boolean; // آیا ردیف برگشت از فروش است
  posInvoiceId?: string; // شناسه فاکتور مرجع یکپارچه در pos_invoices
}

export interface UnitOfMeasurement {
  id: string;
  periodId?: string;
  name: string; // e.g. 'کیلوگرم', 'عدد', 'لیتر' or purchase unit 'کارتن', 'گونی'
  symbol?: string; // e.g. 'kg', 'pcs', 'L'
  description?: string;
  isActive?: boolean;
  unitType?: 'primary' | 'purchase' | 'package'; // پیش‌فرض 'primary' (واحد سنجش اصلی) | 'purchase' (واحد خرید کالا) | 'package' (نوع بسته‌بندی)
}

export interface PackagingType {
  id: string;
  periodId?: string;
  name: string; // e.g. 'سلفون', 'شیرینک', 'کارتن'
  code?: string; // e.g. 'PKG-01'
  tareWeightGrams?: number; // وزن ظروف/پوشش به گرم
  defaultQtyPerPackage?: number; // ظرفیت پیش‌فرض
  description?: string;
  isActive?: boolean;
}

export interface AppDatabase {
  periods: Period[];
  selectedPeriodId: string;
  itemCategories: ItemCategory[];
  items: Item[];
  suppliers: Supplier[];
  productCategories: ProductCategory[];
  departments?: Department[];
  products: Product[];
  salesPeriods: SalesPeriod[];
  productSales: ProductSale[];
  unitConversions: UnitConversion[];
  productFormulas: ProductFormula[];
  personnel: Personnel[];
  payrollPeriods: PayrollPeriod[];
  payrollItems: PayrollItem[];
  personnelAllocations: PersonnelAllocation[];
  periodOverheads: PeriodOverhead[];
  procurementOrders: ProcurementOrder[];
  stockCountAudits: StockCountAudit[];
  stockCounts: StockCount[];
  purchaseInvoices: PurchaseInvoice[];
  itemConversionAudits?: ItemConversionAuditRecord[];
  dailyProductionSegments?: DailyProductionSegment[];
  shiftAssignments?: ShiftAssignment[];
  productionSections?: ProductionSection[];
  shiftSchemes?: ShiftScheme[];
  roles?: import('./shared/rbac').UserRoleDefinition[];
  users: any[];
  currentUser: any | null;
  googleSheetsUrl: string;
  syncStatus: 'synced' | 'pending' | 'offline' | 'error';
  lastSyncTime: string;
  salesTransactions?: SalesTransaction[];
  warehouses?: Warehouse[];
  unitsOfMeasurement?: UnitOfMeasurement[];
  packagingTypes?: PackagingType[];
  salaryBaseRates?: SalaryBaseRate[];
  personnelCategories?: PersonnelCategory[];
  customBanks?: string[];
  personnelContracts?: PersonnelContract[];
  seniorityRateRules?: SeniorityRateRule[];
  insuredSalaryItems?: {
    id: string;
    periodId?: string;
    startDate?: string;
    endDate?: string;
    itemKey: string;
    itemName: string;
  }[];
  leaveBuyoutSalaryItems?: {
    id: string;
    periodId?: string;
    startDate?: string;
    endDate?: string;
    itemKey: string;
    itemName: string;
  }[];
  eidiSalaryItems?: {
    id: string;
    periodId?: string;
    startDate?: string;
    endDate?: string;
    itemKey: string;
    itemName: string;
  }[];
  severanceSalaryItems?: {
    id: string;
    periodId?: string;
    startDate?: string;
    endDate?: string;
    itemKey: string;
    itemName: string;
  }[];
  attendanceRecords?: AttendanceRecord[];
  monthlyWorkdaySettings?: MonthlyWorkdaySetting[];
  payrollSettings?: any[];
  payrollCalculationRules?: PayrollCalculationRules;
  officialHolidays?: OfficialHoliday[];
  contractTemplateText?: string;
  contractIntroText?: string;
  contractEmployerText?: string;
  contractLocationText?: string;
  contractHoursText?: string;
  contractRestText?: string;
  contractHolidayText?: string;
  contractPersonnelText?: string;
  taxExemptions?: {
    id: string;
    periodId?: string;
    fiscalYear: string;
    exemptionLimit: number;
  }[];
  taxBrackets?: {
    id: string;
    periodId?: string;
    fiscalYear: string;
    fromAmount: number;
    toAmount: number;
    taxRate: number;
  }[];
  taxableSalaryItems?: {
    id: string;
    periodId?: string;
    startDate?: string;
    endDate?: string;
    itemKey: string;
    itemName: string;
  }[];
  productionPlanningSettings?: any;
  productionPlanningSettingsByPeriod?: Record<string, ProductionPlanningSettings>;
  productionPlanningOrders?: any[];
  dailyDepartmentOrders?: DailyDepartmentOrder[];
  endOfDaySurplusRecords?: EndOfDaySurplusRecord[];
  wasteConversionStandards?: WasteConversionStandardRule[];
  customerProductionOrders?: CustomerProductionOrder[];
  customerOrderPurposes?: string[];
  dibalScales?: DibalScaleConfig[];
  dibalPLUs?: DibalPLUMapping[];
  dibalTickets?: DibalWeighingTicket[];
  barcodeSettings?: BarcodeSettings;
  barcodeSettingsByPeriod?: Record<string, BarcodeSettings>;
  payrollCalculationRulesByPeriod?: Record<string, PayrollCalculationRules>;
  personnelCapabilitiesByPeriod?: Record<string, Record<string, string[]>>;
  customers?: Customer[];
  customerCategories?: CustomerCategory[];
  bankAccounts?: BankAccount[];
  cashDrawers?: CashDrawer[];
  posTerminals?: PosTerminal[];
  cashiers?: Cashier[];
  chequeBooks?: ChequeBook[];
  chequeLeaves?: ChequeLeaf[];
  treasuryReceipts?: TreasuryReceipt[];
  treasuryPayments?: TreasuryPayment[];
  barterTransactions?: BarterTransaction[];
  counterpartySettlements?: CounterpartySettlement[];
  cashierShiftCloseouts?: CashierShiftCloseout[];
  personnelSettlements?: PersonnelSettlement[];
  personnelCapabilities?: Record<string, string[]>;
  attendanceDeviceConfig?: AttendanceDeviceConfig;
  sqlServerConfig?: SqlServerConfig;
  approvedMismatches?: string[];
  approvedMismatchesByPeriod?: Record<string, string[]>;
  payrollManualOverrides?: Record<string, {
    workDays?: Record<string, number>;
    insuranceDays?: Record<string, number>;
    normalMgmtDeductions?: Record<string, number>;
  }>;
  digitalMenu?: import('./shared/digitalMenu').DigitalMenuConfig;
  digitalMenuByPeriod?: Record<string, any>;
  contractTemplatesByPeriod?: Record<string, any>;
  // Org Chart & Positions — strictly isolated per fiscal period (periodId)
  orgPositions?: OrgPosition[];
  // Maintenance / CMMS (نت) — strictly isolated per fiscal period (periodId)
  maintenanceAssetCategories?: MaintenanceAssetCategory[];
  maintenanceAssets?: MaintenanceAsset[];
  maintenanceRequests?: MaintenanceRequest[];
  maintenanceWorkOrders?: MaintenanceWorkOrder[];
  maintenancePmPlans?: MaintenancePmPlan[];
  maintenanceSpareParts?: MaintenanceSparePart[];
  maintenancePartMovements?: MaintenancePartMovement[];
  maintenanceVendors?: MaintenanceVendor[];
  maintenancePurchaseRequests?: MaintenancePurchaseRequest[];
}

export interface SqlServerConfig {
  serverUrl?: string; // e.g. "http://localhost:5000/api" or "http://192.168.1.100:5000/api"
  apiKey?: string;
  autoSync?: boolean;
  lastSyncTime?: string;
  status?: 'disconnected' | 'connected' | 'error';
}

export type DatabaseSchema = AppDatabase;

export interface BarcodeProfile {
  id: string;
  name: string; // e.g. "ترازوی دیبال بخش قنادی (پیش‌کد ۲۰)"
  type: 'weighted' | 'count' | 'simple'; // وزنی، تعدادی، یا ساده
  symbology: 'EAN-13' | 'CODE-128' | 'EAN-128' | 'QR';
  prefix: string; // e.g. "20", "21", "22"
  itemCodeLength: number; // default 5 (digits)
  valueLength: number; // default 5 (digits) for weight (in grams) or quantity
  hasCheckDigit: boolean; // default true (1 digit at end)
  unitMultiplier?: number; // e.g. 1000 for grams to kg, or 1 for quantity
  description?: string;
  isDefault?: boolean;
  patternSample?: string; // e.g. "20CCCCWWWWWC"
}

export interface BarcodeSettings {
  defaultWeightedPrefix: string; // e.g. "20"
  defaultCountPrefix: string; // e.g. "22"
  defaultSimpleLength?: number;
  profiles: BarcodeProfile[];
  autoParseOnScan?: boolean;
  enableSoundOnScan?: boolean;
}

export interface MonthlyWorkdaySetting {
  id: string;
  periodId?: string;
  year: number;
  month: number;
  daysInMonth: number;
  fridaysCount: number;
  nonFridayHolidays: number;
  workingDaysCount: number;
  requiredWorkHours: number;
}

export interface PayrollCalculationRules {
  calculateEarlyOvertime: boolean;
  calculateLateOvertime: boolean;
  calculateHolidayWork: boolean;
  calculateFridayWork: boolean;
  calculateEntryDelayFine: boolean;
  delayFineRate: number; // e.g. 1 minute delay = X minutes fine
  deductClothesChangingTime: boolean;
  clothesChangingDuration: number; // in minutes
  deductDailyBreakTime?: boolean; // آیا ساعت استراحت روزانه کسر شود
  dailyBreakDurationMinutes?: number; // مدت ساعت استراحت روزانه (مثلا ۴۰ دقیقه)
  calculatePayrollTax?: boolean;
}

export interface OfficialHoliday {
  id: string;
  periodId?: string;
  year: number;
  date: string; // YYYY/MM/DD
}

export interface AttendanceRecord {
  id: string;
  periodId: string;
  year: number;
  month: number;
  attendanceCode: string;
  employeeId?: string; // matches Personnel.id
  date: string; // Jalali Date, e.g. "1402/05/12"
  shiftId?: string; // Assigned shift or production section ID for this day
  shiftName?: string; // Human-readable shift or section name for this day
  times: string[]; // clock times, e.g., ["07:30", "16:45"]
  statuses?: number[]; // clock types: 0 for entry, 1 for exit
  errors?: string[];
  isSystemCorrected?: boolean;
  originalTimes?: string[];
  originalStatuses?: number[];
  correctionReport?: {
    originalTime: string;
    originalType: string;
    addedTime: string;
    addedType: string;
    shiftTimes: string;
    discrepancy: string;
  };
}

export type ProcurementItemStatus = 'pending' | 'purchased' | 'received' | 'carried_over';

export interface ProcurementOrderItem {
  lineId?: string;
  rawMaterialId?: string;
  productId?: string;
  supplierId?: string; // تامین‌کننده اختصاصی این ردیف کالا
  qtyProposed: number;
  orderUnit?: string; // واحد سفارش انتخاب‌شده توسط کاربر (کیلو / کارتن / شل / سطل / بسته)
  orderWeightKg?: number; // کیلو سفارش واردشده توسط کاربر (اختیاری)
  estimatedCostPerUnit: number;
  totalEstimatedCost: number;
  lastPurchasePrice?: number;
  lastPurchasePriceSource?: 'invoice' | 'catalog';
  lastPurchaseDate?: string;
  itemStatus?: ProcurementItemStatus;
  isReceived?: boolean; // سازگاری با سفارش‌های قبلی (همگام با itemStatus === 'received')
  purchasedAt?: string;
  purchasedBy?: string;
  receivedQty?: number; // مقدار واقعی تحویل‌گرفته‌شده توسط پرسنل
  receivedBy?: string; // نام تحویل‌گیرنده
  receivedAt?: string; // تاریخ تایید دریافت
  receiptNotes?: string; // یادداشت تحویل یا علت مغایرت
  receivedConsumerPrice?: number; // قیمت مصرف‌کننده ثبت/تاییدشده هنگام تحویل کالا
  previousConsumerPrice?: number; // آخرین قیمت مصرف‌کننده پیش از این تحویل
  consumerPriceChanged?: boolean; // آیا قیمت مصرف‌کننده نسبت به آخرین قیمت فعال تغییر کرده است؟
  carriedOverFromOrderId?: string; // شناسه سفارش قبلی در صورت انتقال از جاماندگان
  carriedOverFromLineId?: string;
  carriedOverFromTitle?: string;
  carriedOverToOrderId?: string; // شناسه سفارش جدید در صورت انتقال به هفته بعد
  rowNotes?: string;
}

export interface ProcurementOrder {
  id: string;
  orderNo?: string;
  periodId: string;
  title?: string; // عنوان درخواست هفتگی (مثلاً سفارش هفته دوم اردیبهشت)
  requestedBy?: string; // نام پرسنل یا سرپرست درخواست‌کننده
  supplierId?: string; // اختیاری (برای سازگاری با سفارش‌های قبلی تک‌تامین‌کننده‌ای)
  orderDate: string;
  expectedDeliveryDate: string;
  items: ProcurementOrderItem[];
  totalBill: number;
  status: string;
  notes?: string;
  isActive?: boolean; // فعال یا غیرفعال (پس از پایان مهلت تحویل یا ثبت درخواست هفتگی جدید غیرفعال می‌شود)
  deactivatedAt?: string;
  deactivationReason?: 'new_order' | 'deadline_passed';
  reopenedAt?: string;
  reopenedBy?: string;
  createdAt?: string;
  updatedAt?: string;
}

export type CustomerProductionOrderStatus =
  | 'registered'
  | 'in_production'
  | 'ready'
  | 'delivered'
  | 'cancelled';

export interface CustomerProductionOrderItem {
  lineId: string;
  productId?: string; // شناسه محصول از کاتالوگ (در صورت انتخاب از لیست)
  productName: string; // عنوان محصول (از کاتالوگ یا ورود دستی سفارشی)
  productCategoryName?: string; // نوع محصول / دسته‌بندی
  departmentId: string; // شناسه دپارتمان تولید
  departmentName: string; // نام دپارتمان تولید
  quantity: number; // تعداد سفارش
  unit: string; // واحد (عدد، کیلو، سینی، جعبه، بسته)
  weightOrSize?: string; // وزن، سایز یا تعداد نفر (مثلاً ۲ کیلو / ۱۲ نفره)
  flavorOrFilling?: string; // طعم، فیلینگ، مغز یا حساسیت غذایی
  needsInscription: boolean; // آیا مشتری نیاز به نوشتن جمله خاص روی محصول دارد؟
  inscriptionText?: string; // متن دقیق جمله روی محصول
  inscriptionStyle?: string; // رنگ یا مدل نوشتار/تزئین اختیاری
  sampleImages: string[]; // تصاویر نمونه درخواستی مشتری (فشرده‌شده Base64 DataURL)
  estimatedUnitPrice: number; // قیمت واحد برآوردی (ریال)
  totalPrice: number; // جمع ردیف (ریال)
  itemStatus: CustomerProductionOrderStatus; // وضعیت تولید این ردیف در دپارتمان مربوطه
  itemNotes?: string; // توضیحات فنی کارگاه برای این ردیف
}

export interface CustomerProductionOrder {
  id: string;
  orderNumber: string; // کد پیگیری سفارش تولید (مثلاً PO-1405-001)
  periodId: string;
  customerId?: string; // شناسه مشتری در سیستم
  customerName: string;
  customerPhone: string;
  customerCategoryId?: string;
  customerCategoryName?: string;
  orderDate: string; // تاریخ ثبت شمسی
  deliveryDate: string; // تاریخ تحویل شمسی
  deliveryTime: string; // ساعت تحویل (مثلاً 17:30)
  deliveryType: 'pickup' | 'delivery'; // تحویل حضوری یا ارسال با پیک
  deliveryAddress?: string; // نشانی تحویل در صورت ارسال با پیک
  recipientName?: string; // نام تحویل‌گیرنده سفارش
  recipientPhone?: string; // تلفن همراه تحویل‌گیرنده سفارش
  orderPurpose?: string; // هدف از سفارش / مناسبت (اختیاری - جهت پیگیری و بازاریابی)
  deliveryFee?: number; // هزینه ارسال (قدیمی - اختیاری)
  items: CustomerProductionOrderItem[]; // ردیف‌های سفارش (هر ردیف با دپارتمان مجزا)
  totalAmount: number; // مبلغ کل سفارش (شامل هزینه ارسال)
  prepaymentAmount: number; // مبلغ پیش‌پرداخت (بیعانه)
  remainingAmount: number; // مانده قابل پرداخت هنگام تحویل
  prepaymentMethod?: 'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'composite';
  prepaymentLines?: TreasuryReceiptPaymentLine[]; // ردیف‌های تفکیکی پیش‌دریافت (پوز، نقد، حواله، چک)
  treasuryReceiptId?: string; // شناسه سند دریافت خزانه‌داری
  treasuryReceiptNo?: string; // شماره سند خزانه‌داری
  status: CustomerProductionOrderStatus; // وضعیت کلی سفارش
  notes?: string; // توضیحات کلی سفارش
  registeredBy?: string; // کاربر ثبت‌کننده
  createdAt: string;
  updatedAt: string;
}

export type { UserRoleDefinition } from './shared/rbac';
export type {
  DigitalMenuLanguage,
  DigitalMenuCurrencyMode,
  DigitalMenuUnavailableMode,
  DigitalMenuAppearance,
  DigitalMenuCategory,
  DigitalMenuCategorySetting,
  DigitalMenuProductSetting,
  DigitalMenuConfig,
  PublicMenuCategory,
  PublicMenuProduct,
  PublicDigitalMenuPayload,
} from './shared/digitalMenu';

export interface User {
  id: string;
  username: string;
  fullName: string;
  name?: string; // added to support name fallback
  role: string;
  permissions: string[];
  allowedBranches?: string[];
  password: string;
  is2FA: boolean;
  secretCode: string;
  isActive?: boolean;
}

export interface ProductionOven {
  id: string;
  name: string;
  type: 'گردان' | 'طبقه ای';
  trayCapacity: number; // For deck ovens
}

export interface ProductionTray {
  id: string;
  name: string;
  totalCount: number;
  traysPerRackTier: number;
}

export interface ProductTrayAssignment {
  productId: string;
  trayTypeId: string;
  qtyPerTray: number;
  prodTimePerUnit: number; // in minutes
  needsProofing: boolean;
  proofingTime: number; // in minutes
  steamRequired: boolean;
  alternatingShelves: boolean;
  coolingTimePerUnit: number; // in minutes
  packagingTimePerUnit: number; // in minutes
  bakingSettings: Record<string, { temp: number; time: number }>; // ovenId -> {temp, time}
  allowedOvens?: string[]; // list of ovenIds that are permitted for this product
  kneadingTime?: number; // in minutes (standard kneading time defined per product)
  hasKneading?: boolean;
  hasProduction?: boolean;
  hasProofing?: boolean;
  hasBaking?: boolean;
  hasCooling?: boolean;
  hasPackaging?: boolean;
}

export interface ProductionRackDefinition {
  id: string;
  rackNumber: string;
  name: string;
  tiersCount: number;
}

export interface ProductionPlanningSettings {
  periodId: string;
  startHour: string; // e.g. "06:00"
  endHour: string; // e.g. "24:00"
  prepTimeMinutes: number; // 15
  kneadingTimeMinutes: number; // 20
  totalRacks: number;
  tiersPerRack: number;
  proofingMaxRacks: number;
  ovens: ProductionOven[];
  trays: ProductionTray[];
  productAssignments: ProductTrayAssignment[];
  racks?: ProductionRackDefinition[];
}

export interface ProductionRackOrderItem {
  productId: string;
  qtyToProduce: number;
  traysNeeded: number;
  priority: number;
}

export interface ProductionPlanningOrder {
  id: string;
  periodId: string;
  rackNumber: string; // e.g. "1", "2"
  bakingTechnique: 'عادی' | '8-8';
  items: ProductionRackOrderItem[];
  postBakeNotes?: string;
  dateStr: string; // "1405/01/15"
  calculateKneadingTime?: boolean; // user response for different sections override
}

export type DailyProductionDeptStatus =
  | 'pending'       // در انتظار
  | 'in_production' // در حال تولید
  | 'completed'     // تکمیل‌شده
  | 'stopped';      // متوقف

export type DailyDepartmentOrderOverallStatus =
  | 'pending'
  | 'in_production'
  | 'completed'
  | 'stopped'
  | 'cancelled';

export interface DailyDepartmentOrderItem {
  lineId: string;
  productId: string;
  productName: string;
  productCode?: string;
  departmentId: string;
  departmentName: string;
  requiredQty: number;
  unit?: string;
  productionNotes?: string;
  /** ردیف ایجادشده صرفاً برای ثبت ضایعات برگشتی مازاد پایان روز (بدون سفارش تولید مجدد) */
  isReturnedSurplusLine?: boolean;
}

export interface DailyDepartmentReturnedWasteEntry {
  surplusRecordId: string;
  productId: string;
  productName: string;
  lineId?: string;
  qty: number;
  unit: string;
  recordedBy: string;
  approvedBy: string;
  approvedAt: string;
  note?: string;
}

export interface DailyDepartmentTrackingRecord {
  departmentId: string;
  departmentName: string;
  status: DailyProductionDeptStatus;
  producedQty: number;
  /** جمع کل ضایعات دپارتمان = ضایعات تولید کارگاه + ضایعات برگشتی مازاد پایان روز (بدون دوباره‌شماری) */
  wasteQty: number;
  /** ضایعات تولید کارگاه (ثبت‌شده در فرم تولید روزانه) */
  workshopWasteQty?: number;
  /** جمع ضایعات برگشتی مازاد پایان روز (محاسبه‌شده از returnedWasteEntries یکتا) */
  returnedWasteQty?: number;
  /** فهرست رکوردهای تأییدشده‌ی ضایعات برگشتی متصل‌شده به این دپارتمان (کلید یکتایی: surplusRecordId) */
  returnedWasteEntries?: DailyDepartmentReturnedWasteEntry[];
  itemProgress?: Record<string, { producedQty: number; wasteQty: number }>;
  notes?: string;
  stopReason?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface DailyDepartmentOrder {
  id: string;
  orderNumber: string; // e.g. DPO-14050115-01
  periodId: string;
  date: string; // Jalali YYYY/MM/DD
  items: DailyDepartmentOrderItem[];
  departmentTracking: Record<string, DailyDepartmentTrackingRecord>;
  status: DailyDepartmentOrderOverallStatus;
  notes?: string;
  cancelReason?: string;
  cancelledBy?: string;
  cancelledAt?: string;
  createdBy?: string;
  createdAt: string;
  updatedBy?: string;
  updatedAt: string;
}

export type EndOfDaySurplusStatus = 'pending_approval' | 'approved' | 'rejected';

export type EndOfDaySurplusBarcodeType = 'simple' | 'count' | 'weighted' | 'manual';

export interface EndOfDaySurplusPackBreakdownItem {
  /** تعداد عدد در هر بسته (مثلاً ۲ تایی، ۳ تایی، ۴ تایی) */
  packSize: number;
  /** تعداد بسته برگشتی از این نوع بسته‌بندی */
  packCount: number;
}

export interface EndOfDaySurplusRecord {
  id: string;
  periodId: string;
  branchId?: string;
  branchName?: string;
  /** تاریخ تولید اصلی / پایان روز قبل (YYYY/MM/DD شمسی) */
  productionDate: string;
  /** تاریخ ثبت مازاد (YYYY/MM/DD شمسی) */
  recordedDate: string;
  recordedAt: string; // ISO timestamp
  recordedBy: string;
  productId: string;
  productName: string; // اسنپ‌شات نام محصول در زمان ثبت
  productCode?: string;
  departmentId: string;
  departmentName: string;
  rawBarcode?: string;
  barcodeType: EndOfDaySurplusBarcodeType;
  /** مقدار استخراج‌شده از بارکد متغیر (گرم/کیلو یا تعداد درج‌شده روی لیبل) جهت شفافیت ممیزی */
  extractedBarcodeValue?: number;
  /** مقدار ثبت‌شده توسط پرسنل به واحد پایه محصول */
  recordedQty: number;
  unit: string;
  /** تفکیک بسته‌بندی تعدادی برگشتی (مثلاً ۳ بسته ۲تایی + ۲ بسته ۳تایی) */
  packBreakdown?: EndOfDaySurplusPackBreakdownItem[];
  notes?: string;
  status: EndOfDaySurplusStatus;
  /** مقدار نهایی تأییدشده توسط سرپرست */
  approvedQty?: number;
  /** توضیح یا علت اصلاح سرپرست */
  approvalNote?: string;
  approvedBy?: string;
  approvedAt?: string; // ISO timestamp
  approvedDateShamsi?: string;
  /** اطلاعات برگشت از تأیید در صورت بازگردانی توسط کاربر مجاز */
  revertedBy?: string;
  revertedAt?: string;
  /** پیوند یکتا به سفارش روزانه تولید جهت جلوگیری از ثبت تکراری و دوباره‌شماری */
  linkedDailyOrderId?: string;
  linkedDailyOrderNumber?: string;
  linkedDailyOrderLineId?: string;
  /** منبع ایجاد رکورد (مازاد پایان روز | برگشت از فروش | ضایعات اتفاقی حین تولید) */
  sourceType?: 'eod_surplus' | 'pos_return' | 'accidental_production_waste';
  sourceRefNo?: string;
  sourceInvoiceId?: string;
  /** بهای تمام‌شده محاسبه‌شده / بازمحاسبه‌شده در رکورد */
  unitCostRial?: number;
  totalCostRial?: number;
  costSource?: 'formula' | 'sale_price' | 'kardex' | 'manual';
  recalculatedAt?: string;
  /** دسته مستقل ۵گانه + ضایعات اتفاقی حین تولید (پیش‌فرض برای مازاد پایان روز: eod_surplus) */
  wasteSurplusCategory?:
    | 'eod_surplus'
    | 'return_to_production'
    | 'workshop_waste'
    | 'customer_return_waste'
    | 'production_shortage'
    | 'accidental_production_waste';
  /** نوع تعیین تکلیف ثبت‌شده در دفتر مازاد و ضایعات */
  wasteSurplusDisposition?:
    | 'restock_usable'
    | 'dispose_sellable_waste'
    | 'dispose_waste'
    | 'convert_to_product'
    | 'shortage_writeoff';
  /** وضعیت تعیین تکلیف */
  dispositionStatus?: 'pending_disposition' | 'disposed';
  /** شناسه و شماره سند ثبت‌شده در دفتر مازاد و ضایعات */
  dispositionEntryId?: string;
  dispositionDocNo?: string;
  disposedAt?: string;
  disposedBy?: string;
  /** اطلاعات برگشت سند در صورت اصلاح یا ابطال */
  dispositionReversedAt?: string;
  dispositionReversedBy?: string;
  dispositionReversalReason?: string;
}

export interface WasteConversionStandardRule {
  id: string;
  periodId?: string;
  sourceProductId: string;
  sourceProductCode?: string;
  sourceProductName: string;
  sourceUnit: string;
  /** true اگر واحد محصول وزنی (کیلوگرم/گرم) باشد؛ false اگر تعدادی (عدد/بسته/...) باشد */
  isWeightBased: boolean;
  /** وزن محصول مبدا (برای کالاهای وزنی، مثلاً 10 کیلوگرم) */
  sourceWeightKg?: number;
  /** وزن/مقدار خروجی پس از تبدیل (برای وزنی: وزن پس از تبدیل؛ برای تعدادی: وزن تبدیل به ازای هر ۱ واحد) */
  convertedWeightKg: number;
  /** ضریب تبدیل محاسبه‌شده (convertedWeightKg / sourceWeightKg یا convertedWeightKg) */
  conversionFactor: number;
  /** کالای مقصد پیش‌فرض برای ضایعات با قابلیت فروش (مثل آرد سوخاری یا ضایعات آرد و نان) */
  defaultTargetKind?: 'product' | 'item';
  defaultTargetId?: string;
  defaultTargetCode?: string;
  defaultTargetName?: string;
  defaultTargetUnit?: string;
  defaultTargetWarehouseId?: string;
  /** قوانین مجاز تعیین تکلیف جهت جلوگیری از خطای کاربر */
  allowDisposeUnsellable: boolean;
  allowDisposeSellable: boolean;
  allowConvertToProduct: boolean;
  allowRestockUsable?: boolean;
  notes?: string;
  updatedBy?: string;
  updatedAt?: string;
}

export interface DibalScaleConfig {
  id: string;
  periodId?: string;
  name: string; // e.g. "ترازوی دیبال بخش فروشگاه - Tower M-525"
  model: string; // e.g. "Dibal Tower M-525"
  scaleId: number; // e.g. 1
  departmentId: number; // e.g. 1
  connectionType: 'ethernet' | 'serial' | 'wifi'; // default 'ethernet'
  ipAddress: string; // e.g. "192.168.1.150"
  subnetMask: string; // e.g. "255.255.255.0"
  gateway: string; // e.g. "192.168.1.1"
  txPort: number; // e.g. 3000 (Transmitter Port)
  rxPort: number; // e.g. 3001 (Receiver Port)
  comPort?: string; // e.g. "COM1"
  baudRate?: number; // e.g. 9600
  parity?: 'none' | 'even' | 'odd';
  stopBits?: number;
  barcodePrefix: string; // e.g. "21"
  isOnline: boolean;
  lastSyncTime?: string;
  autoSyncReceipts?: boolean;
}

export interface AttendanceDeviceConfig {
  id: string;
  name: string; // e.g. "دستگاه حضور و غیاب XFace 60 N"
  model: string; // "XFace 60 N"
  platform: string; // "ZMM510"
  connectionType: 'tcp_ip' | 'udp' | 'local_bridge';
  ipAddress: string; // e.g. "192.168.1.201"
  port: number; // default 4370
  commKey: number; // default 0
  bridgeUrl?: string; // e.g. "http://localhost:5005"
  autoSync: boolean;
  syncIntervalMinutes?: number;
  lastSyncTime?: string;
  isOnline: boolean;
  firmwareVersion?: string;
  serialNumber?: string;
  faceCount?: number;
  userCount?: number;
  logCount?: number;
}

export interface DibalPLUMapping {
  id: string;
  periodId?: string;
  pluCode: number; // 1 to 9999
  productId?: string; // linked to db.products
  itemId?: string; // linked to db.items
  name: string;
  secondName?: string; // Dibal dual-line label description (خط دوم نام کالا)
  pricePerKg: number; // Price per Kg or price per Unit depending on itemType
  itemType?: 'weighted' | 'unit'; // 'weighted' (وزنی - 0) or 'unit' (تعدادی/غیروزنی - 1) according to Dibal protocol standard
  priceType?: 'variable' | 'fixed'; // 'variable' (متغیر) or 'fixed' (مقطوع)
  directKeyNumber?: number; // Key 1 to 70 on Dibal M-525 keypad (تداخل‌گیری کلید میانبر)
  departmentCode: number; // Dibal Department (1 to 99)
  sectionCode?: number; // Dibal Section / Family Group (1 to 99)
  tareWeight: number; // in grams (تار/وزن ظرف)
  expiryDays: number; // Expiry days offset
  packOffsetDays?: number; // Packing date offset (روزهای تاریخ بسته‌بندی)
  vatRate?: number; // VAT percentage (نرخ مالیات ارزش افزوده)
  promoPrice?: number; // Special offer price (قیمت ویژه/تخفیف)
  ingredientsText?: string; // Ingredients text (متن ترکیبات و ارزش غذایی)
  barcodeFormat: string; // e.g. "21PPPWWWWWC"
  barcodeType?: 'EAN-13' | 'EAN-128' | 'CODE-128' | 'GS1-Databar';
  lastSentAt?: string;
  status: 'synced' | 'pending' | 'failed';
}

export interface DibalWeighingTicket {
  id: string;
  periodId?: string;
  scaleId: number;
  ticketNumber: number;
  date: string; // "1405/01/15"
  time: string; // "14:25:30"
  pluCode: number;
  itemName: string;
  itemType?: 'weighted' | 'unit'; // 'weighted' (وزنی) or 'unit' (تعدادی/غیروزنی)
  quantity?: number; // Quantity for unit items (e.g. 1, 2, 5 pieces) or 1 for weighted
  netWeightKg: number; // 0 for unit items or actual weight in kg
  unitPrice: number;
  totalPrice: number;
  status: 'raw' | 'converted_to_sale';
}

// ==========================================
// TREASURY, CASH & BANK MANAGEMENT (وجوه نقد و بانک)
// ==========================================

export interface BankAccount extends SepidarSourceMeta {
  id: string;
  periodId?: string;
  bankName: string; // نام بانک (e.g. ملی, ملت, صادرات, سامان, پاسارگاد, تجارت, سپه, رسالت, کشاورزی)
  branchName: string; // نام شعبه
  branchCode?: string; // کد شعبه
  accountNo: string; // شماره حساب
  shaba: string; // شماره شبا IR...
  cardNo?: string; // شماره کارت ۱۶ رقمی
  accountType: 'جاری' | 'پس‌انداز' | 'قرض‌الحسنه' | 'کوتاه‌مدت'; // نوع حساب
  accountHolder: string; // نام صاحب حساب
  initialBalance: number; // موجودی اولیه به ریال
  currentBalance?: number; // موجودی جاری محاسبه شده
  accountingCode?: string; // کد معین یا تفصیلی حسابداری
  posTerminalIds?: string[]; // شناسه‌های کارتخوان‌های متصل
  isActive: boolean;
  notes?: string;
  createdAt?: string;
}

export interface CashDrawer extends SepidarSourceMeta {
  id: string;
  periodId?: string;
  code: string; // e.g. CSH-01
  name: string; // نام صندوق (e.g. صندوق مرکزی فروشگاه, صندوق کافه, تنخواه‌گردان)
  location: string; // بخش یا محل استقرار (فروشگاه, سالن تولید, حسابداری, انبار)
  cashierId?: string; // صندوق‌دار مسئول پیش‌فرض
  initialBalance: number; // موجودی نقدی اولیه به ریال
  currentBalance?: number; // موجودی نقدی جاری محاسبه شده
  maxLimit?: number; // سقف مجاز نگهداری نقدینگی
  accountingCode?: string; // کد حسابداری
  isActive: boolean;
  notes?: string;
  createdAt?: string;
}

export interface PosTerminal extends SepidarSourceMeta {
  id: string;
  periodId?: string;
  terminalId: string; // کد پایانه (۸ رقمی)
  merchantId: string; // کد پذیرنده (۱۲-۱۵ رقمی)
  model: string; // مدل دستگاه (e.g. PAX S90, PAX D210, Newland, کارتخوان بیسیم)
  pspName: string; // شرکت پرداخت (به‌پرداخت ملت, آسان پرداخت, سداد, ایران کیش, سامان کیش, پاسارگاد, پرداخت نوین)
  bankAccountId: string; // حساب بانکی متصل (شناسه از BankAccount)
  cashDrawerId?: string; // صندوق فیزیکی متناظر
  serialNo?: string; // شماره سریال دستگاه
  connectionType: 'LAN' | 'WiFi' | 'GPRS' | 'USB'; // نوع اتصال
  ipAddress?: string; // آدرس آی‌پی کارتخوان در شبکه محلی جهت ارسال خودکار مبلغ (PC-POS LAN) e.g. 192.168.1.150
  port?: number | string; // پورت ارتباطی کارتخوان (e.g. 1024, 8080, 8888)
  protocol?: string; // پروتکل ارسال به پوز (e.g. PC-POS LAN, Web API, سداد LAN, به پرداخت LAN)
  feePercent?: number; // درصد یا کارمزد تراکنش
  isActive: boolean;
  notes?: string;
  createdAt?: string;
}

export interface Cashier {
  id: string;
  periodId?: string;
  code: string; // کد صندوق‌دار e.g. CSHR-101
  personnelId?: string; // شناسه پرسنل مرتبط در ماژول پرسنل
  employeeCode?: string; // کد پرسنلی مرتبط
  fullName: string; // نام و نام خانوادگی
  nationalId?: string; // کد ملی
  phone: string; // شماره تماس
  defaultCashDrawerId?: string; // صندوق پیش‌فرض
  shiftType?: 'صبح' | 'عصر' | 'شب' | 'گردشی'; // شیفت کاری
  maxDiscountPercent?: number; // حداکثر سقف تخفیف مجاز
  permissions?: string[]; // اختیارات (ثبت دریافت نقدی, کارتخوان, مرجوعی, لغو فاکتور, بستن شیفت)
  pinCode?: string; // کد دسترسی / PIN
  isActive: boolean;
  startDate?: string; // تاریخ شروع به کار
  notes?: string;
  createdAt?: string;
}

export interface ChequeBook {
  id: string;
  periodId?: string;
  bankAccountId: string; // حساب بانکی متصل
  series: string; // سری دسته چک e.g. "الف/1405"
  sayadPrefix?: string; // پیشوند یا شناسه صیادی دسته چک
  startNumber: number; // شماره برگه شروع e.g. 1001
  endNumber: number; // شماره برگه پایان e.g. 1025 or 1050
  totalLeaves: number; // تعداد کل برگه‌ها e.g. 25, 50, 100
  receivedDate: string; // تاریخ تحویل از بانک (شمسی)
  description?: string;
  status: 'active' | 'finished' | 'cancelled'; // وضعیت: فعال / تمام شده / باطل شده
  createdAt?: string;
}

export interface ChequeLeaf {
  id: string;
  periodId?: string;
  chequeBookId: string;
  bankAccountId: string;
  leafNumber: number; // شماره سریال برگه چک e.g. 1001
  sayadNo: string; // شناسه ۱۶ رقمی صیاد
  status: 'blank' | 'issued' | 'cleared' | 'bounced' | 'cancelled'; // سفید / صادر شده / پاس شده / برگشت خورده / ابطال شده
  paymentId?: string; // شناسه سند پرداخت مرتبط
  paymentNo?: string; // شماره سند پرداخت
  payeeName?: string; // در وجه
  beneficiaryType?: 'supplier' | 'personnel' | 'expense' | 'shareholder' | 'other';
  beneficiaryId?: string;
  amount?: number; // مبلغ به ریال
  issueDate?: string; // تاریخ صدور (شمسی)
  dueDate?: string; // تاریخ سررسید (شمسی)
  clearedDate?: string; // تاریخ وصول / پاس شدن
  bouncedDate?: string; // تاریخ برگشت
  bouncedReason?: string; // علت برگشت
  cancellationReason?: string; // علت ابطال
  notes?: string;
  registeredBy?: string;
  createdAt?: string;
}

export interface TreasuryReceiptChequeDetails {
  chequeNo: string; // شماره سریال چک
  sayadNo: string; // شماره صیادی ۱۶ رقمی
  dueDate: string; // تاریخ سررسید
  bankName: string; // نام بانک صادرکننده
  drawerName: string; // نام صاحب حساب / صادرکننده چک
  branchName?: string;
  isGuaranteed?: boolean; // چک تضمینی / عادی
  status: 'pending' | 'cleared' | 'bounced' | 'returned'; // وضعیت چک
}

export interface TreasuryReceiptPaymentLine {
  id: string;
  method: 'cash' | 'pos' | 'bank_transfer' | 'cheque';
  amount: number; // مبلغ ردیف به ریال
  cashDrawerId?: string; // صندوق در حالت نقدی
  posTerminalId?: string; // کارتخوان در حالت POS
  posTrackingNo?: string; // شماره پیگیری / RRN
  bankAccountId?: string; // حساب بانکی در حالت حواله یا POS
  bankTransferRef?: string; // شماره رهگیری حواله بانکی
  chequeDetails?: TreasuryReceiptChequeDetails;
  description?: string;
}

export interface TreasuryReceipt extends SepidarSourceMeta {
  id: string;
  periodId: string;
  receiptNo: string; // شماره سند دریافت e.g. REC-140501-001
  date: string; // Jalali Date e.g. "1405/01/15"
  time: string; // "14:30"
  counterpartyType: 'customer' | 'supplier' | 'personnel' | 'shareholder' | 'other'; // نوع طرف حساب
  counterpartyId?: string; // شناسه مشتری یا شخص
  counterpartyName: string; // نام طرف حساب
  paymentMethod: 'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'composite'; // روش پرداخت (یا ترکیبی چندکاناله مشابه سپیدار)
  paymentLines?: TreasuryReceiptPaymentLine[]; // اقلام تفکیکی دریافت ترکیبی (نقد + چند کارتخوان + حواله + چک)
  amount: number; // مبلغ کل دریافت به ریال (جمع اقلام در حالت ترکیبی)
  cashDrawerId?: string; // شناسه صندوق در صورت نقدی
  posTerminalId?: string; // شناسه کارتخوان
  posTrackingNo?: string; // شماره پیگیری / مرجع تراکنش RRN
  bankAccountId?: string; // شناسه حساب بانکی در صورت حواله/پوز
  bankTransferRef?: string; // شماره رهگیری فیش یا حواله
  chequeDetails?: TreasuryReceiptChequeDetails;
  linkedInvoiceNo?: string; // شماره فاکتور فروش مرتبط (در صورت وجود)
  linkedAccountingVoucherId?: string; // شناسه سند حسابداری صادرشده مستقیم (مانند صندوق فروش سریع — جلوگیری از دوباره‌ثبت در پل حسابداری)
  category?: string; // بابت (تسویه فاکتور, پیش‌دریافت, واریز متفرقه, افزایش سرمایه)
  description: string; // شرح سند
  cashierId?: string; // صندوق‌دار ثبت‌کننده
  registeredBy?: string; // کاربر ثبت‌کننده
  status: 'confirmed' | 'draft' | 'pending' | 'cancelled'; // وضعیت سند
  createdAt?: string;
}

export interface TreasuryPayment extends SepidarSourceMeta {
  id: string;
  periodId: string;
  paymentNo: string; // شماره سند پرداخت e.g. PAY-140501-001
  date: string; // Jalali Date
  time?: string; // "16:15"
  beneficiaryType: 'supplier' | 'expense' | 'personnel' | 'customer' | 'shareholder' | 'other'; // نوع دریافت‌کننده
  beneficiaryId?: string; // شناسه تامین‌کننده، پرسنل یا هزینه
  beneficiaryName: string; // نام دریافت‌کننده
  paymentMethod: 'cash' | 'bank_transfer' | 'cheque' | 'pos'; // روش پرداخت
  amount: number; // مبلغ به ریال
  cashDrawerId?: string; // شناسه صندوق مبدا در صورت نقدی
  bankAccountId?: string; // شناسه حساب بانکی مبدا در صورت حواله
  bankTransferRef?: string; // شماره پیگیری ساتنا/پایا/کارت‌به‌کارت
  chequeDetails?: {
    chequeNo: string;
    sayadNo: string;
    dueDate: string;
    bankName: string;
    payeeName: string;
    chequeBookId?: string;
    leafNumber?: number;
    chequeLeafId?: string;
    status: 'issued' | 'cleared' | 'cancelled' | 'pending';
  };
  linkedInvoiceNo?: string; // شماره فاکتور خرید مرتبط
  expenseCategoryId?: string; // کد سرفصل هزینه
  category?: string; // بابت (تسویه فاکتور خرید, مخارج جاری, مساعده پرسنل, خرید نقدی کالا)
  description: string; // شرح پرداخت
  cashierId?: string;
  registeredBy?: string;
  status: 'confirmed' | 'draft' | 'cancelled' | 'pending';
  createdAt?: string;
}

export interface BarterTransaction {
  id: string;
  periodId: string;
  barterNo: string; // شماره سند تهاتر e.g. BTR-1405-001
  date: string; // تاریخ شمسی
  partyAType: 'customer' | 'supplier' | 'other'; // نوع طرف اول
  partyAId?: string; // شناسه طرف اول
  partyAName: string; // نام طرف اول
  partyBType: 'customer' | 'supplier' | 'other'; // نوع طرف دوم
  partyBId?: string; // شناسه طرف دوم
  partyBName: string; // نام طرف دوم
  amount: number; // مبلغ کل تهاتر شده به ریال
  itemsDescription: string; // شرح کالاها یا خدمات مورد تهاتر
  settlementDiffAmount?: number; // مبلغ مابه‌التفاوت
  settlementDiffMethod?: 'cash' | 'bank_transfer' | 'cheque' | 'on_account'; // نحوه تسویه مابه‌التفاوت
  contractNo?: string; // شماره قرارداد یا توافق‌نامه
  description: string; // شرح و توضیحات تکمیلی
  registeredBy?: string;
  status: 'completed' | 'pending' | 'in_progress' | 'cancelled';
  createdAt?: string;
}

export interface CounterpartySettlement extends SepidarSourceMeta {
  id: string;
  periodId: string;
  settlementNo: string; // شماره سند تسویه e.g. SET-140501-001
  date: string; // تاریخ شمسی
  partyType: 'customer' | 'supplier'; // طرف حساب: مشتری یا تامین‌کننده
  partyId: string; // شناسه مشتری یا تامین‌کننده
  partyName: string; // نام طرف حساب
  totalSettledAmount: number; // کل مبلغ تسویه شده
  discountAmount?: number; // تخفیف خوش‌حسابی یا نقدی
  cashAmount?: number; // بخش نقدی
  cashDrawerId?: string;
  posAmount?: number; // بخش کارتخوان
  posTerminalId?: string;
  posRef?: string;
  bankTransferAmount?: number; // بخش حواله بانکی
  bankAccountId?: string;
  bankTransferRef?: string;
  chequeAmount?: number; // بخش چک صیادی
  chequeSayadNo?: string;
  chequeDueDate?: string;
  barterAmount?: number; // بخش تهاتر
  allocatedInvoices?: {
    invoiceNo: string;
    invoiceDate: string;
    invoiceTotal: number;
    settledHere: number;
  }[]; // لیست فاکتورهای تسویه شده در این سند
  notes?: string;
  registeredBy?: string;
  status: 'completed' | 'draft' | 'cancelled';
  createdAt?: string;
}

export interface CashierShiftCloseout {
  id: string;
  periodId: string;
  closeoutNo: string; // شماره سند بستن حساب e.g. CLS-140501-001
  date: string; // تاریخ شمسی
  shift?: 'morning' | 'evening' | 'night' | 'full_day';
  shiftStartTime?: string; // ساعت شروع شیفت
  shiftEndTime?: string; // ساعت اتمام شیفت
  cashierId: string; // شناسه صندوق‌دار
  cashierName: string; // نام صندوق‌دار
  cashDrawerId: string; // شناسه صندوق
  cashDrawerName?: string; // نام صندوق
  openingCashBalance?: number; // موجودی نقدی اول وقت
  openingBalance?: number;
  systemCashReceipts?: number;
  totalCashSales?: number;
  totalCashReceipts?: number;
  totalCashPayments?: number;
  systemPosReceipts?: number;
  totalPosReceipts?: number;
  posTransactionsCount?: number;
  systemCashPayments?: number;
  systemExpectedCash?: number;
  expectedCash?: number;
  physicalCountedCash?: number;
  actualCashCount?: number;
  cashDiscrepancy?: number;
  cashDifference?: number;
  posCountedReceipts?: number;
  posDiscrepancy?: number;
  handoverToVaultAmount?: number;
  transferredToSafe?: number;
  transferredToBank?: number;
  bankAccountId?: string;
  retainedForNextShift?: number;
  denominationsBreakdown?: Record<string, number>;
  supervisorName?: string;
  supervisorNotes?: string;
  cashierNotes?: string;
  discrepancyReason?: string;
  notes?: string;
  status: 'closed' | 'approved' | 'disputed' | 'open' | 'discrepancy';
  closedAt?: string;
  approvedBy?: string;
  createdAt?: string;
}

export type SettlementReason = 'contract_end' | 'dismissal' | 'resignation' | 'abandonment'; // اتمام قرارداد | اخراج | استعفا | ترک کار بدون استعفا
export type SettlementType = 'with_departure' | 'without_departure'; // تسویه حساب کامل به همراه ترک کار | تسویه حساب قرارداد بدون ترک کار

export interface SettlementMonthlyDetail {
  monthIndex: number; // 1, 2, ...
  year: number; // e.g. 1403
  month: number; // 1..12
  monthName: string; // فروردین, اردیبهشت, ...
  totalDaysInMonth: number; // 31, 30, 29
  workedDays: number; // مدت کارکرد آن ماه (روز)
  overtimeHours: number; // ساعت اضافه کاری
  holidayWorkHours: number; // ساعت تعطیل کاری
  fridayWorkHours: number; // ساعت جمعه کاری
  usedLeaveDays: number; // مرخصی استفاده شده ماه (روز)
  usedLeaveHours?: number; // مرخصی استفاده شده ماه (ساعت)
  usedLeaveMinutes?: number; // مرخصی استفاده شده ماه (دقیقه)
  
  // Salary Items
  dailyBaseSalary: number; // مزد روزانه
  baseSalary: number; // حقوق پایه ماه
  foodAllowance: number; // حق بن (کمک هزینه اقلام مصرفی) - ماه‌های ۳۱ روزه همان ۳۰ روزه است
  housingAllowance: number; // حق مسکن - ماه‌های ۳۱ روزه همان ۳۰ روزه است
  childAllowance: number; // حق اولاد
  marriageAllowance: number; // حق تاهل
  overtimeHourlyRate?: number; // نرخ ساعت اضافه کاری (از قوانین و ثوابت متناظر سال قرارداد)
  overtimeAmount: number; // حق اضافه کاری
  holidayHourlyRate?: number; // نرخ ساعت تعطیل کاری
  holidayWorkAmount: number; // حق تعطیل کاری
  fridayHourlyRate?: number; // نرخ ساعت جمعه‌کاری
  fridayWorkAmount: number; // حق جمعه کاری
  seniorityBase?: number; // پایه سنوات ماه
  monthlyEidi?: number; // عیدی ماهانه درج‌شده در لیست حقوق
  monthlyYearsBenefit?: number; // سنوات ماهانه درج‌شده در لیست حقوق
  jobAllowance?: number; // حق شغل / مسئولیت ماهانه
  grossSalary: number; // جمع ناخالص حقوق و مزایای ماه
  insurableGross?: number; // مبلغ مشمول کسر بیمه ماه
  workerInsuranceShare: number; // حق بیمه سهم کارگر (۷ درصد)
  payrollTax?: number; // مالیات حقوق ماه
  supplementaryInsurance?: number; // بیمه تکمیلی ماه
  deductionsAmount?: number; // جمع کل کسورات ماه
  netSalaryPayable: number; // مبلغ حقوق قابل پرداخت ماه
  syncedFromPayroll?: boolean; // آیا این ماه از اطلاعات حقوق و دستمزد تکمیل شده است
  payrollSourceType?: 'locked_payroll' | 'live_attendance' | 'manual_contract' | 'unregistered_payroll'; // منبع محاسبه ماه
  payrollItemPayable?: number; // مبلغ خالص فیش حقوق ثبت‌شده در سیستم حقوق و دستمزد
  payrollLeaveRemainingMinutes?: number; // مانده مرخصی تجمعی تا پایان این ماه (دقیقه) طبق سیستم حقوق و حضور غیاب
  alreadySettledInPrior?: boolean; // آیا این ماه قبلاً در سند تسویه حساب بدون ترک کار تسویه شده است
  priorSettlementNo?: string; // شماره سند تسویه بدون ترک کار قبلی
}

export interface PersonnelSettlement {
  id: string;
  periodId: string;
  settlementNo: string; // شماره سند تسویه (e.g. SET-1403-001)
  employeeCode: string;
  contractId?: string; // شناسه قرارداد متناظر
  settlementType?: SettlementType; // نوع تسویه: با ترک کار | قرارداد بدون ترک کار
  reason: SettlementReason; // علت تسویه: اتمام قرارداد | اخراج | استعفا | ترک کار بدون استعفا
  
  // تاریخ‌های تسویه
  startDate: string; // تاریخ شروع کارکرد/قرارداد
  endDate: string; // تاریخ اتمام قرارداد یا تاریخ قطع همکاری
  settlementDate: string; // تاریخ تنظیم سند تسویه حساب
  
  // مدت کارکرد
  totalPeriodDays: number; // کل روزهای تقویمی دوره
  totalWorkedDays: number; // مجموع روزهای کارکرد واقعی
  
  // جزییات ماه به ماه
  monthlyDetails: SettlementMonthlyDetail[];
  
  // جمع اقلام ماهانه حقوق
  totalBaseSalaries: number;
  totalFoodAllowances: number;
  totalHousingAllowances: number;
  totalChildAllowances: number;
  totalMarriageAllowances: number;
  totalOvertimeAmounts: number;
  totalHolidayWorkAmounts: number;
  totalFridayWorkAmounts: number;
  totalInsurableGross?: number; // جمع کل مبلغ ناخالص مشمول بیمه
  totalGrossSalaries: number; // جمع کل ناخالص حقوق ماه‌ها
  totalWorkerInsurance: number; // جمع کل بیمه سهم کارگر ماه‌ها
  totalNetSalaries: number; // جمع خالص حقوق ماه‌ها
  
  // محاسبات پایان کار (عیدی، سنوات، مانده مرخصی)
  dailySalaryForCalculation: number; // مبنای آخرین مزد روزانه
  monthlyBaseSalaryForCalculation: number; // حقوق پایه ماهانه مبنا (مزد روزانه * ۳۰)
  
  // حق سنوات (پاداش پایان خدمت)
  severanceDays: number; // روزهای مبنای سنوات
  severanceAmount: number; // مبلغ سنوات بر اساس مدت کارکرد و قانون کار
  
  // عیدی و پاداش
  bonusDays: number; // روزهای مبنای عیدی
  bonusAmount: number; // مبلغ عیدی و پاداش بر اساس مدت کارکرد و قانون کار
  
  // مرخصی استحقاقی و مانده مرخصی
  totalEntitledLeaveDays: number; // سهم مرخصی پرسنل بر اساس مدت کارکرد (۲.۵ روز در ماه)
  totalEntitledLeaveHours?: number; // سهم مرخصی پرسنل بر اساس ساعت (۲۰ ساعت در ماه)
  totalUsedLeaveDays: number; // مجموع مرخصی‌های استفاده شده طی دوره (روز)
  totalUsedLeaveHours?: number; // مجموع مرخصی‌های استفاده شده طی دوره (ساعت)
  unusedLeaveDays: number; // مانده مرخصی استفاده نشده (روز)
  unusedLeaveHours?: number; // مانده مرخصی استفاده نشده (ساعت)
  unusedLeaveAmount: number; // مبلغ بازخرید مانده مرخصی (مانده ساعت * نرخ ساعتی مزد مبنا)

  // طلب حساب از قبل (مانده طلب پرسنل مربوط به سال قبل)
  previousYearReceivableAmount?: number; // مبلغ طلب حساب از قبل (ریال)
  previousYearReceivableDescription?: string; // شرح و بابت طلب حساب از قبل
  
  // جمع کل مطالبات ناخالص
  totalGrossPayable: number; // جمع کل مطالبات (حقوق ماه‌ها + سنوات + عیدی + مانده مرخصی + طلب از قبل)
  
  // کسورات
  personnelPurchasesAmount: number; // خرید طی دوره پرسنل
  otherDeductionsAmount: number; // میزان سایر کسورات
  otherDeductionsDescription?: string; // توضیحات علت کسورات
  totalDeductions: number; // مجموع کسورات (خرید دوره + سایر کسورات)
  
  // مبالغ پرداختی توسط کارفرما
  employerPaidAmount: number; // مبلغ پرداخت شده توسط کارفرما (مساعده / حقوق‌های قبلی)
  
  // مانده حساب نهایی و مبلغ قابل پرداخت
  finalNetPayable: number; // مبلغ قابل پرداخت نهایی تسویه حساب
  
  // وضعیت و فراداده
  status: 'draft' | 'finalized' | 'paid'; // پیش‌نویس | قطعی | پرداخت شده
  notes?: string;
  payrollSyncedAt?: string; // زمان آخرین همگام‌سازی خودکار با حقوق و دستمزد
  registeredBy?: string;
  createdAt: string;
  updatedAt?: string;
}

// ============================================================================
// Maintenance & CMMS Module (تعمیرات و نگهداری / نت)
// All records strictly carry periodId for full fiscal period isolation.
// ============================================================================

export type MaintenanceCriticality = 'A' | 'B' | 'C'; // A: بحرانی، B: مهم، C: عادی

export type MaintenanceAssetStatus =
  | 'healthy' // سالم
  | 'needs_check' // نیازمند بررسی
  | 'in_repair' // در حال تعمیر
  | 'out_of_service'; // از کار افتاده

export type MaintenanceUrgency =
  | 'critical' // بحرانی (توقف تولید/فروش)
  | 'urgent' // فوری
  | 'normal'; // معمولی

export type MaintenanceRequestStatus =
  | 'new' // ثبت‌شده
  | 'converted' // تبدیل به دستور کار
  | 'resolved' // برطرف‌شده
  | 'rejected'; // رد شده

export type MaintenanceWorkOrderSource =
  | 'breakdown' // خرابی
  | 'pm' // نگهداری پیشگیرانه (PM)
  | 'inspection'; // بازدید / بهسازی

export type MaintenanceWorkOrderStatus =
  | 'open' // ثبت‌شده
  | 'reviewing' // در حال بررسی
  | 'waiting_parts' // منتظر قطعه
  | 'in_progress' // در حال انجام
  | 'awaiting_approval' // در انتظار تأیید بخش
  | 'closed' // بسته‌شده
  | 'cancelled'; // لغوشده

export type MaintenancePmCadence =
  | 'daily'
  | 'weekly'
  | 'monthly'
  | 'quarterly'
  | 'yearly';

export interface MaintenanceAssetCategory {
  id: string;
  periodId: string;
  code: string;
  name: string;
  description?: string;
  isActive?: boolean;
  createdAt?: string;
}

export interface MaintenanceAsset {
  id: string;
  periodId: string;
  assetCode: string; // کد یکتای اموال
  name: string;
  categoryId?: string;
  departmentId?: string; // متصل به Departments
  model?: string;
  serialNumber?: string;
  purchaseDate?: string; // Jalali YYYY/MM/DD
  warrantyEndDate?: string; // Jalali YYYY/MM/DD
  vendorId?: string; // تأمین‌کننده / نمایندگی
  vendorName?: string;
  criticality: MaintenanceCriticality;
  status: MaintenanceAssetStatus;
  locationNote?: string;
  imageUrl?: string;
  manualUrl?: string;
  qrPayload?: string; // پایدار برای اسکن سریع پس از انتقال به دوره جدید
  notes?: string;
  isActive?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface MaintenanceRequest {
  id: string;
  periodId: string;
  requestNumber?: string;
  assetId: string;
  departmentId?: string;
  description: string;
  photoUrl?: string;
  urgency: MaintenanceUrgency;
  downtimeStart?: string; // ISO or Jalali datetime string (e.g. 1404/01/15 08:30)
  reportedBy?: string;
  reportedByUserId?: string;
  reportedAt: string;
  status: MaintenanceRequestStatus;
  workOrderId?: string;
  warrantyWarningAccepted?: boolean;
  supervisorNote?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface MaintenanceWorkOrderPartLine {
  id: string;
  sparePartId: string;
  partCode?: string;
  partName: string;
  unit?: string;
  quantity: number;
  unitCost: number;
  totalCost: number;
  movementId?: string;
}

export interface MaintenanceWorkOrderChecklistItem {
  id: string;
  title: string;
  checked: boolean;
  note?: string;
}

export interface MaintenanceWorkOrder {
  id: string;
  periodId: string;
  workOrderNumber?: string;
  source: MaintenanceWorkOrderSource;
  status: MaintenanceWorkOrderStatus;
  urgency: MaintenanceUrgency;
  assetId: string;
  departmentId?: string;
  requestId?: string;
  pmPlanId?: string;
  pmCycleKey?: string; // کلید جلوگیری از ایجاد دستور کار تکراری در همان بازه PM
  title: string;
  problemDescription: string;
  actionTaken?: string;
  assignedPersonnelId?: string;
  assignedTechnicianName?: string;
  assignedUserId?: string;
  vendorId?: string;
  vendorName?: string;
  scheduledDate?: string; // Jalali YYYY/MM/DD
  startedAt?: string; // ISO timestamp or YYYY-MM-DDTHH:mm
  completedAt?: string; // ISO timestamp or YYYY-MM-DDTHH:mm
  downtimeMinutes?: number;
  repairDurationMinutes?: number;
  beforePhotoUrl?: string;
  afterPhotoUrl?: string;
  consumedParts: MaintenanceWorkOrderPartLine[];
  checklistItems?: MaintenanceWorkOrderChecklistItem[];
  partsCost: number;
  laborCost: number;
  vendorCost: number;
  totalCost: number;
  waitingReason?: string;
  technicianNotes?: string;
  approvedBySupervisor?: boolean;
  supervisorApprovedBy?: string;
  supervisorApprovedAt?: string;
  supervisorNote?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface MaintenancePmChecklistTemplateItem {
  id: string;
  title: string;
  isCritical?: boolean;
  expectedSpec?: string;
}

export interface MaintenancePmPlan {
  id: string;
  periodId: string;
  code: string;
  title: string;
  assetId?: string;
  categoryId?: string;
  departmentId?: string;
  cadence: MaintenancePmCadence;
  nextDueDate: string; // Jalali YYYY/MM/DD
  lastCompletedDate?: string; // Jalali YYYY/MM/DD
  estimatedMinutes?: number;
  assignedPersonnelId?: string;
  assignedTechnicianName?: string;
  checklist: MaintenancePmChecklistTemplateItem[];
  notes?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt?: string;
}

export interface MaintenanceSparePart {
  id: string;
  periodId: string;
  code: string;
  name: string;
  unit: string;
  category?: string;
  currentStock: number;
  reorderPoint: number;
  unitCost: number; // میانگین موزون
  location?: string;
  notes?: string;
  isActive?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export type MaintenancePartMovementType =
  | 'opening' // موجودی افتتاحیه دوره
  | 'purchase' // خرید / ورود به انبار
  | 'work_order' // مصرف در دستور کار
  | 'adjustment_in' // تعدیل افزایشی
  | 'adjustment_out'; // تعدیل کاهشی

export interface MaintenancePartMovement {
  id: string;
  periodId: string;
  sparePartId: string;
  type: MaintenancePartMovementType;
  quantity: number; // always positive; direction determined by type
  unitCost: number;
  totalCost: number;
  date: string; // Jalali YYYY/MM/DD
  workOrderId?: string;
  vendorId?: string;
  referenceNo?: string;
  notes?: string;
  createdBy?: string;
  createdAt: string;
}

export interface MaintenanceVendor {
  id: string;
  periodId: string;
  code: string;
  name: string;
  specialty: string; // برودت، برق، فر، اسپرسو، تأسیسات...
  phone?: string;
  address?: string;
  contactPerson?: string;
  notes?: string;
  isActive?: boolean;
  createdAt: string;
  updatedAt?: string;
}

export type MaintenancePurchaseRequestStatus =
  | 'requested'
  | 'pending_manager_approval'
  | 'purchased'
  | 'pending_accounting'
  | 'accounting_approved'
  | 'rejected'
  | 'settled'
  | 'approved'
  | 'ordered'
  | 'received'
  | 'cancelled';

export type MaintenancePurchaseSource =
  | 'petty_cash' // تنخواه فنی‌کار
  | 'personal_reimbursement' // پرداخت شخصی فنی‌کار جهت تسویه
  | 'company_procurement'; // خرید تدارکات شرکت

export type MaintenanceCostType =
  | 'expense' // هزینه جاری تعمیرات
  | 'capital'; // بهسازی / افزایش ارزش دارایی ثابت

export interface MaintenancePurchaseLineItem {
  id: string;
  sparePartId: string;
  partCode?: string;
  partName: string;
  unit?: string;
  quantity: number;
  unitCost: number; // نرخ واحد (ریال)
  totalCost: number; // مبلغ کل ردیف (ریال)
  consumeImmediately?: boolean; // مصرف فوری در دستور کار
  workOrderId?: string; // دستور کار اختصاصی این ردیف (اختیاری؛ پیش‌فرض از سربرگ)
  partPhotoUrl?: string; // تصویر قطعه جدید یا داغی مربوط به این ردیف
  inboundMovementId?: string;
  outboundMovementId?: string;
  notes?: string;
}

export interface MaintenancePurchaseRequest {
  id: string;
  periodId: string;
  sparePartId: string;
  partName: string;
  unit?: string;
  requestedQty: number;
  estimatedUnitCost?: number;
  urgency: MaintenanceUrgency;
  reason?: string;
  requestedBy?: string;
  requestedAt: string;
  status: MaintenancePurchaseRequestStatus;
  procurementOrderId?: string;
  notes?: string;
  // Multi-line invoice structure (Header + Lines)
  items?: MaintenancePurchaseLineItem[];
  subtotalAmount?: number; // جمع مبلغ ردیف‌ها (ریال)
  adjustmentAmount?: number; // کرایه حمل / مالیات (+) یا تخفیف (-) کل فاکتور (ریال)
  // Direct technician purchase fields (strictly separate from Procurement_Orders)
  purchaseSource?: MaintenancePurchaseSource;
  vendorName?: string;
  invoiceNo?: string;
  invoiceDate?: string; // Jalali YYYY/MM/DD
  actualAmount?: number; // مبلغ کل واقعی فاکتور (ریال)
  invoiceImageUrl?: string; // تصویر فاکتور (الزامی هنگام ارسال برای تسویه مالی)
  partPhotoUrl?: string; // تصویر قطعه جدید یا قطعه خراب (داغی)
  workOrderId?: string; // دستور کار مرتبط
  consumeImmediately?: boolean; // خرید و مصرف فوری در همین دستور کار
  emergencyApprovalRequired?: boolean; // عبور مبلغ کل فاکتور از سقف مجاز خرید اضطراری
  emergencyLimitAtRequest?: number;
  managerApprovedBy?: string;
  managerApprovedAt?: string;
  // Accounting review & settlement fields (no auto-posted final voucher)
  costType?: MaintenanceCostType;
  departmentId?: string;
  isSettled?: boolean;
  settledAt?: string;
  settledBy?: string;
  accountingNote?: string;
  accountingReviewedBy?: string;
  accountingReviewedAt?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt?: string;
}
