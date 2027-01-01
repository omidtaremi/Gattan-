/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import type { AppDatabase } from '../types';
import { createSimpleIdGenerator, getPrefixForCollection } from './simpleId.ts';
import { formatWithCommas, normalizePersianString, toPersianDigits } from './persianUtils.ts';
import {
  getPeriodBarcodeSettings,
  getPeriodPayrollRules,
  getPeriodProductionSettings,
  setPeriodBarcodeSettings,
  setPeriodPayrollRules,
  setPeriodProductionSettings,
} from './periodIsolation.ts';

export type CopySectionKey =
  | 'items'
  | 'itemCategories'
  | 'unitsOfMeasurement'
  | 'warehouses'
  | 'purchaseInvoices'
  | 'stockCountAudits'
  | 'suppliers'
  | 'customers'
  | 'customerCategories'
  | 'customerProductionOrders'
  | 'products'
  | 'productCategories'
  | 'departments'
  | 'packagingTypes'
  | 'salesPeriods'
  | 'salesTransactions'
  | 'barcodeSettings'
  | 'productFormulas'
  | 'unitConversions'
  | 'dailyProductionSegments'
  | 'productionPlanningSettings'
  | 'productionPlanningOrders'
  | 'dailyDepartmentOrders'
  | 'procurementOrders'
  | 'bankAccounts'
  | 'cashDrawers'
  | 'posTerminals'
  | 'cashiers'
  | 'chequeBooks'
  | 'treasuryReceipts'
  | 'treasuryPayments'
  | 'barterTransactions'
  | 'counterpartySettlements'
  | 'cashierShiftCloseouts'
  | 'personnel'
  | 'personnelCategories'
  | 'personnelContracts'
  | 'personnelAllocations'
  | 'orgPositions'
  | 'salaryBaseRates'
  | 'personnelCapabilities'
  | 'productionSections'
  | 'shiftAssignments'
  | 'monthlyWorkdaySettings'
  | 'officialHolidays'
  | 'payrollCalculationRules'
  | 'taxExemptions'
  | 'taxBrackets'
  | 'seniorityRateRules'
  | 'insuredSalaryItems'
  | 'leaveBuyoutSalaryItems'
  | 'eidiSalaryItems'
  | 'severanceSalaryItems'
  | 'taxableSalaryItems'
  | 'payrollPeriods'
  | 'attendanceRecords'
  | 'personnelSettlements'
  | 'periodOverheads'
  | 'dibalScales'
  | 'dibalPLUs'
  | 'dibalTickets'
  | 'wasteConversionStandards'
  | 'shiftSchemes'
  | 'contractTemplatesByPeriod'
  | 'digitalMenuByPeriod'
  | 'maintenanceAssetCategories'
  | 'maintenanceVendors'
  | 'maintenanceAssets'
  | 'maintenancePmPlans'
  | 'maintenanceSpareParts'
  | 'maintenanceRequests'
  | 'maintenanceWorkOrders';

export interface CopySectionMeta {
  key: CopySectionKey;
  title: string;
  description: string;
  isSingleton?: boolean;
}

export interface CopyPreviewItem {
  id: string;
  title: string;
  subtitle?: string;
  meta?: string;
}

export interface CopyExecutionResult {
  updatedDb: AppDatabase;
  copiedCount: number;
  skippedCount: number;
  autoCreatedDeps: string[];
}

export const COPY_SECTION_META: Record<CopySectionKey, CopySectionMeta> = {
  items: { key: 'items', title: 'کالاها و مواد اولیه', description: 'کپی کالاها همراه با تطبیق خودکار دسته‌بندی و انبار' },
  itemCategories: { key: 'itemCategories', title: 'دسته‌بندی کالاها', description: 'گروه‌بندی مواد اولیه انبار' },
  unitsOfMeasurement: { key: 'unitsOfMeasurement', title: 'واحدهای سنجش', description: 'واحدهای اندازه‌گیری (کیلوگرم، عدد، لیتر و...)' },
  warehouses: { key: 'warehouses', title: 'انبارها', description: 'فهرست انبارهای نگهداری کالا' },
  purchaseInvoices: { key: 'purchaseInvoices', title: 'فاکتورهای خرید', description: 'سوابق فاکتورهای خرید مواد اولیه' },
  stockCountAudits: { key: 'stockCountAudits', title: 'دوره‌های انبارگردانی', description: 'دوره‌های شمارش انبار همراه با ردیف‌های شمارش' },
  suppliers: { key: 'suppliers', title: 'تامین‌کنندگان', description: 'فهرست تامین‌کنندگان و حساب‌های بانکی آن‌ها' },
  customers: { key: 'customers', title: 'مشتریان', description: 'فهرست مشتریان همراه با تطبیق گروه مشتری' },
  customerCategories: { key: 'customerCategories', title: 'گروه‌های مشتری', description: 'دسته‌بندی مشتریان و درصد تخفیف پیش‌فرض' },
  customerProductionOrders: { key: 'customerProductionOrders', title: 'سفارش‌های تولید مشتری', description: 'سفارش‌های اختصاصی مشتریان' },
  products: { key: 'products', title: 'محصولات فروش', description: 'کاتالوگ محصولات همراه با تطبیق دسته و دپارتمان' },
  productCategories: { key: 'productCategories', title: 'دسته‌بندی محصولات', description: 'گروه‌های محصول و اتصال به دپارتمان' },
  departments: { key: 'departments', title: 'دپارتمان‌های تولید', description: 'بخش‌های اصلی (نان، قنادی، کافه، فینگرفود، مشترک)' },
  packagingTypes: { key: 'packagingTypes', title: 'انواع بسته‌بندی', description: 'ظروف، جعبه‌ها و وزن ظرف بسته‌بندی' },
  salesPeriods: { key: 'salesPeriods', title: 'دوره‌ها و آمار فروش', description: 'دوره‌های فروش همراه با ردیف‌های فروش محصولات' },
  salesTransactions: { key: 'salesTransactions', title: 'ریز تراکنش‌های فروش', description: 'فاکتورها و تراکنش‌های فروش روزانه' },
  barcodeSettings: { key: 'barcodeSettings', title: 'پروفایل‌ها و تنظیمات بارکد', description: 'تنظیمات بارکد وزنی و تعدادی', isSingleton: true },
  productFormulas: { key: 'productFormulas', title: 'فرمولاسیون محصولات (BOM)', description: 'دستور ساخت و مواد تشکیل‌دهنده محصولات' },
  unitConversions: { key: 'unitConversions', title: 'ضرایب تبدیل واحد', description: 'تبدیل واحد خرید به واحد مصرف در فرمولاسیون' },
  dailyProductionSegments: { key: 'dailyProductionSegments', title: 'بازه‌های تولید روزانه', description: 'زمان‌بندی و حجم تولید محصولات' },
  productionPlanningSettings: { key: 'productionPlanningSettings', title: 'تنظیمات برنامه‌ریزی تولید', description: 'فرها، سینی‌ها، قفسه‌ها و تنظیمات پخت هر محصول', isSingleton: true },
  productionPlanningOrders: { key: 'productionPlanningOrders', title: 'برنامه‌های تولید ثبت‌شده', description: 'برنامه‌های پخت و چیدمان قفسه‌ها' },
  dailyDepartmentOrders: { key: 'dailyDepartmentOrders', title: 'سفارش‌های روزانه دپارتمان‌ها', description: 'سفارش‌های روزانه تولید و وضعیت پیگیری هر دپارتمان' },
  procurementOrders: { key: 'procurementOrders', title: 'سفارش‌های خرید کالا', description: 'درخواست‌های خرید هفتگی و تامین' },
  bankAccounts: { key: 'bankAccounts', title: 'حساب‌های بانکی', description: 'اطلاعات حساب‌های بانکی و شبا' },
  cashDrawers: { key: 'cashDrawers', title: 'صندوق‌های نقدی و تنخواه', description: 'فهرست صندوق‌های فروشگاهی و کارگاهی' },
  posTerminals: { key: 'posTerminals', title: 'دستگاه‌های کارتخوان (POS)', description: 'ترمینال‌های بانکی متصل به حساب و صندوق' },
  cashiers: { key: 'cashiers', title: 'صندوق‌داران', description: 'اطلاعات صندوق‌داران و شیفت‌های آن‌ها' },
  chequeBooks: { key: 'chequeBooks', title: 'دسته‌چک‌ها و برگه‌ها', description: 'دسته‌چک‌های بانکی همراه با برگه‌های چک' },
  treasuryReceipts: { key: 'treasuryReceipts', title: 'اسناد دریافت', description: 'دریافت‌های نقدی، کارتخوان، حواله و چک' },
  treasuryPayments: { key: 'treasuryPayments', title: 'اسناد پرداخت', description: 'پرداخت‌های نقدی، بانکی و چک' },
  barterTransactions: { key: 'barterTransactions', title: 'اسناد تهاتر', description: 'مبادلات تهاتری بین طرف‌حساب‌ها' },
  counterpartySettlements: { key: 'counterpartySettlements', title: 'تسویه طرف‌حساب‌ها', description: 'اسناد تسویه مشتریان و تامین‌کنندگان' },
  cashierShiftCloseouts: { key: 'cashierShiftCloseouts', title: 'بستن شیفت صندوق', description: 'گزارش‌های تحویل و بستن شیفت صندوق‌داران' },
  personnel: { key: 'personnel', title: 'فهرست پرسنل', description: 'مشخصات پرسنل، اطلاعات بانکی و بیمه‌ای' },
  personnelCategories: { key: 'personnelCategories', title: 'دسته‌بندی پرسنل', description: 'گروه‌های پرسنلی (تولید، اداری، پشتیبانی و...)' },
  personnelContracts: { key: 'personnelContracts', title: 'قراردادهای پرسنل', description: 'قراردادهای کاری و دستمزد پرسنل' },
  personnelAllocations: { key: 'personnelAllocations', title: 'تسهیم پرسنل در دپارتمان‌ها', description: 'تخصیص سهم حقوق پرسنل به دپارتمان‌ها و زیربخش‌های تولید' },
  orgPositions: { key: 'orgPositions', title: 'چارت سازمانی و سمت‌ها', description: 'انتقال ساختار درختی سمت‌ها، ظرفیت مصوب، دپارتمان و زیربخش متناظر' },
  salaryBaseRates: { key: 'salaryBaseRates', title: 'نرخ‌ها و ثوابت حقوق پایه', description: 'مزد روزانه، بن، مسکن، اولاد، اضافه‌کاری' },
  personnelCapabilities: { key: 'personnelCapabilities', title: 'ماتریس توانمندی پرسنل', description: 'توانمندی‌های تخصیص‌یافته به پرسنل در دپارتمان‌ها' },
  productionSections: { key: 'productionSections', title: 'بخش‌های کاری و تولید', description: 'ایستگاه‌های کاری و حداقل نیروی مورد نیاز' },
  shiftAssignments: { key: 'shiftAssignments', title: 'برنامه چیدمان شیفت‌ها', description: 'انتساب پرسنل به شیفت‌ها و بخش‌ها' },
  monthlyWorkdaySettings: { key: 'monthlyWorkdaySettings', title: 'روزهای کاری ماهانه', description: 'تعداد روز کاری و ساعات موظفی هر ماه' },
  officialHolidays: { key: 'officialHolidays', title: 'تعطیلات رسمی', description: 'فهرست تاریخ‌های تعطیل رسمی سال' },
  payrollCalculationRules: { key: 'payrollCalculationRules', title: 'قوانین محاسبه حقوق و تردد', description: 'ضوابط اضافه‌کاری، تاخیر، کسر زمان و مالیات', isSingleton: true },
  taxExemptions: { key: 'taxExemptions', title: 'سقف معافیت مالیاتی', description: 'معافیت مالیاتی سالانه حقوق' },
  taxBrackets: { key: 'taxBrackets', title: 'پلکان‌های مالیاتی', description: 'نرخ‌های پلکانی مالیات حقوق' },
  seniorityRateRules: { key: 'seniorityRateRules', title: 'جدول پایه سنوات', description: 'نرخ روزانه سنوات بر اساس سابقه' },
  insuredSalaryItems: { key: 'insuredSalaryItems', title: 'اقلام مشمول بیمه', description: 'آیتم‌های حقوقی مشمول کسر حق بیمه' },
  leaveBuyoutSalaryItems: { key: 'leaveBuyoutSalaryItems', title: 'اقلام مبنای بازخرید مرخصی', description: 'آیتم‌های مبنای محاسبه مرخصی' },
  eidiSalaryItems: { key: 'eidiSalaryItems', title: 'اقلام مشمول عیدی و پاداش', description: 'آیتم‌های حقوقی مبنای محاسبه عیدی و پاداش ماهانه' },
  severanceSalaryItems: { key: 'severanceSalaryItems', title: 'اقلام مشمول سنوات', description: 'آیتم‌های حقوقی مبنای محاسبه سنوات پایان کار ماهانه' },
  taxableSalaryItems: { key: 'taxableSalaryItems', title: 'اقلام مشمول مالیات', description: 'آیتم‌های حقوقی مشمول مالیات' },
  payrollPeriods: { key: 'payrollPeriods', title: 'لیست‌های حقوق ماهانه', description: 'دوره‌های حقوق همراه با ریز فیش پرسنل' },
  attendanceRecords: { key: 'attendanceRecords', title: 'سوابق تردد پرسنل', description: 'ورود و خروج‌های ثبت‌شده پرسنل' },
  personnelSettlements: { key: 'personnelSettlements', title: 'اسناد تسویه حساب پرسنل', description: 'محاسبات تسویه پایان کار و قرارداد' },
  periodOverheads: { key: 'periodOverheads', title: 'هزینه‌ها و مخارج سربار', description: 'هزینه‌های عملیاتی، توزیع، مالی و اداری' },
  dibalScales: { key: 'dibalScales', title: 'تنظیمات ترازوهای دیبال', description: 'پیکربندی شبکه و مشخصات ترازوها' },
  dibalPLUs: { key: 'dibalPLUs', title: 'جدول کالاهای ترازو (PLU)', description: 'کدهای PLU، قیمت و کلیدهای مستقیم' },
  dibalTickets: { key: 'dibalTickets', title: 'قبوض ترازو دیبال', description: 'تراکنش‌های توزین دریافت‌شده از ترازو' },
  wasteConversionStandards: { key: 'wasteConversionStandards', title: 'استانداردهای تبدیل ضایعات', description: 'ضرایب تبدیل و قوانین مجاز تعیین تکلیف ضایعات محصولات' },
  shiftSchemes: { key: 'shiftSchemes', title: 'طرح‌های شیفت‌بندی', description: 'ساختار شیفت‌ها، بخش‌های کاری و چیدمان پرسنل' },
  contractTemplatesByPeriod: { key: 'contractTemplatesByPeriod', title: 'قالب‌های قرارداد کار', description: 'متن‌ها و بندهای پیش‌فرض قرارداد پرسنل در دوره', isSingleton: true },
  digitalMenuByPeriod: { key: 'digitalMenuByPeriod', title: 'تنظیمات منوی دیجیتال', description: 'پیکربندی، ظاهر و دسته‌بندی‌های منوی دیجیتال دوره', isSingleton: true },
  maintenanceAssetCategories: { key: 'maintenanceAssetCategories', title: 'دسته‌بندی تجهیزات (نت)', description: 'گروه‌بندی دستگاه‌ها، تأسیسات و تجهیزات مجموعه' },
  maintenanceVendors: { key: 'maintenanceVendors', title: 'پیمانکاران و تعمیرکاران بیرونی (نت)', description: 'اطلاعات تماس و تخصص پیمانکاران تعمیرات و نمایندگی‌ها' },
  maintenanceAssets: { key: 'maintenanceAssets', title: 'شناسنامه تجهیزات و تأسیسات (نت)', description: 'انتقال تجهیزات با حفظ کد اموال، سریال، QR، گارانتی و دپارتمان متناظر' },
  maintenancePmPlans: { key: 'maintenancePmPlans', title: 'برنامه‌ها و چک‌لیست‌های PM (نت)', description: 'انتقال چک‌لیست‌های نگهداری پیشگیرانه با بازتنظیم خودکار سررسید اول در دوره مقصد' },
  maintenanceSpareParts: { key: 'maintenanceSpareParts', title: 'قطعات یدکی و موجودی افتتاحیه (نت)', description: 'انتقال قطعات و ثبت موجودی پایانی دوره مبدأ به‌عنوان موجودی افتتاحیه دوره مقصد' },
  maintenanceRequests: { key: 'maintenanceRequests', title: 'درخواست‌های خرابی باز (نت)', description: 'فقط درخواست‌های باز/ناتمام (بسته‌شده‌ها منتقل نمی‌شوند)' },
  maintenanceWorkOrders: { key: 'maintenanceWorkOrders', title: 'دستورات کار باز (نت)', description: 'فقط دستورات کار باز/در جریان (بسته‌شده‌ها منتقل نمی‌شوند)' },
};

const norm = (v: unknown) => normalizePersianString(v ?? '');

/**
 * Normalizes Iranian phone/mobile numbers to a canonical digit signature for deduplication
 * (strips spaces/dashes, converts Persian/Arabic digits, normalizes +98/0098/98 prefixes to 0).
 */
export function normalizePhoneForDedup(v: unknown): string {
  if (v === undefined || v === null) return '';
  const digits = String(v)
    .replace(/[\u06f0-\u06f9]/g, (w) => String(w.charCodeAt(0) - 1776))
    .replace(/[\u0660-\u0669]/g, (w) => String(w.charCodeAt(0) - 1632))
    .replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0098') && digits.length >= 13) return '0' + digits.slice(4);
  if (digits.startsWith('98') && digits.length >= 11) return '0' + digits.slice(2);
  if (digits.length === 10 && digits.startsWith('9')) return '0' + digits;
  return digits;
}

/**
 * Returns all candidate deduplication keys (code, Persian-normalized name, normalized phone)
 * for a record in a given section so duplicates are reliably detected across any matching identifier.
 */
export function getDeduplicationKeys(section: CopySectionKey, rec: any): Array<{ kind: 'code' | 'name' | 'phone' | 'signature'; key: string }> {
  const keys: Array<{ kind: 'code' | 'name' | 'phone' | 'signature'; key: string }> = [];
  const push = (kind: 'code' | 'name' | 'phone' | 'signature', val: string) => {
    if (val) keys.push({ kind, key: `${kind}:${val}` });
  };

  switch (section) {
    case 'items':
    case 'products':
      push('code', norm(rec.accountId));
      push('code', norm(rec.code));
      push('name', norm(rec.name));
      return keys;
    case 'suppliers':
      push('code', norm(rec.code || rec.accountingCode));
      push('name', norm(rec.name));
      push('phone', normalizePhoneForDedup(rec.phone));
      return keys;
    case 'customers':
      push('code', norm(rec.code || rec.nationalId));
      push('name', norm(rec.name));
      push('phone', normalizePhoneForDedup(rec.phone));
      return keys;
    case 'personnel':
      push('code', norm(rec.employeeCode || rec.nationalId));
      push('name', norm(rec.fullName || `${rec.firstName || ''} ${rec.lastName || ''}`.trim()));
      push('phone', normalizePhoneForDedup(rec.phone || rec.mobile));
      return keys;
    case 'cashiers':
      push('code', norm(rec.code || rec.employeeCode || rec.nationalId));
      push('name', norm(rec.fullName));
      push('phone', normalizePhoneForDedup(rec.phone));
      return keys;
    case 'orgPositions':
      push('code', norm(rec.code));
      push('name', norm(rec.title));
      return keys;
    case 'maintenanceAssetCategories':
    case 'maintenanceSpareParts':
    case 'maintenancePmPlans':
      push('code', norm(rec.code));
      push('name', norm(rec.name || rec.title));
      return keys;
    case 'maintenanceAssets':
      push('code', norm(rec.assetCode));
      push('name', norm(rec.name));
      return keys;
    case 'maintenanceVendors':
      push('code', norm(rec.code));
      push('name', norm(rec.name));
      push('phone', normalizePhoneForDedup(rec.phone));
      return keys;
    case 'maintenanceRequests':
      push('code', norm(rec.requestNumber));
      return keys;
    case 'maintenanceWorkOrders':
      push('code', norm(rec.workOrderNumber));
      return keys;
    default: {
      const sig = getBusinessSignature(section, rec);
      if (sig) push('signature', sig);
      return keys;
    }
  }
}

export interface SectionCopyDedupPreview {
  section: CopySectionKey;
  title: string;
  totalSource: number;
  newCount: number;
  duplicateCount: number;
  duplicates: Array<{
    sourceId: string;
    sourceTitle: string;
    matchedBy: 'کد' | 'نام فارسی' | 'شماره تماس' | 'شناسه کسب‌وکار';
    targetTitle: string;
  }>;
}

/**
 * Preview transferable vs duplicate counts for a section using code + Persian-normalized name + phone matching.
 */
export function previewSectionCopyDeduplication(
  db: AppDatabase,
  section: CopySectionKey,
  sourcePeriodId: string,
  targetPeriodId: string
): SectionCopyDedupPreview {
  const meta = COPY_SECTION_META[section];
  const srcRows = getSourceRecords(db, section, sourcePeriodId);
  const tgtRows = getSourceRecords(db, section, targetPeriodId);

  if (section === 'payrollCalculationRules' || section === 'contractTemplatesByPeriod' || section === 'digitalMenuByPeriod' || section === 'productionPlanningSettings') {
    return {
      section,
      title: meta.title,
      totalSource: srcRows.length,
      newCount: srcRows.length > 0 && tgtRows.length === 0 ? 1 : 0,
      duplicateCount: srcRows.length > 0 && tgtRows.length > 0 ? 1 : 0,
      duplicates:
        srcRows.length > 0 && tgtRows.length > 0
          ? [{ sourceId: srcRows[0].id || 'singleton', sourceTitle: meta.title, matchedBy: 'شناسه کسب‌وکار', targetTitle: meta.title }]
          : [],
    };
  }

  const targetKeyIndex = new Map<string, { kind: 'code' | 'name' | 'phone' | 'signature'; title: string }>();
  for (const t of tgtRows) {
    const title = t.name || t.fullName || t.title || t.employeeCode || t.accountNo || t.id;
    for (const k of getDeduplicationKeys(section, t)) {
      if (!targetKeyIndex.has(k.key)) {
        targetKeyIndex.set(k.key, { kind: k.kind, title: String(title || '') });
      }
    }
  }

  const kindLabel: Record<'code' | 'name' | 'phone' | 'signature', 'کد' | 'نام فارسی' | 'شماره تماس' | 'شناسه کسب‌وکار'> = {
    code: 'کد',
    name: 'نام فارسی',
    phone: 'شماره تماس',
    signature: 'شناسه کسب‌وکار',
  };

  const duplicates: SectionCopyDedupPreview['duplicates'] = [];
  let newCount = 0;

  for (const s of srcRows) {
    const srcTitle = String(s.name || s.fullName || s.title || s.employeeCode || s.accountNo || s.id || '');
    const keys = getDeduplicationKeys(section, s);
    let matched: { kind: 'code' | 'name' | 'phone' | 'signature'; title: string } | undefined;
    for (const k of keys) {
      const hit = targetKeyIndex.get(k.key);
      if (hit) {
        matched = hit;
        break;
      }
    }
    if (matched) {
      duplicates.push({
        sourceId: String(s.id || ''),
        sourceTitle: srcTitle,
        matchedBy: kindLabel[matched.kind],
        targetTitle: matched.title,
      });
    } else {
      newCount += 1;
    }
  }

  return {
    section,
    title: meta.title,
    totalSource: srcRows.length,
    newCount,
    duplicateCount: duplicates.length,
    duplicates,
  };
}

function getSourceRecords(db: AppDatabase, section: CopySectionKey, sourcePeriodId: string): any[] {
  if (section === 'barcodeSettings') {
    const cfg = getPeriodBarcodeSettings(db, sourcePeriodId);
    return cfg.profiles || [];
  }
  if (section === 'productionPlanningSettings') {
    const cfg = getPeriodProductionSettings(db, sourcePeriodId);
    const hasContent =
      (cfg.ovens?.length || 0) > 0 ||
      (cfg.trays?.length || 0) > 0 ||
      (cfg.productAssignments?.length || 0) > 0 ||
      (cfg.racks?.length || 0) > 0;
    return hasContent ? [{ id: 'settings', ...cfg }] : [];
  }
  if (section === 'personnelCapabilities') {
    const srcCapsMap = db.personnelCapabilitiesByPeriod?.[sourcePeriodId] || {};
    return (db.personnel || [])
      .filter((p) => {
        if (!p || p.periodId !== sourcePeriodId) return false;
        const mapCaps = p.employeeCode ? srcCapsMap[String(p.employeeCode).trim()] : undefined;
        const hasMapCaps = Array.isArray(mapCaps) && mapCaps.length > 0;
        const hasInlineCaps = Array.isArray(p.capabilities) && p.capabilities.length > 0;
        return hasMapCaps || hasInlineCaps;
      })
      .map((p) => {
        const code = String(p.employeeCode || '').trim();
        const mapCaps = code ? srcCapsMap[code] : undefined;
        const caps = Array.isArray(mapCaps) && mapCaps.length > 0
          ? [...mapCaps]
          : Array.isArray(p.capabilities)
          ? [...p.capabilities]
          : [];
        return { ...p, capabilities: caps };
      });
  }
  if (section === 'payrollCalculationRules') {
    const map = db.payrollCalculationRulesByPeriod;
    return map && map[sourcePeriodId] ? [{ id: 'rules', ...map[sourcePeriodId] }] : [];
  }
  if (section === 'contractTemplatesByPeriod') {
    const cfg = db.contractTemplatesByPeriod?.[sourcePeriodId];
    return cfg && typeof cfg === 'object' && Object.keys(cfg).length > 0
      ? [{ id: 'contract-templates', ...cfg }]
      : [];
  }
  if (section === 'digitalMenuByPeriod') {
    const firstPeriodId = db.periods?.[0]?.id || 'p-1';
    const cfg =
      db.digitalMenuByPeriod?.[sourcePeriodId] ||
      (sourcePeriodId === firstPeriodId || sourcePeriodId === db.selectedPeriodId ? db.digitalMenu : undefined);
    return cfg && typeof cfg === 'object' ? [{ id: 'digital-menu', ...cfg }] : [];
  }
  const arr = (db as any)[section];
  if (!Array.isArray(arr)) return [];
  const firstPeriodId = db.periods?.[0]?.id || 'p-1';
  return arr.filter((r: any) => {
    if (!r) return false;
    const itemPeriodId = r.periodId ? String(r.periodId) : firstPeriodId;
    return itemPeriodId === sourcePeriodId;
  });
}

export function getCopyPreviewItems(
  db: AppDatabase,
  section: CopySectionKey,
  sourcePeriodId: string
): CopyPreviewItem[] {
  const rows = getSourceRecords(db, section, sourcePeriodId);
  return rows.map((r: any) => {
    switch (section) {
      case 'items':
        return {
          id: r.id,
          title: r.name || 'کالای بدون نام',
          subtitle: [r.code && `کد: ${toPersianDigits(r.code)}`, r.accountId && `معین: ${toPersianDigits(r.accountId)}`, r.unit].filter(Boolean).join(' · '),
          meta: r.price ? `${formatWithCommas(r.price)} ریال` : undefined,
        };
      case 'products':
        return {
          id: r.id,
          title: r.name || 'محصول بدون نام',
          subtitle: [r.code && `کد: ${toPersianDigits(r.code)}`, r.accountId && `حسابداری: ${toPersianDigits(r.accountId)}`, r.isWip ? 'نیمه‌ساخته' : r.unit].filter(Boolean).join(' · '),
          meta: r.salePrice ? `${formatWithCommas(r.salePrice)} ریال` : undefined,
        };
      case 'itemCategories':
      case 'productCategories':
      case 'departments':
      case 'customerCategories':
      case 'personnelCategories':
      case 'warehouses':
      case 'unitsOfMeasurement':
      case 'packagingTypes':
        return {
          id: r.id,
          title: r.name || r.id,
          subtitle: [r.code && `کد: ${toPersianDigits(r.code)}`, r.symbol, r.location, r.description].filter(Boolean).join(' · '),
        };
      case 'suppliers':
        return {
          id: r.id,
          title: r.name || r.id,
          subtitle: [r.phone && toPersianDigits(r.phone), r.address].filter(Boolean).join(' · '),
        };
      case 'customers':
        return {
          id: r.id,
          title: r.name || r.id,
          subtitle: [r.code && toPersianDigits(r.code), r.phone && toPersianDigits(r.phone), r.type].filter(Boolean).join(' · '),
        };
      case 'personnel':
        return {
          id: r.id,
          title: r.fullName || `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
          subtitle: [`کد پرسنلی: ${toPersianDigits(r.employeeCode || '-')}`, r.role || r.center].filter(Boolean).join(' · '),
          meta: r.isActive === false ? 'غیرفعال' : 'فعال',
        };
      case 'personnelCapabilities':
        return {
          id: r.id,
          title: r.fullName || `${r.firstName || ''} ${r.lastName || ''}`.trim() || r.employeeCode,
          subtitle: `کد پرسنلی: ${toPersianDigits(r.employeeCode || '-')} · تعداد توانمندی‌ها: ${toPersianDigits(String(r.capabilities?.length || 0))}`,
        };
      case 'personnelContracts':
        return {
          id: r.id,
          title: `${r.fullName || r.employeeCode} — ${r.role || 'قرارداد'}`,
          subtitle: `${toPersianDigits(r.contractStartDate || '')} تا ${toPersianDigits(r.contractEndDate || '')}`,
          meta: r.contractBaseSalary ? `${formatWithCommas(r.contractBaseSalary)} ریال` : undefined,
        };
      case 'orgPositions':
        return {
          id: r.id,
          title: r.title || r.code || r.id,
          subtitle: [r.code && `کد: ${r.code}`, `ظرفیت: ${toPersianDigits(r.headcountCapacity || 1)} نفر`].filter(Boolean).join(' · '),
          meta: r.isActive === false ? 'غیرفعال' : 'فعال',
        };
      case 'productFormulas': {
        const prod = (db.products || []).find(
          (p) => p.periodId === sourcePeriodId && (p.accountId === r.productId || p.id === r.productId)
        );
        return {
          id: r.id,
          title: prod ? `${prod.name} (${r.name || 'فرمول اصلی'})` : `فرمول ${toPersianDigits(r.productId)}`,
          subtitle: `${toPersianDigits(r.ingredients?.length || 0)} ماده اولیه`,
        };
      }
      case 'unitConversions': {
        const item = (db.items || []).find((i) => i.id === r.rawMaterialId);
        return {
          id: r.id,
          title: item?.name || r.rawMaterialId,
          subtitle: `هر ۱ ${r.purchaseUnit} = ${toPersianDigits(r.factor)} ${r.consumptionUnit}`,
        };
      }
      case 'bankAccounts':
        return {
          id: r.id,
          title: `${r.bankName} — ${r.branchName || r.accountHolder}`,
          subtitle: `حساب: ${toPersianDigits(r.accountNo)}`,
          meta: r.initialBalance ? `${formatWithCommas(r.initialBalance)} ریال` : undefined,
        };
      case 'cashDrawers':
        return {
          id: r.id,
          title: r.name,
          subtitle: [r.code && toPersianDigits(r.code), r.location].filter(Boolean).join(' · '),
        };
      case 'posTerminals':
        return {
          id: r.id,
          title: `${r.pspName} — پایانه ${toPersianDigits(r.terminalId)}`,
          subtitle: [r.model, r.connectionType].filter(Boolean).join(' · '),
        };
      case 'cashiers':
        return {
          id: r.id,
          title: r.fullName,
          subtitle: [r.code && toPersianDigits(r.code), r.shiftType && `شیفت ${r.shiftType}`].filter(Boolean).join(' · '),
        };
      case 'chequeBooks':
        return {
          id: r.id,
          title: `سری ${toPersianDigits(r.series)} (${toPersianDigits(r.startNumber)} تا ${toPersianDigits(r.endNumber)})`,
          subtitle: r.description || `${toPersianDigits(r.totalLeaves)} برگ`,
        };
      case 'treasuryReceipts':
        return {
          id: r.id,
          title: `${toPersianDigits(r.receiptNo)} — ${r.counterpartyName}`,
          subtitle: `${toPersianDigits(r.date)} · ${r.category || r.description || ''}`,
          meta: `${formatWithCommas(r.amount)} ریال`,
        };
      case 'treasuryPayments':
        return {
          id: r.id,
          title: `${toPersianDigits(r.paymentNo)} — ${r.beneficiaryName}`,
          subtitle: `${toPersianDigits(r.date)} · ${r.category || r.description || ''}`,
          meta: `${formatWithCommas(r.amount)} ریال`,
        };
      case 'barterTransactions':
        return {
          id: r.id,
          title: `${toPersianDigits(r.barterNo)} — ${r.partyAName} / ${r.partyBName}`,
          subtitle: toPersianDigits(r.date),
          meta: `${formatWithCommas(r.amount)} ریال`,
        };
      case 'counterpartySettlements':
        return {
          id: r.id,
          title: `${toPersianDigits(r.settlementNo)} — ${r.partyName}`,
          subtitle: toPersianDigits(r.date),
          meta: `${formatWithCommas(r.totalSettledAmount)} ریال`,
        };
      case 'cashierShiftCloseouts':
        return {
          id: r.id,
          title: `${toPersianDigits(r.closeoutNo)} — ${r.cashierName}`,
          subtitle: `${toPersianDigits(r.date)} · ${r.cashDrawerName || ''}`,
        };
      case 'salaryBaseRates':
        return {
          id: r.id,
          title: `نرخ پایه سال ${toPersianDigits(r.year)}`,
          subtitle: `مزد روزانه: ${formatWithCommas(r.dailyBaseSalary)} ریال`,
        };
      case 'productionSections':
        return {
          id: r.id,
          title: r.name,
          subtitle: `حداقل پرسنل: ${toPersianDigits(r.minStaff)} نفر`,
        };
      case 'monthlyWorkdaySettings':
        return {
          id: r.id,
          title: `سال ${toPersianDigits(r.year)} — ماه ${toPersianDigits(r.month)}`,
          subtitle: `${toPersianDigits(r.workingDaysCount)} روز کاری · ${toPersianDigits(r.requiredWorkHours)} ساعت`,
        };
      case 'officialHolidays':
        return {
          id: r.id,
          title: toPersianDigits(r.date),
          subtitle: `سال ${toPersianDigits(r.year)}`,
        };
      case 'periodOverheads':
        return {
          id: r.id,
          title: r.month ? `سربار ماه ${toPersianDigits(r.month)} / ${toPersianDigits(r.year || '')}` : 'سربار دوره',
          subtitle: `عملیاتی: ${formatWithCommas(r.operational)} · اداری: ${formatWithCommas(r.administrative)}`,
        };
      case 'barcodeSettings':
        return {
          id: r.id,
          title: r.name,
          subtitle: `پیش‌کد: ${toPersianDigits(r.prefix)} · ${r.symbology}`,
        };
      case 'productionPlanningSettings':
        return {
          id: 'settings',
          title: 'کل تنظیمات تجهیزات و ظرفیت تولید',
          subtitle: `${toPersianDigits(r.ovens?.length || 0)} فر · ${toPersianDigits(r.trays?.length || 0)} نوع سینی · ${toPersianDigits(r.productAssignments?.length || 0)} محصول`,
        };
      case 'payrollCalculationRules':
        return {
          id: 'rules',
          title: 'قوانین و ضوابط محاسبه حقوق و تردد',
          subtitle: `اضافه‌کاری، تعطیل‌کاری، تاخیر و کسر زمان`,
        };
      case 'dibalScales':
        return {
          id: r.id,
          title: r.name,
          subtitle: `${r.model} · IP: ${r.ipAddress}`,
        };
      case 'dibalPLUs':
        return {
          id: r.id,
          title: `PLU ${toPersianDigits(r.pluCode)} — ${r.name}`,
          meta: `${formatWithCommas(r.pricePerKg)} ریال`,
        };
      case 'stockCountAudits':
        return {
          id: r.id,
          title: r.title,
          subtitle: toPersianDigits(r.date),
        };
      case 'purchaseInvoices':
        return {
          id: r.id,
          title: `فاکتور ${toPersianDigits(r.invoiceNumber || r.id)}`,
          subtitle: `${toPersianDigits(r.date)} · ${toPersianDigits(r.items?.length || 0)} قلم`,
        };
      case 'salesPeriods':
        return {
          id: r.id,
          title: r.name,
          subtitle: `${toPersianDigits(r.startDate)} تا ${toPersianDigits(r.endDate)}`,
        };
      case 'payrollPeriods':
        return {
          id: r.id,
          title: r.title,
          subtitle: r.dateRange,
        };
      case 'customerProductionOrders':
        return {
          id: r.id,
          title: `${toPersianDigits(r.orderNumber)} — ${r.customerName}`,
          subtitle: `تحویل: ${toPersianDigits(r.deliveryDate)}`,
          meta: `${formatWithCommas(r.totalAmount)} ریال`,
        };
      case 'dailyDepartmentOrders':
        return {
          id: r.id,
          title: `${toPersianDigits(r.orderNumber || r.id)} — تاریخ ${toPersianDigits(r.date || '')}`,
          subtitle: `${toPersianDigits(r.items?.length || 0)} ردیف محصول`,
        };
      case 'procurementOrders':
        return {
          id: r.id,
          title: r.title || `سفارش ${toPersianDigits(r.orderDate)}`,
          subtitle: `${toPersianDigits(r.items?.length || 0)} ردیف`,
        };
      case 'personnelSettlements':
        return {
          id: r.id,
          title: `${toPersianDigits(r.settlementNo)} — کد پرسنلی ${toPersianDigits(r.employeeCode)}`,
          subtitle: toPersianDigits(r.settlementDate),
          meta: `${formatWithCommas(r.finalNetPayable)} ریال`,
        };
      case 'wasteConversionStandards':
        return {
          id: r.id,
          title: r.sourceProductName || r.defaultTargetName || r.sourceProductCode || r.id,
          subtitle: [
            r.sourceUnit && `واحد مبدا: ${r.sourceUnit}`,
            r.conversionFactor != null && `ضریب تبدیل: ${toPersianDigits(String(r.conversionFactor))}`,
          ].filter(Boolean).join(' · '),
        };
      case 'shiftSchemes':
        return {
          id: r.id,
          title: r.name || r.id,
          subtitle: [
            Array.isArray(r.productionSections) && `${toPersianDigits(String(r.productionSections.length))} بخش کاری`,
            Array.isArray(r.shiftAssignments) && `${toPersianDigits(String(r.shiftAssignments.length))} انتساب`,
          ].filter(Boolean).join(' · '),
          meta: r.isActive === false ? 'غیرفعال' : 'فعال',
        };
      case 'contractTemplatesByPeriod':
        return {
          id: 'contract-templates',
          title: 'قالب‌ها و بندهای قرارداد کار دوره',
          subtitle: 'متن معرفی، کارفرما، ساعات کار، مرخصی و بندهای قرارداد',
        };
      case 'digitalMenuByPeriod':
        return {
          id: 'digital-menu',
          title: 'پیکربندی منوی دیجیتال دوره',
          subtitle: 'تنظیمات ظاهر، دسته‌بندی‌ها و نمایش محصولات',
        };
      case 'maintenanceAssetCategories':
        return {
          id: r.id,
          title: r.name || r.code || r.id,
          subtitle: r.code ? `کد: ${r.code}` : r.description,
        };
      case 'maintenanceVendors':
        return {
          id: r.id,
          title: r.name || r.id,
          subtitle: [r.specialty, r.phone].filter(Boolean).join(' · '),
        };
      case 'maintenanceAssets':
        return {
          id: r.id,
          title: r.name || r.assetCode || r.id,
          subtitle: [r.assetCode && `کد اموال: ${r.assetCode}`, r.model, r.criticality && `بحرانیت ${r.criticality}`].filter(Boolean).join(' · '),
        };
      case 'maintenancePmPlans':
        return {
          id: r.id,
          title: r.title || r.code || r.id,
          subtitle: [r.code, Array.isArray(r.checklist) && `${toPersianDigits(r.checklist.length)} آیتم چک‌لیست`].filter(Boolean).join(' · '),
          meta: r.nextDueDate ? toPersianDigits(r.nextDueDate) : undefined,
        };
      case 'maintenanceSpareParts':
        return {
          id: r.id,
          title: r.name || r.code || r.id,
          subtitle: [r.code && `کد: ${r.code}`, r.category].filter(Boolean).join(' · '),
          meta: `${toPersianDigits(r.currentStock ?? 0)} ${r.unit || 'عدد'}`,
        };
      case 'maintenanceRequests':
        return {
          id: r.id,
          title: r.description || r.requestNumber || r.id,
          subtitle: r.reportedAt ? toPersianDigits(r.reportedAt) : undefined,
          meta: r.urgency,
        };
      case 'maintenanceWorkOrders':
        return {
          id: r.id,
          title: r.title || r.workOrderNumber || r.id,
          subtitle: r.scheduledDate ? toPersianDigits(r.scheduledDate) : undefined,
          meta: r.status,
        };
      default:
        return {
          id: r.id,
          title: r.name || r.title || r.itemName || r.employeeCode || r.fiscalYear || r.date || r.id,
          subtitle: r.description || r.date || r.fiscalYear || undefined,
        };
    }
  });
}

function getBusinessSignature(section: CopySectionKey, rec: any): string {
  switch (section) {
    case 'items':
    case 'products':
      return norm(rec.accountId || rec.code || rec.name);
    case 'itemCategories':
    case 'productCategories':
    case 'departments':
    case 'warehouses':
    case 'unitsOfMeasurement':
    case 'packagingTypes':
    case 'customerCategories':
    case 'personnelCategories':
    case 'productionSections':
      return norm(rec.name);
    case 'orgPositions':
      return norm(rec.code || rec.title);
    case 'suppliers':
      return norm(rec.name);
    case 'customers':
      return norm(rec.code || rec.nationalId || rec.name);
    case 'personnel':
      return norm(rec.employeeCode || rec.nationalId || rec.fullName);
    case 'bankAccounts':
      return norm(rec.accountNo || rec.shaba);
    case 'cashDrawers':
      return norm(rec.code || rec.name);
    case 'posTerminals':
      return norm(rec.terminalId);
    case 'cashiers':
      return norm(rec.code || rec.fullName);
    case 'chequeBooks':
      return `${norm(rec.series)}::${rec.startNumber}`;
    case 'productFormulas':
      return `${norm(rec.productId)}::${norm(rec.name || 'اصلی')}`;
    case 'unitConversions':
      return `${norm(rec.rawMaterialId)}::${norm(rec.consumptionUnit)}`;
    case 'salaryBaseRates':
      return norm(rec.year);
    case 'monthlyWorkdaySettings':
      return `${rec.year}-${rec.month}`;
    case 'officialHolidays':
      return norm(rec.date);
    case 'dibalScales':
      return `${rec.scaleId}::${norm(rec.ipAddress)}`;
    case 'dibalPLUs':
      return String(rec.pluCode);
    case 'barcodeSettings':
      return `${norm(rec.prefix)}::${norm(rec.name)}`;
    case 'insuredSalaryItems':
    case 'leaveBuyoutSalaryItems':
    case 'eidiSalaryItems':
    case 'severanceSalaryItems':
    case 'taxableSalaryItems':
      return norm(rec.itemKey || rec.itemName);
    case 'taxExemptions':
      return norm(rec.fiscalYear);
    case 'seniorityRateRules':
      return `${norm(rec.fiscalYear)}::${rec.seniorityYears}`;
    case 'wasteConversionStandards':
      return norm(rec.sourceProductCode || rec.sourceProductId || rec.sourceProductName);
    case 'shiftSchemes':
      return norm(rec.name);
    case 'maintenanceAssetCategories':
    case 'maintenanceSpareParts':
    case 'maintenancePmPlans':
      return norm(rec.code || rec.name || rec.title);
    case 'maintenanceAssets':
      return norm(rec.assetCode || rec.name);
    case 'maintenanceVendors':
      return norm(rec.code || rec.name);
    default:
      return '';
  }
}

/**
 * Executes a controlled cross-period copy with simple sequential ID generation,
 * smart deduplication (append mode) or clean target replacement (replace mode),
 * and automatic foreign-key remapping into the target period.
 */
export function executeCopyFromPeriod(
  db: AppDatabase,
  options: {
    section: CopySectionKey;
    sourcePeriodId: string;
    targetPeriodId: string;
    selectedIds: string[];
    mode: 'append' | 'replace';
  }
): CopyExecutionResult {
  const { section, sourcePeriodId, targetPeriodId, selectedIds, mode } = options;
  const selectedSet = new Set(selectedIds);
  const autoCreatedDeps: string[] = [];

  if (sourcePeriodId === targetPeriodId || selectedSet.size === 0) {
    return { updatedDb: db, copiedCount: 0, skippedCount: 0, autoCreatedDeps };
  }

  // Handle period-scoped singleton configurations first
  if (section === 'payrollCalculationRules') {
    const srcRules = getPeriodPayrollRules(db, sourcePeriodId);
    return {
      updatedDb: setPeriodPayrollRules(db, targetPeriodId, { ...srcRules }),
      copiedCount: 1,
      skippedCount: 0,
      autoCreatedDeps,
    };
  }

  if (section === 'contractTemplatesByPeriod') {
    const srcCfg = db.contractTemplatesByPeriod?.[sourcePeriodId];
    if (!srcCfg || typeof srcCfg !== 'object') {
      return { updatedDb: db, copiedCount: 0, skippedCount: 0, autoCreatedDeps };
    }
    const nextMap = {
      ...(db.contractTemplatesByPeriod || {}),
      [targetPeriodId]: { ...srcCfg },
    };
    return {
      updatedDb: { ...db, contractTemplatesByPeriod: nextMap },
      copiedCount: 1,
      skippedCount: 0,
      autoCreatedDeps,
    };
  }

  if (section === 'digitalMenuByPeriod') {
    const firstPeriodId = db.periods?.[0]?.id || 'p-1';
    const srcCfg =
      db.digitalMenuByPeriod?.[sourcePeriodId] ||
      (sourcePeriodId === firstPeriodId || sourcePeriodId === db.selectedPeriodId ? db.digitalMenu : undefined);
    if (!srcCfg || typeof srcCfg !== 'object') {
      return { updatedDb: db, copiedCount: 0, skippedCount: 0, autoCreatedDeps };
    }
    const clonedCfg = JSON.parse(JSON.stringify(srcCfg));
    const nextMap = {
      ...(db.digitalMenuByPeriod || {}),
      [targetPeriodId]: clonedCfg,
    };
    const updatedDb: AppDatabase = {
      ...db,
      digitalMenuByPeriod: nextMap,
      ...(db.selectedPeriodId === targetPeriodId ? { digitalMenu: clonedCfg } : {}),
    };
    return {
      updatedDb,
      copiedCount: 1,
      skippedCount: 0,
      autoCreatedDeps,
    };
  }

  if (section === 'barcodeSettings') {
    const srcCfg = getPeriodBarcodeSettings(db, sourcePeriodId);
    const tgtCfg = getPeriodBarcodeSettings(db, targetPeriodId);
    const chosen = (srcCfg.profiles || []).filter((p) => selectedSet.has(p.id));
    const baseProfiles = mode === 'replace' ? [] : [...(tgtCfg.profiles || [])];
    const existingSigs = new Set(baseProfiles.map((p) => getBusinessSignature('barcodeSettings', p)));
    const nextBpId = createSimpleIdGenerator(baseProfiles, 'bp');
    let copied = 0;
    let skipped = 0;
    for (const prof of chosen) {
      const sig = getBusinessSignature('barcodeSettings', prof);
      if (mode === 'append' && sig && existingSigs.has(sig)) {
        skipped += 1;
        continue;
      }
      baseProfiles.push({ ...prof, id: nextBpId() });
      if (sig) existingSigs.add(sig);
      copied += 1;
    }
    const nextCfg = {
      ...srcCfg,
      ...tgtCfg,
      defaultWeightedPrefix: mode === 'replace' ? srcCfg.defaultWeightedPrefix : tgtCfg.defaultWeightedPrefix || srcCfg.defaultWeightedPrefix,
      defaultCountPrefix: mode === 'replace' ? srcCfg.defaultCountPrefix : tgtCfg.defaultCountPrefix || srcCfg.defaultCountPrefix,
      profiles: baseProfiles,
    };
    return {
      updatedDb: setPeriodBarcodeSettings(db, targetPeriodId, nextCfg),
      copiedCount: copied,
      skippedCount: skipped,
      autoCreatedDeps,
    };
  }

  if (section === 'personnelCapabilities') {
    // Fully immutable deep clone: NEVER mutate db.personnelCapabilitiesByPeriod, source period maps,
    // or existing db.personnel records in place!
    const existingCapsByPeriod = db.personnelCapabilitiesByPeriod || {};
    const clonedCapsByPeriod: Record<string, Record<string, string[]>> = {};
    for (const [pid, capMap] of Object.entries(existingCapsByPeriod)) {
      if (!capMap || typeof capMap !== 'object') continue;
      const clonedInner: Record<string, string[]> = {};
      for (const [empCode, secIds] of Object.entries(capMap)) {
        clonedInner[empCode] = Array.isArray(secIds) ? [...secIds] : [];
      }
      clonedCapsByPeriod[pid] = clonedInner;
    }

    const sourceCapsMap = clonedCapsByPeriod[sourcePeriodId] || {};
    const nextTargetPeriodCaps: Record<string, string[]> =
      mode === 'replace'
        ? {}
        : Object.fromEntries(
            Object.entries(clonedCapsByPeriod[targetPeriodId] || {}).map(([k, v]) => [k, [...v]])
          );

    // Prepare productionSections remapping from sourcePeriodId -> targetPeriodId (auto-creating missing sections)
    let nextProductionSections = Array.isArray(db.productionSections)
      ? db.productionSections.map((s) => ({ ...s }))
      : [];
    const sourceSections = nextProductionSections.filter((s) => s.periodId === sourcePeriodId);
    const sectionIdRemap = new Map<string, string>();

    const resolveTargetSectionId = (oldSecId: string): string => {
      if (sectionIdRemap.has(oldSecId)) return sectionIdRemap.get(oldSecId)!;
      const srcSec = sourceSections.find((s) => s.id === oldSecId);
      if (!srcSec) return oldSecId;
      const existingTgtSec = nextProductionSections.find(
        (s) => s.periodId === targetPeriodId && norm(s.name) === norm(srcSec.name)
      );
      if (existingTgtSec) {
        sectionIdRemap.set(oldSecId, existingTgtSec.id);
        return existingTgtSec.id;
      }
      const nextSecId = createSimpleIdGenerator(nextProductionSections, getPrefixForCollection('productionSections'))();
      nextProductionSections = [
        ...nextProductionSections,
        { ...srcSec, id: nextSecId, periodId: targetPeriodId },
      ];
      if (!autoCreatedDeps.includes('بخش‌های کاری و تولید')) {
        autoCreatedDeps.push('بخش‌های کاری و تولید');
      }
      sectionIdRemap.set(oldSecId, nextSecId);
      return nextSecId;
    };

    const sourcePersonnel = (db.personnel || []).filter(
      (p) => p && p.periodId === sourcePeriodId && selectedSet.has(p.id)
    );

    const capsByEmployeeCodeToApply = new Map<string, string[]>();
    let copied = 0;
    let skipped = 0;

    for (const srcP of sourcePersonnel) {
      const code = String(srcP.employeeCode || '').trim();
      if (!code) {
        skipped += 1;
        continue;
      }
      const rawSrcCaps =
        Array.isArray(sourceCapsMap[code]) && sourceCapsMap[code].length > 0
          ? sourceCapsMap[code]
          : Array.isArray(srcP.capabilities)
          ? srcP.capabilities
          : [];

      const remappedCaps = Array.from(new Set(rawSrcCaps.map((secId) => resolveTargetSectionId(secId))));
      const hasTargetEmployee = (db.personnel || []).some(
        (tp) => tp && tp.periodId === targetPeriodId && String(tp.employeeCode || '').trim() === code
      );
      if (!hasTargetEmployee) {
        skipped += 1;
        continue;
      }
      if (mode === 'append' && Array.isArray(nextTargetPeriodCaps[code]) && nextTargetPeriodCaps[code].length > 0) {
        skipped += 1;
        continue;
      }
      nextTargetPeriodCaps[code] = [...remappedCaps];
      capsByEmployeeCodeToApply.set(code, [...remappedCaps]);
      copied += 1;
    }

    const nextPersonnel = (db.personnel || []).map((emp) => {
      if (!emp || emp.periodId !== targetPeriodId) return emp;
      const code = String(emp.employeeCode || '').trim();
      if (capsByEmployeeCodeToApply.has(code)) {
        return {
          ...emp,
          capabilities: [...(capsByEmployeeCodeToApply.get(code) || [])],
        };
      }
      if (mode === 'replace') {
        return { ...emp, capabilities: [] };
      }
      return emp;
    });

    clonedCapsByPeriod[targetPeriodId] = nextTargetPeriodCaps;

    const updatedDb: AppDatabase = {
      ...db,
      personnel: nextPersonnel,
      productionSections: nextProductionSections,
      personnelCapabilitiesByPeriod: clonedCapsByPeriod,
      ...(db.selectedPeriodId === targetPeriodId
        ? { personnelCapabilities: nextTargetPeriodCaps }
        : {}),
    };

    return {
      updatedDb,
      copiedCount: copied,
      skippedCount: skipped,
      autoCreatedDeps,
    };
  }

  if (section === 'productionPlanningSettings') {
    const srcCfg = getPeriodProductionSettings(db, sourcePeriodId);
    // Map productIds by matching code/name/accountId in targetPeriodId
    const srcProducts = (db.products || []).filter((p) => p.periodId === sourcePeriodId);
    const tgtProducts = (db.products || []).filter((p) => p.periodId === targetPeriodId);
    const mapProdId = (oldProdId: string) => {
      const sp = srcProducts.find((p) => p.id === oldProdId);
      if (!sp) return oldProdId;
      const tp = tgtProducts.find(
        (p) =>
          (sp.accountId && norm(p.accountId) === norm(sp.accountId)) ||
          (sp.code && norm(p.code) === norm(sp.code)) ||
          norm(p.name) === norm(sp.name)
      );
      return tp ? tp.id : oldProdId;
    };
    const clonedSettings = {
      ...srcCfg,
      periodId: targetPeriodId,
      ovens: (srcCfg.ovens || []).map((o) => ({ ...o })),
      trays: (srcCfg.trays || []).map((t) => ({ ...t })),
      racks: (srcCfg.racks || []).map((r) => ({ ...r })),
      productAssignments: (srcCfg.productAssignments || []).map((pa) => ({
        ...pa,
        productId: mapProdId(pa.productId),
      })),
    };
    return {
      updatedDb: setPeriodProductionSettings(db, targetPeriodId, clonedSettings),
      copiedCount: 1,
      skippedCount: 0,
      autoCreatedDeps,
    };
  }

  // Standard isolated array collection copy
  const working: any = { ...db };
  const allCollection: any[] = Array.isArray(working[section]) ? [...working[section]] : [];
  const firstPeriodId = working.periods?.[0]?.id || 'p-1';
  const sourceRows = allCollection.filter((r) => {
    if (!r || !selectedSet.has(r.id)) return false;
    const itemPeriodId = r.periodId ? String(r.periodId) : firstPeriodId;
    return itemPeriodId === sourcePeriodId;
  });

  if (sourceRows.length === 0) {
    return { updatedDb: db, copiedCount: 0, skippedCount: 0, autoCreatedDeps };
  }

  // Helper to resolve or auto-create dependent master record by name/code in target period
  const ensureTargetRef = (
    depKey: keyof AppDatabase,
    sourceId: string | undefined,
    matchFn: (src: any, tgt: any) => boolean,
    labelFa: string,
    extraTransform?: (src: any) => Record<string, any>
  ): string | undefined => {
    if (!sourceId) return sourceId;
    const depArr: any[] = Array.isArray(working[depKey]) ? working[depKey] : [];
    const srcObj = depArr.find((x) => x && x.id === sourceId);
    if (!srcObj) return sourceId;
    const existingTgt = depArr.find((x) => x && x.periodId === targetPeriodId && matchFn(srcObj, x));
    if (existingTgt) return existingTgt.id;
    const gen = createSimpleIdGenerator(depArr, getPrefixForCollection(depKey));
    const newId = gen();
    const cloned = {
      ...srcObj,
      ...(extraTransform ? extraTransform(srcObj) : {}),
      id: newId,
      periodId: targetPeriodId,
    };
    working[depKey] = [...depArr, cloned];
    if (!autoCreatedDeps.includes(labelFa)) {
      autoCreatedDeps.push(labelFa);
    }
    return newId;
  };

  // Helper to resolve existing reference in target period (without auto-creating heavy docs)
  const findTargetRef = (
    depKey: keyof AppDatabase,
    sourceId: string | undefined,
    matchFn: (src: any, tgt: any) => boolean
  ): string | undefined => {
    if (!sourceId) return sourceId;
    const depArr: any[] = Array.isArray(working[depKey]) ? working[depKey] : [];
    const srcObj = depArr.find((x) => x && x.id === sourceId);
    if (!srcObj) return sourceId;
    const existingTgt = depArr.find((x) => x && x.periodId === targetPeriodId && matchFn(srcObj, x));
    return existingTgt ? existingTgt.id : sourceId;
  };

  const baseCollection =
    mode === 'replace'
      ? allCollection.filter((r) => r?.periodId !== targetPeriodId)
      : [...allCollection];

  const existingTargetRows = baseCollection.filter((r) => r?.periodId === targetPeriodId);
  const existingDedupKeys = new Set<string>();
  for (const r of existingTargetRows) {
    for (const k of getDeduplicationKeys(section, r)) {
      existingDedupKeys.add(k.key);
    }
  }

  // If replacing parent collections that own child rows, also remove target period children
  if (mode === 'replace') {
    if (section === 'chequeBooks') {
      working.chequeLeaves = (working.chequeLeaves || []).filter((l: any) => l?.periodId !== targetPeriodId);
    } else if (section === 'stockCountAudits') {
      working.stockCounts = (working.stockCounts || []).filter((c: any) => c?.periodId !== targetPeriodId);
    } else if (section === 'salesPeriods') {
      working.productSales = (working.productSales || []).filter((s: any) => s?.periodId !== targetPeriodId);
    } else if (section === 'payrollPeriods') {
      working.payrollItems = (working.payrollItems || []).filter((p: any) => p?.periodId !== targetPeriodId);
    }
  }

  const nextId = createSimpleIdGenerator(allCollection, getPrefixForCollection(section));
  const copiedRows: any[] = [];
  const copiedIdMap = new Map<string, string>();
  let skippedCount = 0;

  for (const row of sourceRows) {
    const rowDedupKeys = getDeduplicationKeys(section, row);
    if (mode === 'append' && rowDedupKeys.some((k) => existingDedupKeys.has(k.key))) {
      skippedCount += 1;
      continue;
    }
    rowDedupKeys.forEach((k) => existingDedupKeys.add(k.key));

    const newId = nextId();
    const cloned: any = { ...row, id: newId, periodId: targetPeriodId };

    // Section-specific foreign-key remapping
    if (section === 'items') {
      cloned.categoryId =
        ensureTargetRef('itemCategories', row.categoryId, (s, t) => norm(s.name) === norm(t.name), 'دسته‌بندی کالاها') ||
        row.categoryId;
      if (row.warehouse) {
        cloned.warehouse =
          ensureTargetRef('warehouses', row.warehouse, (s, t) => norm(s.name) === norm(t.name), 'انبارها') ||
          row.warehouse;
      }
      if (row.defaultSupplierId) {
        cloned.defaultSupplierId =
          findTargetRef('suppliers', row.defaultSupplierId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.defaultSupplierId;
      }
    } else if (section === 'productFormulas') {
      cloned.productId =
        findTargetRef(
          'products',
          row.productId,
          (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)
        ) || row.productId;
      const remapIngList = (list: any[]) =>
        list.map((ing) => ({
          ...ing,
          rawMaterialId:
            findTargetRef(
              'items',
              ing.rawMaterialId,
              (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)
            ) || ing.rawMaterialId,
        }));
      if (Array.isArray(row.ingredients)) {
        cloned.ingredients = remapIngList(row.ingredients);
      }
      if (row.batchSpec && Array.isArray(row.batchSpec.ingredients)) {
        cloned.batchSpec = {
          ...row.batchSpec,
          ingredients: remapIngList(row.batchSpec.ingredients),
        };
      }
      if (Array.isArray(row.packagingItems)) {
        cloned.packagingItems = remapIngList(row.packagingItems);
      }
      if (row.productionSectionId) {
        cloned.productionSectionId =
          findTargetRef(
            'productionSections',
            row.productionSectionId,
            (s, t) => norm(s.name) === norm(t.name)
          ) || row.productionSectionId;
      }
      if (Array.isArray(row.stages)) {
        cloned.stages = row.stages.map((st: any) => ({
          ...st,
          ingredients: Array.isArray(st.ingredients) ? remapIngList(st.ingredients) : [],
          linkedWipProductId: st.linkedWipProductId
            ? findTargetRef(
                'products',
                st.linkedWipProductId,
                (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)
              ) || st.linkedWipProductId
            : undefined,
          laborSectionId: st.laborSectionId
            ? findTargetRef(
                'productionSections',
                st.laborSectionId,
                (s, t) => norm(s.name) === norm(t.name)
              ) || st.laborSectionId
            : undefined,
        }));
      }
    } else if (section === 'productCategories') {
      if (row.departmentId) {
        cloned.departmentId = ensureTargetRef(
          'departments',
          row.departmentId,
          (s, t) => norm(s.name) === norm(t.name),
          'دپارتمان‌های تولید'
        );
      }
    } else if (section === 'products') {
      cloned.categoryId =
        ensureTargetRef(
          'productCategories',
          row.categoryId,
          (s, t) => norm(s.name) === norm(t.name),
          'دسته‌بندی محصولات',
          (srcCat) => ({
            departmentId: srcCat.departmentId
              ? ensureTargetRef(
                  'departments',
                  srcCat.departmentId,
                  (s, t) => norm(s.name) === norm(t.name),
                  'دپارتمان‌های تولید'
                )
              : undefined,
          })
        ) || row.categoryId;
    } else if (section === 'suppliers') {
      if (Array.isArray(row.suppliedItemIds)) {
        cloned.suppliedItemIds = row.suppliedItemIds.map(
          (oldItemId: string) =>
            findTargetRef('items', oldItemId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || oldItemId
        );
      }
    } else if (section === 'customers') {
      if (row.categoryId) {
        cloned.categoryId = ensureTargetRef(
          'customerCategories',
          row.categoryId,
          (s, t) => norm(s.name) === norm(t.name),
          'گروه‌های مشتری'
        );
      }
    } else if (section === 'unitConversions') {
      cloned.rawMaterialId =
        findTargetRef('items', row.rawMaterialId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) ||
        row.rawMaterialId;
    } else if (section === 'dailyProductionSegments') {
      cloned.productId =
        findTargetRef('products', row.productId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) ||
        row.productId;
    } else if (section === 'dailyDepartmentOrders') {
      const deptIdRemap = new Map<string, string>();
      if (Array.isArray(row.items)) {
        cloned.items = row.items.map((it: any) => {
          const mappedProdId =
            findTargetRef('products', it.productId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) ||
            it.productId;
          const mappedDeptId =
            it.departmentId && it.departmentId !== 'unassigned'
              ? findTargetRef('departments', it.departmentId, (s, t) => norm(s.name) === norm(t.name)) || it.departmentId
              : it.departmentId;
          if (it.departmentId && mappedDeptId) {
            deptIdRemap.set(it.departmentId, mappedDeptId);
          }
          return {
            ...it,
            productId: mappedProdId,
            departmentId: mappedDeptId,
          };
        });
      }
      if (row.departmentTracking && typeof row.departmentTracking === 'object') {
        const nextTracking: Record<string, any> = {};
        for (const [oldDeptId, rec] of Object.entries(row.departmentTracking as Record<string, any>)) {
          const mappedDeptId =
            deptIdRemap.get(oldDeptId) ||
            (oldDeptId !== 'unassigned'
              ? findTargetRef('departments', oldDeptId, (s, t) => norm(s.name) === norm(t.name)) || oldDeptId
              : oldDeptId);
          nextTracking[mappedDeptId] = rec && typeof rec === 'object'
            ? { ...rec, departmentId: mappedDeptId }
            : rec;
        }
        cloned.departmentTracking = nextTracking;
      }
    } else if (section === 'posTerminals') {
      cloned.bankAccountId =
        ensureTargetRef('bankAccounts', row.bankAccountId, (s, t) => norm(s.accountNo) === norm(t.accountNo), 'حساب‌های بانکی') ||
        row.bankAccountId;
      if (row.cashDrawerId) {
        cloned.cashDrawerId = ensureTargetRef(
          'cashDrawers',
          row.cashDrawerId,
          (s, t) => norm(s.code || s.name) === norm(t.code || t.name),
          'صندوق‌ها'
        );
      }
    } else if (section === 'cashiers') {
      if (row.defaultCashDrawerId) {
        cloned.defaultCashDrawerId = ensureTargetRef(
          'cashDrawers',
          row.defaultCashDrawerId,
          (s, t) => norm(s.code || s.name) === norm(t.code || t.name),
          'صندوق‌ها'
        );
      }
    } else if (section === 'cashDrawers') {
      if (row.cashierId) {
        cloned.cashierId = findTargetRef('cashiers', row.cashierId, (s, t) => norm(s.code || s.fullName) === norm(t.code || t.fullName));
      }
    } else if (section === 'chequeBooks') {
      cloned.bankAccountId =
        ensureTargetRef('bankAccounts', row.bankAccountId, (s, t) => norm(s.accountNo) === norm(t.accountNo), 'حساب‌های بانکی') ||
        row.bankAccountId;
    } else if (section === 'personnel') {
      if (row.personnelCategoryId) {
        cloned.personnelCategoryId = ensureTargetRef(
          'personnelCategories',
          row.personnelCategoryId,
          (s, t) => norm(s.name) === norm(t.name),
          'دسته‌بندی پرسنل'
        );
      }
      if (row.fixedShiftId) {
        cloned.fixedShiftId = findTargetRef('productionSections', row.fixedShiftId, (s, t) => norm(s.name) === norm(t.name));
      }
      if (row.insuranceSortOrder !== undefined && row.insuranceSortOrder !== null && Number.isFinite(Number(row.insuranceSortOrder)) && Number(row.insuranceSortOrder) > 0) {
        cloned.insuranceSortOrder = Math.floor(Number(row.insuranceSortOrder));
      }
      if (row.samanSortOrder !== undefined && row.samanSortOrder !== null && Number.isFinite(Number(row.samanSortOrder)) && Number(row.samanSortOrder) > 0) {
        cloned.samanSortOrder = Math.floor(Number(row.samanSortOrder));
      }
    } else if (section === 'personnelAllocations') {
      cloned.departmentCategoryId =
        ensureTargetRef('departments', row.departmentCategoryId, (s, t) => norm(s.name) === norm(t.name), 'دپارتمان‌های تولید') ||
        row.departmentCategoryId;
      if (row.productionSectionId) {
        cloned.productionSectionId =
          findTargetRef('productionSections', row.productionSectionId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.productionSectionId;
      }
      if (row.sharePercent !== undefined) {
        cloned.sharePercent = row.sharePercent;
      }
    } else if (section === 'personnelContracts') {
      if (row.positionId) {
        cloned.positionId =
          findTargetRef('orgPositions', row.positionId, (s, t) => norm(s.code || s.title) === norm(t.code || t.title)) ||
          row.positionId;
      }
    } else if (section === 'orgPositions') {
      if (row.departmentId) {
        cloned.departmentId =
          ensureTargetRef('departments', row.departmentId, (s, t) => norm(s.name) === norm(t.name), 'دپارتمان‌های تولید') ||
          row.departmentId;
      }
      if (row.productionSectionId) {
        cloned.productionSectionId =
          findTargetRef('productionSections', row.productionSectionId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.productionSectionId;
      }
      cloned.updatedAt = new Date().toISOString();
    } else if (section === 'productionSections') {
      if (row.departmentCategoryId) {
        cloned.departmentCategoryId = ensureTargetRef(
          'departments',
          row.departmentCategoryId,
          (s, t) => norm(s.name) === norm(t.name),
          'دپارتمان‌های تولید'
        );
      }
    } else if (section === 'shiftAssignments') {
      cloned.shiftId = findTargetRef('productionSections', row.shiftId, (s, t) => norm(s.name) === norm(t.name)) || row.shiftId;
      cloned.deptId =
        findTargetRef('productionSections', row.deptId, (s, t) => norm(s.name) === norm(t.name)) || row.deptId;
    } else if (section === 'dibalPLUs') {
      if (row.productId) {
        cloned.productId = findTargetRef('products', row.productId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name));
      }
      if (row.itemId) {
        cloned.itemId = findTargetRef('items', row.itemId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name));
      }
    } else if (section === 'procurementOrders') {
      if (row.supplierId) {
        cloned.supplierId = findTargetRef('suppliers', row.supplierId, (s, t) => norm(s.name) === norm(t.name)) || row.supplierId;
      }
      if (Array.isArray(row.items)) {
        cloned.items = row.items.map((it: any) => ({
          ...it,
          rawMaterialId: it.rawMaterialId
            ? findTargetRef('items', it.rawMaterialId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) || it.rawMaterialId
            : it.rawMaterialId,
          productId: it.productId
            ? findTargetRef('products', it.productId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) || it.productId
            : it.productId,
          supplierId: it.supplierId
            ? findTargetRef('suppliers', it.supplierId, (s, t) => norm(s.name) === norm(t.name)) || it.supplierId
            : it.supplierId,
        }));
      }
      cloned.isActive = true;
      delete cloned.deactivatedAt;
      delete cloned.deactivationReason;
      delete cloned.reopenedAt;
      delete cloned.reopenedBy;
    } else if (section === 'purchaseInvoices') {
      if (row.supplierId) {
        cloned.supplierId = findTargetRef('suppliers', row.supplierId, (s, t) => norm(s.name) === norm(t.name)) || row.supplierId;
      }
      if (Array.isArray(row.items)) {
        cloned.items = row.items.map((it: any) => ({
          ...it,
          itemId: it.itemId
            ? findTargetRef('items', it.itemId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) || it.itemId
            : it.itemId,
        }));
      }
    } else if (section === 'customerProductionOrders') {
      if (row.customerId) {
        cloned.customerId = findTargetRef('customers', row.customerId, (s, t) => norm(s.code || s.nationalId || s.name) === norm(t.code || t.nationalId || t.name)) || row.customerId;
      }
      if (row.customerCategoryId) {
        cloned.customerCategoryId = findTargetRef('customerCategories', row.customerCategoryId, (s, t) => norm(s.name) === norm(t.name)) || row.customerCategoryId;
      }
      if (Array.isArray(row.items)) {
        cloned.items = row.items.map((it: any) => ({
          ...it,
          productId: it.productId
            ? findTargetRef('products', it.productId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) || it.productId
            : it.productId,
          departmentId:
            it.departmentId && it.departmentId !== 'unassigned'
              ? findTargetRef('departments', it.departmentId, (s, t) => norm(s.name) === norm(t.name)) || it.departmentId
              : it.departmentId,
        }));
      }
      if (Array.isArray(row.prepaymentLines)) {
        cloned.prepaymentLines = row.prepaymentLines.map((pl: any) => ({
          ...pl,
          cashDrawerId: pl.cashDrawerId
            ? findTargetRef('cashDrawers', pl.cashDrawerId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || pl.cashDrawerId
            : pl.cashDrawerId,
          posTerminalId: pl.posTerminalId
            ? findTargetRef('posTerminals', pl.posTerminalId, (s, t) => norm(s.terminalId) === norm(t.terminalId)) || pl.posTerminalId
            : pl.posTerminalId,
          bankAccountId: pl.bankAccountId
            ? findTargetRef('bankAccounts', pl.bankAccountId, (s, t) => norm(s.accountNo || s.shaba) === norm(t.accountNo || t.shaba)) || pl.bankAccountId
            : pl.bankAccountId,
        }));
      }
      delete cloned.treasuryReceiptId;
      delete cloned.treasuryReceiptNo;
      if (cloned.status === 'delivered') {
        cloned.status = 'registered';
      }
    } else if (section === 'treasuryReceipts') {
      if (row.counterpartyId) {
        if (row.counterpartyType === 'customer') {
          cloned.counterpartyId = findTargetRef('customers', row.counterpartyId, (s, t) => norm(s.code || s.nationalId || s.name) === norm(t.code || t.nationalId || t.name)) || row.counterpartyId;
        } else if (row.counterpartyType === 'supplier') {
          cloned.counterpartyId = findTargetRef('suppliers', row.counterpartyId, (s, t) => norm(s.name) === norm(t.name)) || row.counterpartyId;
        } else if (row.counterpartyType === 'personnel') {
          cloned.counterpartyId = findTargetRef('personnel', row.counterpartyId, (s, t) => norm(s.employeeCode || s.nationalId || s.fullName) === norm(t.employeeCode || t.nationalId || t.fullName)) || row.counterpartyId;
        }
      }
      if (row.cashDrawerId) {
        cloned.cashDrawerId = findTargetRef('cashDrawers', row.cashDrawerId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || row.cashDrawerId;
      }
      if (row.posTerminalId) {
        cloned.posTerminalId = findTargetRef('posTerminals', row.posTerminalId, (s, t) => norm(s.terminalId) === norm(t.terminalId)) || row.posTerminalId;
      }
      if (row.bankAccountId) {
        cloned.bankAccountId = findTargetRef('bankAccounts', row.bankAccountId, (s, t) => norm(s.accountNo || s.shaba) === norm(t.accountNo || t.shaba)) || row.bankAccountId;
      }
      if (row.cashierId) {
        cloned.cashierId = findTargetRef('cashiers', row.cashierId, (s, t) => norm(s.code || s.fullName) === norm(t.code || t.fullName)) || row.cashierId;
      }
      if (Array.isArray(row.paymentLines)) {
        cloned.paymentLines = row.paymentLines.map((pl: any) => ({
          ...pl,
          cashDrawerId: pl.cashDrawerId
            ? findTargetRef('cashDrawers', pl.cashDrawerId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || pl.cashDrawerId
            : pl.cashDrawerId,
          posTerminalId: pl.posTerminalId
            ? findTargetRef('posTerminals', pl.posTerminalId, (s, t) => norm(s.terminalId) === norm(t.terminalId)) || pl.posTerminalId
            : pl.posTerminalId,
          bankAccountId: pl.bankAccountId
            ? findTargetRef('bankAccounts', pl.bankAccountId, (s, t) => norm(s.accountNo || s.shaba) === norm(t.accountNo || t.shaba)) || pl.bankAccountId
            : pl.bankAccountId,
        }));
      }
      delete cloned.linkedAccountingVoucherId;
    } else if (section === 'treasuryPayments') {
      if (row.beneficiaryId) {
        if (row.beneficiaryType === 'supplier') {
          cloned.beneficiaryId = findTargetRef('suppliers', row.beneficiaryId, (s, t) => norm(s.name) === norm(t.name)) || row.beneficiaryId;
        } else if (row.beneficiaryType === 'customer') {
          cloned.beneficiaryId = findTargetRef('customers', row.beneficiaryId, (s, t) => norm(s.code || s.nationalId || s.name) === norm(t.code || t.nationalId || t.name)) || row.beneficiaryId;
        } else if (row.beneficiaryType === 'personnel') {
          cloned.beneficiaryId = findTargetRef('personnel', row.beneficiaryId, (s, t) => norm(s.employeeCode || s.nationalId || s.fullName) === norm(t.employeeCode || t.nationalId || t.fullName)) || row.beneficiaryId;
        }
      }
      if (row.cashDrawerId) {
        cloned.cashDrawerId = findTargetRef('cashDrawers', row.cashDrawerId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || row.cashDrawerId;
      }
      if (row.bankAccountId) {
        cloned.bankAccountId = findTargetRef('bankAccounts', row.bankAccountId, (s, t) => norm(s.accountNo || s.shaba) === norm(t.accountNo || t.shaba)) || row.bankAccountId;
      }
      if (row.cashierId) {
        cloned.cashierId = findTargetRef('cashiers', row.cashierId, (s, t) => norm(s.code || s.fullName) === norm(t.code || t.fullName)) || row.cashierId;
      }
      if (row.chequeDetails && row.chequeDetails.chequeBookId) {
        const mappedBookId =
          findTargetRef('chequeBooks', row.chequeDetails.chequeBookId, (s, t) => norm(s.series) === norm(t.series) && s.startNumber === t.startNumber) ||
          row.chequeDetails.chequeBookId;
        cloned.chequeDetails = {
          ...row.chequeDetails,
          chequeBookId: mappedBookId,
          ...(mappedBookId !== row.chequeDetails.chequeBookId ? { chequeLeafId: undefined } : {}),
        };
      }
    } else if (section === 'wasteConversionStandards') {
      if (row.sourceProductId) {
        cloned.sourceProductId =
          findTargetRef('products', row.sourceProductId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) ||
          row.sourceProductId;
      }
      if (row.defaultTargetId) {
        const targetDep = row.defaultTargetKind === 'item' ? 'items' : 'products';
        cloned.defaultTargetId =
          findTargetRef(targetDep, row.defaultTargetId, (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)) ||
          row.defaultTargetId;
      }
      if (row.defaultTargetWarehouseId) {
        cloned.defaultTargetWarehouseId =
          findTargetRef('warehouses', row.defaultTargetWarehouseId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.defaultTargetWarehouseId;
      }
    } else if (section === 'shiftSchemes') {
      if (Array.isArray(row.productionSections)) {
        cloned.productionSections = row.productionSections.map((ps: any) => ({
          ...ps,
          departmentCategoryId: ps.departmentCategoryId
            ? findTargetRef('departments', ps.departmentCategoryId, (s, t) => norm(s.name) === norm(t.name)) || ps.departmentCategoryId
            : ps.departmentCategoryId,
        }));
      }
      if (Array.isArray(row.shiftAssignments)) {
        cloned.shiftAssignments = row.shiftAssignments.map((sa: any) => ({
          ...sa,
          shiftId: sa.shiftId
            ? findTargetRef('productionSections', sa.shiftId, (s, t) => norm(s.name) === norm(t.name)) || sa.shiftId
            : sa.shiftId,
          deptId: sa.deptId
            ? findTargetRef('productionSections', sa.deptId, (s, t) => norm(s.name) === norm(t.name)) || sa.deptId
            : sa.deptId,
        }));
      }
    } else if (section === 'maintenanceAssets') {
      if (row.categoryId) {
        cloned.categoryId =
          ensureTargetRef('maintenanceAssetCategories', row.categoryId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name), 'دسته‌بندی تجهیزات') ||
          row.categoryId;
      }
      if (row.departmentId) {
        cloned.departmentId =
          ensureTargetRef('departments', row.departmentId, (s, t) => norm(s.name) === norm(t.name), 'دپارتمان‌های تولید') ||
          row.departmentId;
      }
      if (row.vendorId) {
        cloned.vendorId =
          findTargetRef('maintenanceVendors', row.vendorId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) ||
          row.vendorId;
      }
      // Preserve stable QR payload so physical labels keep working after period transition
      cloned.qrPayload = row.qrPayload || `gatan:asset:${row.assetCode || row.id}`;
      cloned.updatedAt = new Date().toISOString();
    } else if (section === 'maintenancePmPlans') {
      const targetPeriodObj = (db.periods || []).find((p) => p.id === targetPeriodId);
      const targetStartDate = targetPeriodObj?.startDate || row.nextDueDate;
      if (row.assetId) {
        cloned.assetId =
          findTargetRef('maintenanceAssets', row.assetId, (s, t) => norm(s.assetCode || s.name) === norm(t.assetCode || t.name)) ||
          row.assetId;
      }
      if (row.categoryId) {
        cloned.categoryId =
          findTargetRef('maintenanceAssetCategories', row.categoryId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) ||
          row.categoryId;
      }
      if (row.departmentId) {
        cloned.departmentId =
          findTargetRef('departments', row.departmentId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.departmentId;
      }
      if (row.assignedPersonnelId) {
        cloned.assignedPersonnelId =
          findTargetRef('personnel', row.assignedPersonnelId, (s, t) => norm(s.employeeCode || s.nationalId || s.fullName) === norm(t.employeeCode || t.nationalId || t.fullName)) ||
          row.assignedPersonnelId;
      }
      // Auto-reset first due date to target period start date
      cloned.nextDueDate = targetStartDate;
      cloned.lastCompletedDate = undefined;
      cloned.updatedAt = new Date().toISOString();
    } else if (section === 'maintenanceSpareParts') {
      // Carry ending stock of source period as opening balance of target period
      const srcMoves: any[] = (Array.isArray(db.maintenancePartMovements) ? db.maintenancePartMovements : []).filter(
        (m: any) => m && m.periodId === sourcePeriodId && m.sparePartId === row.id
      );
      let endingStock = Number(row.currentStock || 0);
      if (srcMoves.length > 0) {
        endingStock = srcMoves.reduce((acc: number, m: any) => {
          const q = Number(m.quantity || 0);
          if (m.type === 'opening' || m.type === 'purchase' || m.type === 'adjustment_in') return acc + q;
          if (m.type === 'work_order' || m.type === 'adjustment_out') return acc - q;
          return acc;
        }, 0);
        if (endingStock < 0) endingStock = 0;
      }
      cloned.currentStock = endingStock;
      cloned.unitCost = Math.max(0, Math.round(Number(row.unitCost || 0)));
      cloned.updatedAt = new Date().toISOString();
      if (endingStock > 0) {
        const targetPeriodObj = (db.periods || []).find((p) => p.id === targetPeriodId);
        const existingMoves: any[] = Array.isArray(working.maintenancePartMovements)
          ? [...working.maintenancePartMovements]
          : [];
        const nextMoveId = createSimpleIdGenerator(existingMoves, 'mpmv');
        existingMoves.push({
          id: nextMoveId(),
          periodId: targetPeriodId,
          sparePartId: newId,
          type: 'opening',
          quantity: endingStock,
          unitCost: cloned.unitCost,
          totalCost: Math.round(endingStock * cloned.unitCost),
          date: targetPeriodObj?.startDate || '1405/01/01',
          referenceNo: `OPN-MSP-${sourcePeriodId}`,
          notes: `موجودی افتتاحیه منتقل‌شده از دوره قبل (${sourcePeriodId})`,
          createdBy: 'سیستم (ابتدای دوره)',
          createdAt: new Date().toISOString(),
        });
        working.maintenancePartMovements = existingMoves;
      }
    } else if (section === 'maintenanceRequests') {
      // Only transfer unfinished requests
      if (row.status === 'resolved' || row.status === 'rejected' || row.status === 'converted') {
        skippedCount += 1;
        continue;
      }
      if (row.assetId) {
        cloned.assetId =
          findTargetRef('maintenanceAssets', row.assetId, (s, t) => norm(s.assetCode || s.name) === norm(t.assetCode || t.name)) ||
          row.assetId;
      }
      if (row.departmentId) {
        cloned.departmentId =
          findTargetRef('departments', row.departmentId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.departmentId;
      }
      cloned.workOrderId = undefined;
      cloned.updatedAt = new Date().toISOString();
    } else if (section === 'maintenanceWorkOrders') {
      // Only transfer open / unfinished work orders
      if (row.status === 'closed' || row.status === 'cancelled') {
        skippedCount += 1;
        continue;
      }
      if (row.assetId) {
        cloned.assetId =
          findTargetRef('maintenanceAssets', row.assetId, (s, t) => norm(s.assetCode || s.name) === norm(t.assetCode || t.name)) ||
          row.assetId;
      }
      if (row.departmentId) {
        cloned.departmentId =
          findTargetRef('departments', row.departmentId, (s, t) => norm(s.name) === norm(t.name)) ||
          row.departmentId;
      }
      if (row.vendorId) {
        cloned.vendorId =
          findTargetRef('maintenanceVendors', row.vendorId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) ||
          row.vendorId;
      }
      if (row.assignedPersonnelId) {
        cloned.assignedPersonnelId =
          findTargetRef('personnel', row.assignedPersonnelId, (s, t) => norm(s.employeeCode || s.nationalId || s.fullName) === norm(t.employeeCode || t.nationalId || t.fullName)) ||
          row.assignedPersonnelId;
      }
      // Reset consumed parts/costs on carried-over open WO to avoid double-counting prior period stock deductions
      cloned.consumedParts = [];
      cloned.partsCost = 0;
      cloned.totalCost = Math.round(Number(row.laborCost || 0) + Number(row.vendorCost || 0));
      cloned.requestId = undefined;
      cloned.pmPlanId = undefined;
      cloned.updatedAt = new Date().toISOString();
    }

    copiedRows.push(cloned);
    copiedIdMap.set(row.id, newId);
  }

  // Second pass for self-referencing parent/sub-item hierarchy (`parentItemId`)
  if (section === 'items' && copiedRows.length > 0) {
    for (const row of copiedRows) {
      if (row.parentItemId) {
        if (copiedIdMap.has(row.parentItemId)) {
          row.parentItemId = copiedIdMap.get(row.parentItemId)!;
        } else {
          row.parentItemId =
            findTargetRef(
              'items',
              row.parentItemId,
              (s, t) => norm(s.accountId || s.code || s.name) === norm(t.accountId || t.code || t.name)
            ) || row.parentItemId;
        }
      }
      if (Array.isArray(row.formulaBackupRefs) && row.formulaBackupRefs.length > 0) {
        row.formulaBackupRefs = row.formulaBackupRefs.map((ref: any) => ({
          ...ref,
          replacedWithParentId: copiedIdMap.get(ref.replacedWithParentId) || ref.replacedWithParentId,
        }));
      }
    }
  }

  // Second-pass parentId remap for copied orgPositions (so parent hierarchy is preserved in target period)
  if (section === 'orgPositions' && copiedIdMap.size > 0) {
    for (const row of copiedRows) {
      if (row.parentId) {
        if (copiedIdMap.has(row.parentId)) {
          row.parentId = copiedIdMap.get(row.parentId)!;
        } else {
          const mappedParent = findTargetRef(
            'orgPositions',
            row.parentId,
            (s, t) => norm(s.code || s.title) === norm(t.code || t.title)
          );
          row.parentId = mappedParent && mappedParent !== row.parentId ? mappedParent : undefined;
        }
      }
    }
  }

  working[section] = [...baseCollection, ...copiedRows];

  // Copy child collections for composite parents
  if (copiedIdMap.size > 0) {
    if (section === 'chequeBooks') {
      const existingLeaves: any[] = Array.isArray(working.chequeLeaves) ? [...working.chequeLeaves] : [];
      const nextLeafId = createSimpleIdGenerator(existingLeaves, 'leaf');
      const newBookMap = new Map(copiedRows.map((b) => [b.id, b]));
      const srcLeaves = (db.chequeLeaves || []).filter((l) => copiedIdMap.has(l.chequeBookId));
      const clonedLeaves = srcLeaves.map((leaf) => {
        const newBookId = copiedIdMap.get(leaf.chequeBookId)!;
        const newBook = newBookMap.get(newBookId);
        return {
          ...leaf,
          id: nextLeafId(),
          periodId: targetPeriodId,
          chequeBookId: newBookId,
          bankAccountId: newBook?.bankAccountId || leaf.bankAccountId,
        };
      });
      working.chequeLeaves = [...existingLeaves, ...clonedLeaves];
    } else if (section === 'stockCountAudits') {
      const existingCounts: any[] = Array.isArray(working.stockCounts) ? [...working.stockCounts] : [];
      const nextScId = createSimpleIdGenerator(existingCounts, 'sc');
      const srcCounts = (db.stockCounts || []).filter((c) => copiedIdMap.has(c.auditId));
      const clonedCounts = srcCounts.map((c) => ({
        ...c,
        id: nextScId(),
        periodId: targetPeriodId,
        auditId: copiedIdMap.get(c.auditId)!,
        itemId:
          c.entityKind === 'product'
            ? findTargetRef('products', c.itemId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || c.itemId
            : findTargetRef('items', c.itemId, (s, t) => norm(s.code || s.name) === norm(t.code || t.name)) || c.itemId,
      }));
      working.stockCounts = [...existingCounts, ...clonedCounts];
    } else if (section === 'salesPeriods') {
      const existingSales: any[] = Array.isArray(working.productSales) ? [...working.productSales] : [];
      const nextSaleId = createSimpleIdGenerator(existingSales, 'sale');
      const srcSales = (db.productSales || []).filter((s) => copiedIdMap.has(s.salesPeriodId));
      const clonedSales = srcSales.map((s) => ({
        ...s,
        id: nextSaleId(),
        periodId: targetPeriodId,
        salesPeriodId: copiedIdMap.get(s.salesPeriodId)!,
        productId:
          findTargetRef('products', s.productId, (sp, tp) => norm(sp.code || sp.name) === norm(tp.code || tp.name)) ||
          s.productId,
      }));
      working.productSales = [...existingSales, ...clonedSales];
    } else if (section === 'payrollPeriods') {
      const existingPi: any[] = Array.isArray(working.payrollItems) ? [...working.payrollItems] : [];
      const nextPiId = createSimpleIdGenerator(existingPi, 'pi');
      const srcPi = (db.payrollItems || []).filter((pi) => pi.payrollPeriodId && copiedIdMap.has(pi.payrollPeriodId));
      const clonedPi = srcPi.map((pi) => ({
        ...pi,
        id: nextPiId(),
        periodId: targetPeriodId,
        payrollPeriodId: copiedIdMap.get(pi.payrollPeriodId!)!,
      }));
      working.payrollItems = [...existingPi, ...clonedPi];
    }
  }

  return {
    updatedDb: working as AppDatabase,
    copiedCount: copiedRows.length,
    skippedCount,
    autoCreatedDeps,
  };
}

/**
 * Copies selected records of a section from a completely separate source branch database
 * into the active branch database's target period while preserving strict branch & period isolation.
 */
export function executeCopyFromAnotherBranch(
  sourceDb: AppDatabase,
  targetDb: AppDatabase,
  options: {
    section: CopySectionKey;
    sourcePeriodId: string;
    targetPeriodId: string;
    selectedIds: string[];
    mode: 'append' | 'replace';
  }
): CopyExecutionResult {
  const VIRTUAL_PERIOD = '__cross_branch_copy_src__';
  const staged: any = { ...targetDb };

  // Stage every array collection from sourceDb that belongs to sourcePeriodId
  const allKeys = new Set<string>([
    ...Object.keys(sourceDb || {}),
    ...Object.keys(targetDb || {}),
  ]);
  const stagedArrayKeys: string[] = [];

  for (const key of allKeys) {
    if (key === 'periods' || key === 'users' || key === 'roles' || key === 'syncLogs') continue;
    const srcVal = (sourceDb as any)?.[key];
    if (!Array.isArray(srcVal)) continue;

    const srcMatching = srcVal
      .filter((r: any) => r && typeof r === 'object' && r.periodId === options.sourcePeriodId)
      .map((r: any) => ({ ...r, periodId: VIRTUAL_PERIOD }));

    if (srcMatching.length > 0) {
      const tgtArr = Array.isArray((targetDb as any)?.[key]) ? (targetDb as any)[key] : [];
      staged[key] = [...tgtArr, ...srcMatching];
      stagedArrayKeys.push(key);
    }
  }

  // Stage period-scoped singleton configurations
  staged.barcodeSettingsByPeriod = {
    ...(targetDb.barcodeSettingsByPeriod || {}),
    [VIRTUAL_PERIOD]: getPeriodBarcodeSettings(sourceDb, options.sourcePeriodId),
  };
  staged.productionPlanningSettingsByPeriod = {
    ...(targetDb.productionPlanningSettingsByPeriod || {}),
    [VIRTUAL_PERIOD]: getPeriodProductionSettings(sourceDb, options.sourcePeriodId),
  };
  staged.payrollCalculationRulesByPeriod = {
    ...(targetDb.payrollCalculationRulesByPeriod || {}),
    [VIRTUAL_PERIOD]: getPeriodPayrollRules(sourceDb, options.sourcePeriodId),
  };
  if (sourceDb.contractTemplatesByPeriod?.[options.sourcePeriodId]) {
    staged.contractTemplatesByPeriod = {
      ...(targetDb.contractTemplatesByPeriod || {}),
      [VIRTUAL_PERIOD]: sourceDb.contractTemplatesByPeriod[options.sourcePeriodId],
    };
  }
  const srcDigitalMenu =
    sourceDb.digitalMenuByPeriod?.[options.sourcePeriodId] ||
    (options.sourcePeriodId === (sourceDb.periods?.[0]?.id || 'p-1') || options.sourcePeriodId === sourceDb.selectedPeriodId
      ? sourceDb.digitalMenu
      : undefined);
  if (srcDigitalMenu) {
    staged.digitalMenuByPeriod = {
      ...(targetDb.digitalMenuByPeriod || {}),
      [VIRTUAL_PERIOD]: srcDigitalMenu,
    };
  }

  const result = executeCopyFromPeriod(staged as AppDatabase, {
    section: options.section,
    sourcePeriodId: VIRTUAL_PERIOD,
    targetPeriodId: options.targetPeriodId,
    selectedIds: options.selectedIds,
    mode: options.mode,
  });

  // Clean up all virtual staged records from the resulting target database
  const cleaned: any = { ...result.updatedDb };
  for (const key of stagedArrayKeys) {
    if (Array.isArray(cleaned[key])) {
      cleaned[key] = cleaned[key].filter((r: any) => !r || r.periodId !== VIRTUAL_PERIOD);
    }
  }
  if (cleaned.barcodeSettingsByPeriod) {
    const nextMap = { ...cleaned.barcodeSettingsByPeriod };
    delete nextMap[VIRTUAL_PERIOD];
    cleaned.barcodeSettingsByPeriod = nextMap;
  }
  if (cleaned.productionPlanningSettingsByPeriod) {
    const nextMap = { ...cleaned.productionPlanningSettingsByPeriod };
    delete nextMap[VIRTUAL_PERIOD];
    cleaned.productionPlanningSettingsByPeriod = nextMap;
  }
  if (cleaned.payrollCalculationRulesByPeriod) {
    const nextMap = { ...cleaned.payrollCalculationRulesByPeriod };
    delete nextMap[VIRTUAL_PERIOD];
    cleaned.payrollCalculationRulesByPeriod = nextMap;
  }
  if (cleaned.contractTemplatesByPeriod) {
    const nextMap = { ...cleaned.contractTemplatesByPeriod };
    delete nextMap[VIRTUAL_PERIOD];
    cleaned.contractTemplatesByPeriod = nextMap;
  }
  if (cleaned.digitalMenuByPeriod) {
    const nextMap = { ...cleaned.digitalMenuByPeriod };
    delete nextMap[VIRTUAL_PERIOD];
    cleaned.digitalMenuByPeriod = nextMap;
  }

  return {
    ...result,
    updatedDb: cleaned as AppDatabase,
  };
}

// ==================== FULL PERIOD-TO-PERIOD COPY ORCHESTRATOR ====================

export type FullPeriodCopyScope = 'all' | 'master_only';

export const MASTER_DATA_COPY_SECTIONS: CopySectionKey[] = [
  'unitsOfMeasurement',
  'warehouses',
  'itemCategories',
  'packagingTypes',
  'departments',
  'productCategories',
  'customerCategories',
  'personnelCategories',
  'productionSections',
  'orgPositions',
  'suppliers',
  'items',
  'products',
  'customers',
  'unitConversions',
  'productFormulas',
  'dailyProductionSegments',
  'barcodeSettings',
  'productionPlanningSettings',
  'bankAccounts',
  'cashDrawers',
  'cashiers',
  'posTerminals',
  'chequeBooks',
  'personnel',
  'personnelCapabilities',
  'personnelContracts',
  'personnelAllocations',
  'salaryBaseRates',
  'monthlyWorkdaySettings',
  'officialHolidays',
  'payrollCalculationRules',
  'taxExemptions',
  'taxBrackets',
  'seniorityRateRules',
  'insuredSalaryItems',
  'leaveBuyoutSalaryItems',
  'eidiSalaryItems',
  'severanceSalaryItems',
  'taxableSalaryItems',
  'periodOverheads',
  'dibalScales',
  'dibalPLUs',
  'wasteConversionStandards',
  'shiftSchemes',
  'contractTemplatesByPeriod',
  'digitalMenuByPeriod',
  'maintenanceAssetCategories',
  'maintenanceVendors',
  'maintenanceAssets',
  'maintenancePmPlans',
  'maintenanceSpareParts',
];

export const OPERATIONAL_COPY_SECTIONS: CopySectionKey[] = [
  'purchaseInvoices',
  'stockCountAudits',
  'customerProductionOrders',
  'salesPeriods',
  'salesTransactions',
  'productionPlanningOrders',
  'dailyDepartmentOrders',
  'procurementOrders',
  'treasuryReceipts',
  'treasuryPayments',
  'barterTransactions',
  'counterpartySettlements',
  'cashierShiftCloseouts',
  'shiftAssignments',
  'payrollPeriods',
  'attendanceRecords',
  'personnelSettlements',
  'dibalTickets',
];

export const ALL_PERIOD_COPY_SECTIONS: CopySectionKey[] = [
  ...MASTER_DATA_COPY_SECTIONS,
  ...OPERATIONAL_COPY_SECTIONS,
];

export interface PeriodRecordSummary {
  totalRecords: number;
  masterRecords: number;
  operationalRecords: number;
  activeSectionCount: number;
}

export function getPeriodRecordSummary(db: AppDatabase, periodId: string): PeriodRecordSummary {
  if (!periodId) {
    return { totalRecords: 0, masterRecords: 0, operationalRecords: 0, activeSectionCount: 0 };
  }
  let masterRecords = 0;
  let operationalRecords = 0;
  let activeSectionCount = 0;

  for (const sec of MASTER_DATA_COPY_SECTIONS) {
    const cnt = getCopyPreviewItems(db, sec, periodId).length;
    if (cnt > 0) {
      masterRecords += cnt;
      activeSectionCount += 1;
    }
  }
  for (const sec of OPERATIONAL_COPY_SECTIONS) {
    const cnt = getCopyPreviewItems(db, sec, periodId).length;
    if (cnt > 0) {
      operationalRecords += cnt;
      activeSectionCount += 1;
    }
  }
  const eodCount = (db.endOfDaySurplusRecords || []).filter((r) => r?.periodId === periodId).length;
  if (eodCount > 0) {
    operationalRecords += eodCount;
    activeSectionCount += 1;
  }

  return {
    totalRecords: masterRecords + operationalRecords,
    masterRecords,
    operationalRecords,
    activeSectionCount,
  };
}

export interface FullPeriodCopyResult {
  updatedDb: AppDatabase;
  totalCopiedCount: number;
  totalSkippedCount: number;
  sectionsCopiedCount: number;
  sectionBreakdown: Array<{ section: string; title: string; copied: number; skipped: number }>;
}

/**
 * Copies an entire fiscal/time period into another period in topological dependency order,
 * preserving parent/sub-item links, BOM formula references, categories, warehouses, and child rows.
 */
export function executeFullPeriodCopy(
  db: AppDatabase,
  options: {
    sourcePeriodId: string;
    targetPeriodId: string;
    scope: FullPeriodCopyScope;
    mode: 'replace' | 'append';
  }
): FullPeriodCopyResult {
  const { sourcePeriodId, targetPeriodId, scope, mode } = options;
  if (!sourcePeriodId || !targetPeriodId || sourcePeriodId === targetPeriodId) {
    return {
      updatedDb: db,
      totalCopiedCount: 0,
      totalSkippedCount: 0,
      sectionsCopiedCount: 0,
      sectionBreakdown: [],
    };
  }

  const sectionsToRun = scope === 'all' ? ALL_PERIOD_COPY_SECTIONS : MASTER_DATA_COPY_SECTIONS;
  let workingDb: AppDatabase = db;
  let totalCopiedCount = 0;
  let totalSkippedCount = 0;
  const sectionBreakdown: FullPeriodCopyResult['sectionBreakdown'] = [];

  for (const section of sectionsToRun) {
    const previewItems = getCopyPreviewItems(workingDb, section, sourcePeriodId);
    if (previewItems.length === 0) {
      // In replace mode, clear stale target records for this section even when source has none
      if (mode === 'replace' && !COPY_SECTION_META[section]?.isSingleton && section !== 'personnelCapabilities') {
        const rawArr = (workingDb as any)[section];
        if (Array.isArray(rawArr)) {
          const nextWorking: any = {
            ...workingDb,
            [section]: rawArr.filter((r: any) => r?.periodId !== targetPeriodId),
          };
          if (section === 'chequeBooks') {
            nextWorking.chequeLeaves = (nextWorking.chequeLeaves || []).filter((l: any) => l?.periodId !== targetPeriodId);
          } else if (section === 'stockCountAudits') {
            nextWorking.stockCounts = (nextWorking.stockCounts || []).filter((c: any) => c?.periodId !== targetPeriodId);
          } else if (section === 'salesPeriods') {
            nextWorking.productSales = (nextWorking.productSales || []).filter((s: any) => s?.periodId !== targetPeriodId);
          } else if (section === 'payrollPeriods') {
            nextWorking.payrollItems = (nextWorking.payrollItems || []).filter((p: any) => p?.periodId !== targetPeriodId);
          }
          workingDb = nextWorking as AppDatabase;
        }
      }
      continue;
    }

    const res = executeCopyFromPeriod(workingDb, {
      section,
      sourcePeriodId,
      targetPeriodId,
      selectedIds: previewItems.map((p) => p.id),
      mode,
    });
    workingDb = res.updatedDb;
    totalCopiedCount += res.copiedCount;
    totalSkippedCount += res.skippedCount;
    if (res.copiedCount > 0 || res.skippedCount > 0) {
      sectionBreakdown.push({
        section,
        title: COPY_SECTION_META[section]?.title || section,
        copied: res.copiedCount,
        skipped: res.skippedCount,
      });
    }
  }

  // Also copy endOfDaySurplusRecords when copying full period data
  if (scope === 'all') {
    const allEod = Array.isArray(workingDb.endOfDaySurplusRecords) ? workingDb.endOfDaySurplusRecords : [];
    const srcEod = allEod.filter((r) => r?.periodId === sourcePeriodId);
    const baseEod = mode === 'replace' ? allEod.filter((r) => r?.periodId !== targetPeriodId) : [...allEod];
    if (srcEod.length > 0 || mode === 'replace') {
      const nextEodId = createSimpleIdGenerator(allEod, 'eod');
      const srcProdsById = new Map(
        (workingDb.products || []).filter((p) => p.periodId === sourcePeriodId).map((p) => [p.id, p])
      );
      const tgtProds = (workingDb.products || []).filter((p) => p.periodId === targetPeriodId);
      const clonedEod = srcEod.map((rec) => {
        const sp = srcProdsById.get(rec.productId);
        const tp = sp
          ? tgtProds.find((p) => norm(p.accountId || p.code || p.name) === norm(sp.accountId || sp.code || sp.name))
          : null;
        return {
          ...rec,
          id: nextEodId(),
          periodId: targetPeriodId,
          productId: tp?.id || rec.productId,
        };
      });
      workingDb = {
        ...workingDb,
        endOfDaySurplusRecords: [...baseEod, ...clonedEod],
      };
      if (clonedEod.length > 0) {
        totalCopiedCount += clonedEod.length;
        sectionBreakdown.push({
          section: 'endOfDaySurplusRecords',
          title: 'ثبت مازاد و برگشتی پایان روز',
          copied: clonedEod.length,
          skipped: 0,
        });
      }
    }
  }

  return {
    updatedDb: workingDb,
    totalCopiedCount,
    totalSkippedCount,
    sectionsCopiedCount: sectionBreakdown.length,
    sectionBreakdown,
  };
}


