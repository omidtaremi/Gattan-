/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent ERP Module: «مدیریت سرویس صندوق سپیدار»
 * Strictly isolated staging, reconciliation, two-stage user-approved transfer,
 * monthly Rial reconciliation, operations logs & full audit trail.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Code2,
  Database,
  Edit3,
  Eye,
  FileCheck2,
  GitCompare,
  History,
  LayoutDashboard,
  Link2,
  PackagePlus,
  Receipt,
  RefreshCw,
  RotateCcw,
  Scale,
  Server,
  ShieldAlert,
  ShoppingBag,
  ShoppingCart,
  Tag,
  Users,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type { BranchDefinition, Period, User } from '../types';
import { isAdminUser } from '../shared/rbac';
import { SearchableSelect } from './SearchableSelect';
import {
  SEPIDAR_DEFAULT_DB_NAME,
  SEPIDAR_ENTITY_LABELS_FA,
  SEPIDAR_MASTER_ENTITY_TYPES,
  SEPIDAR_MATCH_STATUS_LABELS_FA,
  SEPIDAR_MAPPED_MEANING_LABELS_FA,
  SEPIDAR_STATUS_GROUP_LABELS_FA,
  analyzeSepidarItemPayload,
  extractReceiptChannelBreakdown,
  extractSepidarItemGroupInfo,
  extractSepidarItemSalePriceRial,
  formatSyncStartDateDualFa,
  gregorianToJalali,
  jalaliToGregorian,
  matchesSepidarSearchQuery,
  resolveSepidarItemUnit,
  type SepidarAuditLogItem,
  type SepidarBatchCreateProductsResponse,
  type SepidarDocumentTransferPreview,
  type SepidarEntityType,
  type SepidarErrorLogItem,
  type SepidarImportedDocumentRecord,
  type SepidarMappedStatusMeaning,
  type SepidarMasterOverrideFields,
  type SepidarMatchStatus,
  type SepidarProductTitleSyncPreview,
  type SepidarStagingRecord,
  type SepidarStatusCodeGroup,
  type SepidarStatusMappingRecord,
  type SepidarSyncRunSummary,
  type SepidarTransferHistoryItem,
} from '../shared/sepidarPos';
import {
  SepidarApiError,
  applySepidarBatchMasterLinkApi,
  applySepidarMasterDecisionApi,
  applySepidarProductTitleSyncApi,
  approveSepidarDocumentTransferApi,
  batchCreateSepidarProductsApi,
  fetchSepidarErpCandidates,
  fetchSepidarErrors,
  fetchSepidarOperationHistory,
  fetchSepidarOverview,
  fetchSepidarStagingRecords,
  fetchSepidarStatusMappings,
  fetchSepidarSyncRuns,
  fetchSepidarTransferHistory,
  previewSepidarDocumentTransferApi,
  previewSepidarProductTitleSyncApi,
  recomputeSepidarMatchesApi,
  rejectSepidarStagingRecordApi,
  resolveSepidarErrorApi,
  saveSepidarStatusMappingApi,
  updateSepidarAgentApi,
  type SepidarDateFilterParams,
  type SepidarErpCandidates,
  type SepidarOverviewResponse,
} from '../services/sepidarPosService';
import {
  ErpButton,
  KpiStrip,
  ModuleHeader,
  ModulePrimaryTabs,
  StatusText,
  UnifiedModal,
  UnifiedSearchInput,
  type StatusTone,
  type TabOption,
} from './ui/UnifiedErpUi';
import { SepidarAccountReviewView } from './sepidar/SepidarAccountReviewView';
import { SepidarAgentsAndSettingsView } from './sepidar/SepidarAgentsAndSettingsView';
import { SepidarCustomerStatementView, type SepidarCustomerStatementTarget } from './sepidar/SepidarCustomerStatementView';
import { SepidarDailyDashboardView } from './sepidar/SepidarDailyDashboardView';
import { SepidarMonthlyReconciliationView } from './sepidar/SepidarMonthlyReconciliationView';
import { SepidarGlReadinessPanel } from './sepidar/SepidarGlReadinessPanel';
import { SepidarPaginationBar } from './sepidar/SepidarPaginationBar';
import { SepidarPricingPanel } from './sepidar/SepidarPricingPanel';
import { canAccessSubTab } from '../shared/rbac';

type SepidarSubTab =
  | 'daily_dashboard'
  | 'connection'
  | 'sales_docs'
  | 'purchase_docs'
  | 'treasury_docs'
  | 'account_review'
  | 'customer_statement'
  | 'master_reconcile'
  | 'product_pricing'
  | 'document_transfer'
  | 'operations_logs'
  | 'monthly_report'
  | 'transfer_history'
  | 'operation_history';

type SepidarPrimaryGroup = 'dashboard' | 'documents' | 'reconcile' | 'settings' | 'operation_history';

const SUBTAB_TO_GROUP: Record<SepidarSubTab, SepidarPrimaryGroup> = {
  daily_dashboard: 'dashboard',
  monthly_report: 'dashboard',
  sales_docs: 'documents',
  purchase_docs: 'documents',
  treasury_docs: 'documents',
  account_review: 'documents',
  customer_statement: 'documents',
  master_reconcile: 'reconcile',
  product_pricing: 'reconcile',
  document_transfer: 'reconcile',
  connection: 'settings',
  operations_logs: 'settings',
  transfer_history: 'settings',
  operation_history: 'operation_history',
};

const GROUP_DEFAULT_SUBTAB: Record<SepidarPrimaryGroup, SepidarSubTab> = {
  dashboard: 'daily_dashboard',
  documents: 'sales_docs',
  reconcile: 'master_reconcile',
  settings: 'connection',
  operation_history: 'operation_history',
};

const SEPIDAR_AUDIT_ACTION_LABELS_FA: Record<string, string> = {
  agent_created: 'ایجاد عامل ویندوزی',
  agent_updated: 'به‌روزرسانی تنظیمات عامل',
  agent_branch_changed: 'تغییر شعبه عامل',
  agent_key_rotated: 'چرخش کلید امنیتی عامل',
  agent_deleted: 'حذف عامل ویندوزی',
  agent_manual_sync_requested: 'درخواست دریافت دستی',
  agent_resync_range_requested: 'بازخوانی مجدد اطلاعات (طبق بازه)',
  agent_purge_and_resync_requested: 'پاکسازی و دریافت مجدد دوره',
  sepidar_period_purge_executed: 'پاک‌سازی سراسری اطلاعات سپیدار در دوره',
  agent_sync_start_date_updated: 'تغییر بازه تاریخ دریافت',
  agent_backfill_requested: 'درخواست دریافت تاریخی (Backfill)',
  agent_auto_update_toggled: 'تغییر وضعیت آپدیت خودکار',
  agent_self_update_requested: 'درخواست به‌روزرسانی از راه دور',
  agent_branch_confirmed: 'تأیید اتصال شعبه عامل',
  master_decision_applied: 'تصمیم تطبیق اطلاعات پایه',
  master_batch_linked: 'تطبیق و اتصال دسته‌ای اطلاعات پایه',
  master_batch_created_products: 'ارسال دسته‌ای محصولات جدید به ERP',
  master_titles_synced: 'یکسان‌سازی عنوان محصولات ERP از سپیدار',
  product_prices_approved: 'تأیید و به‌روزرسانی قیمت فروش محصولات',
  document_transfer_committed: 'تأیید و انتقال اسناد به ERP',
  staging_record_rejected: 'رد رکورد استیجینگ',
  status_mapping_saved: 'ذخیره نگاشت کد وضعیت',
  error_resolved: 'بستن هشدار / خطا',
  matches_recomputed: 'تطبیق مجدد رکوردها',
  daily_reconciliation_saved: 'ثبت مغایرت روزانه صندوق',
  daily_reconciliation_locked: 'قفل/بازگشایی مغایرت روزانه',
  cash_box_setting_saved: 'ذخیره تنظیمات صندوق',
  daily_cash_entry_saved: 'ثبت گردش روزانه صندوق',
};

function formatSepidarOperationSummary(log: SepidarAuditLogItem): string {
  const d = (log.details || {}) as Record<string, any>;
  if (log.action === 'agent_resync_range_requested') {
    const start = formatSyncStartDateDualFa(d.nextSyncStartDate)?.jalali;
    const end = formatSyncStartDateDualFa(d.nextSyncEndDate)?.jalali;
    const range = !start && !end ? 'کل بازه بدون محدودیت' : `از ${start || 'ابتدا'} تا ${end || 'اکنون'}`;
    return `بازخوانی مجدد کل اطلاعات سرویس صندوق طبق بازه تنظیم‌شده (${range}) در صف اجرا قرار گرفت.`;
  }
  if (log.action === 'agent_purge_and_resync_requested') {
    const start = formatSyncStartDateDualFa(d.syncStartDate)?.jalali;
    const end = formatSyncStartDateDualFa(d.syncEndDate)?.jalali;
    const range = !start && !end ? 'کل بازه بدون محدودیت' : `از ${start || 'ابتدا'} تا ${end || 'اکنون'}`;
    const c = (d.deletedCounts || {}) as Record<string, number>;
    const docsCnt = Number(c.stagingDocuments || 0).toLocaleString('fa-IR');
    const extras: string[] = [];
    if (d.includeMasterData) extras.push(`پایه: ${Number(c.stagingMasters || 0).toLocaleString('fa-IR')}`);
    if (d.includeImportedDocuments) extras.push(`آرشیو: ${Number(c.importedDocuments || 0).toLocaleString('fa-IR')}`);
    return `پاکسازی داده‌ها (${docsCnt} سند${extras.length ? ` · ${extras.join(' · ')}` : ''}) و دریافت مجدد از ابتدای دوره (${range}) ثبت شد.`;
  }
  if (log.action === 'sepidar_period_purge_executed') {
    const c = (d.counts || {}) as Record<string, number>;
    const pName = String(d.periodName || d.periodId || 'دوره فعال');
    const opsCnt = Number(c.totalOperationalDeleted || 0).toLocaleString('fa-IR');
    const extras: string[] = [];
    if (Number(c.totalMastersDeleted || 0) > 0) {
      extras.push(`حذف پایه: ${Number(c.totalMastersDeleted).toLocaleString('fa-IR')}`);
    }
    if (Number(c.totalMastersUnlinked || 0) > 0) {
      extras.push(`قطع ارتباط پایه: ${Number(c.totalMastersUnlinked).toLocaleString('fa-IR')}`);
    }
    if (Number(c.accountingDraftVouchers || 0) > 0) {
      extras.push(`سند پیش‌نویس حسابداری: ${Number(c.accountingDraftVouchers).toLocaleString('fa-IR')}`);
    }
    return `پاک‌سازی سراسری اطلاعات سپیدار در دوره «${pName}» (${opsCnt} سند عملیاتی${extras.length ? ` · ${extras.join(' · ')}` : ''}) انجام شد.`;
  }
  if (log.action === 'agent_sync_start_date_updated') {
    const start = formatSyncStartDateDualFa(d.nextSyncStartDate)?.jalali;
    const end = formatSyncStartDateDualFa(d.nextSyncEndDate)?.jalali;
    return `بازه تاریخ دریافت به «از ${start || 'ابتدا'} تا ${end || 'اکنون'}» تغییر یافت${d.resetDocumentCheckpoints ? ' (با ریست چک‌پوینت اسناد)' : ''}.`;
  }
  if (log.action === 'agent_manual_sync_requested') {
    return 'درخواست همگام‌سازی دستی فوری برای سرویس ویندوزی ثبت شد.';
  }
  if (log.action === 'document_transfer_committed') {
    const cnt = Number(d.recordCount || d.count || 0);
    const batch = d.transferBatchId ? ` · دسته ${d.transferBatchId}` : '';
    return `انتقال ${cnt > 0 ? cnt.toLocaleString('fa-IR') : ''} سند به ERP تأیید شد${batch}.`;
  }
  if (log.action === 'master_batch_linked') {
    const cnt = Number(d.linkedCount || 0);
    const skipped = Number(d.skippedCount || 0);
    const modeLabel = d.mode === 'all_matched' ? 'همه منطبق‌های یکتا' : 'ردیف‌های انتخاب‌شده';
    return `اتصال دسته‌ای اطلاعات پایه (${modeLabel}): ${cnt.toLocaleString('fa-IR')} رکورد متصل شد${
      skipped > 0 ? ` (${skipped.toLocaleString('fa-IR')} مورد بدون تغییر)` : ''
    }.`;
  }
  if (log.action === 'master_batch_created_products') {
    const cnt = Number(d.createdCount || 0);
    const catCnt = Number(d.createdCategoryCount || 0);
    const skipped = Number(d.skippedCount || 0);
    return `ارسال دسته‌ای محصولات از سپیدار به ERP: ${cnt.toLocaleString('fa-IR')} محصول جدید ایجاد شد${
      catCnt > 0 ? ` (${catCnt.toLocaleString('fa-IR')} دسته‌بندی جدید)` : ''
    }${skipped > 0 ? ` · ${skipped.toLocaleString('fa-IR')} مورد ردشده` : ''}.`;
  }
  if (log.action === 'master_titles_synced') {
    const cnt = Number(d.updatedCount || 0);
    const skipped = Number(d.skippedCount || 0);
    const modeLabel = d.mode === 'all_mismatched' ? 'همه مغایرت‌های عنوان' : 'انتخاب‌شده / تکی';
    return `یکسان‌سازی عنوان محصولات ERP از سپیدار (${modeLabel}): عنوان ${cnt.toLocaleString('fa-IR')} محصول به‌روزرسانی شد${
      skipped > 0 ? ` (${skipped.toLocaleString('fa-IR')} مورد محافظت‌شده/ردشده)` : ''
    }.`;
  }
  if (typeof d.message === 'string' && d.message.trim()) return d.message.trim();
  if (typeof d.reason === 'string' && d.reason.trim()) return `علت: ${d.reason.trim()}`;
  if (typeof d.notes === 'string' && d.notes.trim()) return d.notes.trim();
  const label = SEPIDAR_AUDIT_ACTION_LABELS_FA[log.action] || log.action;
  const parts: string[] = [label];
  if (log.entityType) parts.push(`موجودیت: ${log.entityType}`);
  if (d.status) parts.push(`وضعیت: ${d.status}`);
  if (d.backfillRange) parts.push(`بازه: ${d.backfillRange}`);
  return parts.join(' · ');
}

function getSepidarOperationStatus(log: SepidarAuditLogItem): 'error' | 'warning' | 'success' {
  const act = (log.action || '').toLowerCase();
  const d = (log.details || {}) as Record<string, any>;
  if (act.includes('error') || act.includes('fail') || d.status === 'error' || d.status === 'failed') {
    return 'error';
  }
  if (act.includes('reject') || act.includes('delete') || act.includes('revoked') || d.status === 'warning') {
    return 'warning';
  }
  return 'success';
}

export interface SepidarPosManagementProps {
  currentUser: User | null;
  branches: BranchDefinition[];
  activeBranchId: string;
  periods?: Period[];
  activePeriodId?: string;
  serverMode: 'postgres' | 'local';
  onRefreshFromServer?: () => Promise<void> | void;
}

type SepidarDateFilterMode = 'all' | 'period' | 'single' | 'range';

function getTodayJalaliStr(): string {
  try {
    const iso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return formatSyncStartDateDualFa(iso)?.jalali || '';
  } catch {
    return '';
  }
}

function getPeriodDateRange(period: Period | undefined): { dateFrom?: string; dateTo?: string } {
  if (!period) return {};
  if (period.startDate || period.endDate) {
    return {
      dateFrom: period.startDate?.trim() || undefined,
      dateTo: period.endDate?.trim() || undefined,
    };
  }
  const m = String(period.id || '').trim().match(/^(1[34]\d{2})-(\d{2})$/);
  if (m) {
    const jy = Number(m[1]);
    const jm = Number(m[2]);
    let lastDay = jm <= 6 ? 31 : 30;
    if (jm === 12) {
      const g30 = jalaliToGregorian(jy, 12, 30);
      const back = gregorianToJalali(g30.gy, g30.gm, g30.gd);
      lastDay = back.jm === 12 && back.jd === 30 ? 30 : 29;
    }
    const jmStr = String(jm).padStart(2, '0');
    return {
      dateFrom: `${jy}/${jmStr}/01`,
      dateTo: `${jy}/${jmStr}/${String(lastDay).padStart(2, '0')}`,
    };
  }
  return {};
}

const CODE_GROUP_LABELS = SEPIDAR_STATUS_GROUP_LABELS_FA;

function statusToneForMatch(status: SepidarMatchStatus): StatusTone {
  switch (status) {
    case 'transferred':
    case 'approved':
      return 'success';
    case 'matched':
      return 'info';
    case 'conflict':
    case 'needs_review':
    case 'updated_after_transfer':
      return 'warning';
    case 'rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

function fmtRial(v?: number | null): string {
  if (v === null || v === undefined) return '—';
  return `${Math.round(v).toLocaleString('fa-IR')} ریال`;
}

function fmtDateFa(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

function getCandidateListForEntity(
  entityType: SepidarEntityType,
  candidates: SepidarErpCandidates | null
): Array<{ id: string; label: string; erpEntityType: string; searchBlob: string }> {
  if (!candidates) return [];
  switch (entityType) {
    case 'item':
      // STRICT RULE: Sepidar items match ONLY against Final Products in Sales (`products`), NEVER inventory `items`.
      return candidates.products.map((p) => ({
        id: p.id,
        label: `[محصول نهایی فروش] ${p.label}`,
        erpEntityType: 'product',
        searchBlob: `${p.label} ${p.accountId || ''} ${p.code || ''} ${p.barcode || ''} ${p.periodName || ''}`.toLowerCase(),
      }));
    case 'party':
      return [
        ...candidates.customers.map((c) => ({
          id: c.id,
          label: `[مشتری] ${c.label}`,
          erpEntityType: 'customer',
          searchBlob: `${c.label} ${c.code || ''}`.toLowerCase(),
        })),
        ...candidates.suppliers.map((s) => ({
          id: s.id,
          label: `[تأمین‌کننده] ${s.label}`,
          erpEntityType: 'supplier',
          searchBlob: s.label.toLowerCase(),
        })),
      ];
    case 'bank_account':
      return candidates.bankAccounts.map((b) => ({
        id: b.id,
        label: b.label,
        erpEntityType: 'bankAccount',
        searchBlob: b.label.toLowerCase(),
      }));
    case 'pos':
      return candidates.posTerminals.map((p) => ({
        id: p.id,
        label: p.label,
        erpEntityType: 'posTerminal',
        searchBlob: p.label.toLowerCase(),
      }));
    case 'cash':
      return candidates.cashDrawers.map((c) => ({
        id: c.id,
        label: c.label,
        erpEntityType: 'cashDrawer',
        searchBlob: c.label.toLowerCase(),
      }));
    case 'stock':
      return candidates.warehouses.map((w) => ({
        id: w.id,
        label: w.label,
        erpEntityType: 'warehouse',
        searchBlob: w.label.toLowerCase(),
      }));
    default:
      return [];
  }
}

const SEPIDAR_FIELD_LABELS_FA: Record<string, string> = {
  SaleInvoiceID: 'شناسه فاکتور فروش',
  PurchaseInvoiceID: 'شناسه فاکتور خرید',
  ReceiptID: 'شناسه رسید دریافت',
  PaymentID: 'شناسه برگه پرداخت',
  ItemID: 'شناسه کالا',
  PartyID: 'شناسه طرف‌حساب',
  BankAccountID: 'شناسه حساب بانکی',
  POSID: 'شناسه کارتخوان',
  CashId: 'شناسه صندوق',
  StockID: 'شناسه انبار',
  PaymentTypeId: 'شناسه نوع پرداخت',
  Number: 'شماره سند',
  InvoiceNumber: 'شماره فاکتور تأمین‌کننده',
  Code: 'کد',
  Title: 'عنوان',
  Name: 'نام',
  FirstName: 'نام',
  LastName: 'نام خانوادگی',
  Barcode: 'بارکد',
  Date: 'تاریخ سند',
  SaleType: 'کد نوع فروش',
  Type: 'کد نوع سند',
  State: 'کد وضعیت سند',
  VoucherType: 'نوع برگه',
  IsReturn: 'برگشتی است؟',
  IsSettled: 'تسویه‌شده؟',
  IsEdited: 'ویرایش‌شده؟',
  IsActive: 'فعال',
  IsMain: 'اصلی',
  TotalPrice: 'جمع ناخالص',
  TotalDiscount: 'تخفیف کل',
  TotalLoyaltyDiscount: 'تخفیف وفاداری',
  TotalTax: 'مالیات کل',
  TotalDuty: 'عوارض کل',
  TotalNetPrice: 'جمع خالص قابل پرداخت',
  ChangeReduction: 'کسر/رند مبلغ',
  RemainingPrice: 'مانده تسویه‌نشده',
  SettlementValue: 'مبلغ تسویه‌شده',
  Amount: 'مبلغ',
  Total: 'مبلغ کل',
  Cash: 'مبلغ نقد',
  CashAmount: 'مبلغ نقد',
  POSAmount: 'مبلغ کارتخوان (پوز)',
  BankAmount: 'مبلغ فیش/حواله بانکی',
  DraftAmount: 'مبلغ حواله',
  ChequeAmount: 'مبلغ چک',
  CashDiscount: 'تخفیف نقدی',
  SalePrice: 'قیمت فروش',
  DefaultPrice: 'قیمت فروش پیش‌فرض (DefaultPrice)',
  Price0: 'قیمت سطح ۰ (Price0)',
  Price1: 'قیمت سطح ۱ (Price1)',
  PurchasePrice: 'قیمت خرید',
  ConsumerPrice: 'قیمت مصرف‌کننده',
  PriceLastModificationDate: 'آخرین تغییر قیمت در سپیدار',
  PartyRef: 'کد مرجع طرف‌حساب',
  PartyRealName: 'نام طرف‌حساب / مشتری',
  OtherPartyName: 'نام طرف‌حساب متفرقه',
  PartyPhone: 'تلفن طرف‌حساب',
  SellerPartyRef: 'کد مرجع فروشنده',
  StockRef: 'کد مرجع انبار',
  CashRef: 'کد مرجع صندوق',
  BankAccountRef: 'کد مرجع حساب بانکی',
  FiscalPeriodRef: 'کد دوره مالی سپیدار',
  OriginalSaleInvoiceRef: 'مرجع فاکتور فروش اصلی',
  OriginalPurchaseInvoiceRef: 'مرجع فاکتور خرید اصلی',
  TransmitReceiptRef: 'مرجع رسید انتقال',
  CashierRef: 'کد صندوقدار',
  AccountNumberMasked: 'شماره حساب (ماسک‌شده)',
  BankTitle: 'نام بانک',
  BankBranchTitle: 'نام شعبه بانک',
  Owner: 'صاحب حساب',
  TerminalNumber: 'شماره پایانه',
  TerminalNo: 'شماره پایانه',
  MerchantNumber: 'شماره پذیرنده',
  Phone: 'تلفن',
  Mobile: 'موبایل',
  NationalCode: 'کد ملی',
  EconomicCode: 'کد اقتصادی',
  Address: 'نشانی',
  Description: 'شرح / توضیحات',
  LastModificationDate: 'آخرین ویرایش در سپیدار',
  HasUnverifiedAuxItems: 'دارای اقلام فرعی تأییدنشده',
  OffSettingID: 'شناسه سند تهاتر',
  DebitPartyRef: 'کد مرجع طرف‌حساب بدهکار',
  DebitPartyName: 'طرف‌حساب بدهکار (تهاتر)',
  DebitRole: 'نقش طرف‌حساب بدهکار',
  CreditPartyRef: 'کد مرجع طرف‌حساب بستانکار',
  CreditPartyName: 'طرف‌حساب بستانکار (تهاتر)',
  CreditRole: 'نقش طرف‌حساب بستانکار',
  VoucherRef: 'مرجع سند حسابداری',
};

const SEPIDAR_MONEY_KEYS = new Set([
  'TotalPrice',
  'TotalDiscount',
  'TotalLoyaltyDiscount',
  'TotalTax',
  'TotalDuty',
  'TotalNetPrice',
  'ChangeReduction',
  'RemainingPrice',
  'SettlementValue',
  'Amount',
  'Total',
  'Cash',
  'CashAmount',
  'POSAmount',
  'BankAmount',
  'DraftAmount',
  'ChequeAmount',
  'CashDiscount',
  'SalePrice',
  'DefaultPrice',
  'Price0',
  'Price1',
  'PurchasePrice',
  'ConsumerPrice',
  'Fee',
  'Price',
  'Discount',
  'LoyaltyDiscount',
  'Tax',
  'Duty',
  'NetPrice',
  'TransportPrice',
  'TransportTax',
  'TransportDuty',
  'MainUnitFee',
  'TotalAmount',
  'RemainingSettlementAmount',
  'RemainingAmount',
]);

const SEPIDAR_SKIP_KEYS = new Set([
  'Guid',
  'Items',
  'PosItems',
  'BankReceiptItems',
  'BankItems',
  'Settlements',
  'ChequeItems',
  'DraftItems',
  'Phones',
]);

function formatSepidarValueFa(key: string, val: unknown): string {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'بله' : 'خیر';
  if (typeof val === 'number') {
    if (SEPIDAR_MONEY_KEYS.has(key)) return fmtRial(val);
    return val.toLocaleString('fa-IR');
  }
  if (typeof val === 'string') {
    if (key.toLowerCase().includes('date') && /^\d{4}-\d{2}-\d{2}/.test(val)) {
      const dual = formatSyncStartDateDualFa(val.slice(0, 10));
      return dual?.jalali ? `${dual.jalali}` : fmtDateFa(val);
    }
    return val;
  }
  return String(val);
}

const SepidarReadablePayloadView: React.FC<{
  record: SepidarStagingRecord;
  searchQuery: string;
}> = ({ record, searchQuery }) => {
  const payload = (record.payload && typeof record.payload === 'object' ? record.payload : {}) as Record<string, any>;
  const isInvoice = record.entityType === 'sale_invoice' || record.entityType === 'purchase_invoice';
  const isTreasury =
    record.entityType === 'receipt' ||
    record.entityType === 'payment' ||
    record.entityType === 'offsetting';

  const itemsList: any[] = Array.isArray(payload.Items)
    ? payload.Items
    : Array.isArray(payload.SaleInvoiceItems)
    ? payload.SaleInvoiceItems
    : Array.isArray(payload.PurchaseInvoiceItems)
    ? payload.PurchaseInvoiceItems
    : [];
  const posItems: any[] = Array.isArray(payload.PosItems) ? payload.PosItems : [];
  const bankItems: any[] = Array.isArray(payload.BankReceiptItems)
    ? payload.BankReceiptItems
    : Array.isArray(payload.BankItems)
    ? payload.BankItems
    : [];
  const chequeItems: any[] = Array.isArray(payload.ChequeItems) ? payload.ChequeItems : [];
  const draftItems: any[] = Array.isArray(payload.DraftItems) ? payload.DraftItems : [];
  const settlements: any[] = Array.isArray(payload.Settlements) ? payload.Settlements : [];

  const docDateJalali =
    record.jalaliDate ||
    (typeof payload.Date === 'string' ? formatSyncStartDateDualFa(payload.Date.slice(0, 10))?.jalali : null) ||
    '—';
  const docNumber = payload.Number ?? payload.InvoiceNumber ?? record.sourceCode ?? record.sourceId;
  const partyLabel =
    record.resolvedPartyName ||
    payload.PartyRealName ||
    payload.OtherPartyName ||
    (payload.PartyRef ? `کد طرف‌حساب ${payload.PartyRef}` : 'مشتری عمومی / متفرقه');
  const partyPhone =
    String(payload.PartyPhone || '').trim() || record.resolvedPartyPhone || null;

  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return itemsList;
    return itemsList.filter((it) =>
      matchesSepidarSearchQuery(
        searchQuery,
        [it.ItemTitle, it.Title, it.ItemCode, it.Code, it.ItemRef, it.Description, it.ScaleInvoiceBarcode],
        [it.Fee, it.Price, it.NetPrice, it.TotalPrice, it.Quantity]
      )
    );
  }, [itemsList, searchQuery]);

  const scalarEntries = useMemo(() => {
    const entries = Object.entries(payload)
      .filter(([key, val]) => {
        if (SEPIDAR_SKIP_KEYS.has(key)) return false;
        if (val === null || val === undefined || val === '') return false;
        if (typeof val === 'object') return false;
        // Hide noisy zero values for non-critical discount/tax fields in summary grid
        if (isInvoice && ['TotalPrice', 'TotalDiscount', 'TotalLoyaltyDiscount', 'TotalTax', 'TotalDuty', 'TotalNetPrice', 'RemainingPrice', 'Number', 'Date', 'Description', 'PartyRealName', 'PartyPhone'].includes(key)) {
          return false;
        }
        if (isTreasury && ['Total', 'Amount', 'Cash', 'CashAmount', 'POSAmount', 'BankAmount', 'DraftAmount', 'ChequeAmount', 'CashDiscount', 'Number', 'Date', 'Description', 'OtherPartyName'].includes(key)) {
          return false;
        }
        return true;
      })
      .map(([key, val]) => ({
        key,
        label: SEPIDAR_FIELD_LABELS_FA[key] || key,
        formatted: formatSepidarValueFa(key, val),
        raw: val,
      }));

    if (!searchQuery.trim()) return entries;
    return entries.filter((e) =>
      matchesSepidarSearchQuery(searchQuery, [e.label, e.key, e.formatted], typeof e.raw === 'number' ? [e.raw] : [])
    );
  }, [payload, isInvoice, isTreasury, searchQuery]);

  return (
    <div className="space-y-4">
      {/* Document Header Banner */}
      {(isInvoice || isTreasury) && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-800 pb-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-black text-sm text-slate-900 dark:text-white">
                {SEPIDAR_ENTITY_LABELS_FA[record.entityType]} شماره {String(docNumber)}
              </span>
              {payload.IsReturn ? (
                <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300">
                  برگشتی
                </span>
              ) : null}
              {typeof payload.IsSettled === 'boolean' && (
                <span
                  className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                    payload.IsSettled
                      ? 'bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                      : 'bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-300'
                  }`}
                >
                  {payload.IsSettled ? 'تسویه‌شده' : 'دارای مانده / باز'}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-600 dark:text-slate-300 font-bold">
              <span>تاریخ: {docDateJalali}</span>
              <span>مشتری / طرف‌حساب: {partyLabel}</span>
              {partyPhone && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-50 dark:bg-cyan-500/15 text-cyan-800 dark:text-cyan-300 border border-cyan-200/70 dark:border-cyan-500/30">
                  <span>تلفن:</span>
                  <span className="font-mono" dir="ltr">{partyPhone}</span>
                </span>
              )}
            </div>
          </div>

          {/* Financial Summary Cards */}
          {isInvoice && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">جمع ناخالص</div>
                <div className="font-black text-slate-800 dark:text-slate-100 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.TotalPrice ?? 0))}
                </div>
              </div>
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">تخفیف کل</div>
                <div className="font-black text-rose-600 dark:text-rose-400 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.TotalDiscount ?? 0) + Number(payload.TotalLoyaltyDiscount ?? 0))}
                </div>
              </div>
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">مالیات و عوارض</div>
                <div className="font-black text-slate-700 dark:text-slate-200 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.TotalTax ?? 0) + Number(payload.TotalDuty ?? 0))}
                </div>
              </div>
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2">
                <div className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">مبلغ خالص سند</div>
                <div className="font-black text-emerald-800 dark:text-emerald-200 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.TotalNetPrice ?? record.netAmountRial ?? 0))}
                </div>
              </div>
            </div>
          )}

          {isTreasury && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/30 px-3 py-2">
                <div className="text-[10px] text-emerald-700 dark:text-emerald-300 font-bold">جمع کل سند</div>
                <div className="font-black text-emerald-800 dark:text-emerald-200 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.Total ?? payload.Amount ?? record.netAmountRial ?? 0))}
                </div>
              </div>
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">نقد</div>
                <div className="font-black text-slate-800 dark:text-slate-100 tabular-nums mt-0.5">
                  {fmtRial(Number(payload.CashAmount ?? payload.Cash ?? 0))}
                </div>
              </div>
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">کارتخوان (پوز)</div>
                <div className="font-black text-sky-700 dark:text-sky-300 tabular-nums mt-0.5">
                  {fmtRial(
                    Number(
                      payload.POSAmount ??
                        posItems.reduce((s, p) => s + Number(p.Amount || 0), 0)
                    )
                  )}
                </div>
              </div>
              <div className="rounded-lg bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 px-3 py-2">
                <div className="text-[10px] text-slate-500">بانک / حواله / چک</div>
                <div className="font-black text-indigo-700 dark:text-indigo-300 tabular-nums mt-0.5">
                  {fmtRial(
                    Number(payload.BankAmount ?? 0) +
                      Number(payload.DraftAmount ?? 0) +
                      Number(payload.ChequeAmount ?? 0) ||
                      bankItems.reduce((s, b) => s + Number(b.Amount || 0), 0) +
                        chequeItems.reduce((s, c) => s + Number(c.Amount || 0), 0)
                  )}
                </div>
              </div>
            </div>
          )}

          {payload.Description && (
            <div className="text-[11px] text-slate-600 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200/70 dark:border-slate-800 rounded-lg px-3 py-2">
              <span className="font-bold text-slate-500 ml-1">شرح سند:</span>
              {String(payload.Description)}
            </div>
          )}
        </div>
      )}

      {/* Formatted Invoice Line Items Table */}
      {itemsList.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-bold text-slate-700 dark:text-slate-200 flex items-center justify-between">
            <span>اقلام فاکتور ({filteredItems.length.toLocaleString('fa-IR')} ردیف)</span>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 font-bold">
                <tr>
                  <th className="py-2 px-2.5">#</th>
                  <th className="py-2 px-2.5">کالا / کد مرجع</th>
                  <th className="py-2 px-2.5">مقدار</th>
                  <th className="py-2 px-2.5">فی (ریال)</th>
                  <th className="py-2 px-2.5">تخفیف</th>
                  <th className="py-2 px-2.5">مالیات/عوارض</th>
                  <th className="py-2 px-2.5">جمع کل ردیف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredItems.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-4 text-center text-slate-400">
                      ردیفی مطابق جستجو یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredItems.map((it, idx) => {
                    const rowDiscount = Number(it.Discount || 0) + Number(it.LoyaltyDiscount || 0);
                    const rowTax = Number(it.Tax || 0) + Number(it.Duty || 0);
                    const rowNet = Number(it.NetPrice ?? it.TotalPrice ?? it.Price ?? 0);
                    const qty = it.Quantity ?? it.ScaleQuantity ?? 0;
                    const itemLabel =
                      it.ItemTitle || it.Title || (it.ItemCode ? `کد ${it.ItemCode}` : `مرجع کالا #${it.ItemRef ?? '—'}`);
                    return (
                      <tr key={it.SaleInvoiceItemID || it.PurchaseInvoiceItemID || idx} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-2.5 text-slate-400 tabular-nums">{it.RowNumber ?? idx + 1}</td>
                        <td className="py-2 px-2.5 font-bold text-slate-800 dark:text-slate-100">
                          <div>{itemLabel}</div>
                          {(it.ItemCode || (it.ItemRef && (it.ItemTitle || it.Title))) && (
                            <div className="text-[10px] text-slate-400 font-normal flex flex-wrap items-center gap-2">
                              {it.ItemCode && <span>کد کالا: {it.ItemCode}</span>}
                              {it.ItemRef && <span>مرجع سپیدار: {it.ItemRef}</span>}
                            </div>
                          )}
                          {it.IsReturn ? (
                            <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 text-[10px]">
                              برگشتی
                            </span>
                          ) : null}
                        </td>
                        <td className="py-2 px-2.5 font-bold tabular-nums">{Number(qty).toLocaleString('fa-IR')}</td>
                        <td className="py-2 px-2.5 tabular-nums">{fmtRial(Number(it.Fee ?? it.MainUnitFee ?? 0))}</td>
                        <td className="py-2 px-2.5 tabular-nums text-rose-600 dark:text-rose-400">
                          {rowDiscount > 0 ? fmtRial(rowDiscount) : '—'}
                        </td>
                        <td className="py-2 px-2.5 tabular-nums text-slate-500">
                          {rowTax > 0 ? fmtRial(rowTax) : '—'}
                        </td>
                        <td className="py-2 px-2.5 font-black text-slate-900 dark:text-white tabular-nums">
                          {fmtRial(rowNet)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Formatted POS / Bank / Cheque / Settlement Detail Tables */}
      {(posItems.length > 0 || bankItems.length > 0 || chequeItems.length > 0 || draftItems.length > 0) && (
        <div className="space-y-1.5">
          <div className="font-bold text-slate-700 dark:text-slate-200">جزئیات ردیف‌های دریافت / پرداخت</div>
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 font-bold">
                <tr>
                  <th className="py-2 px-3">نوع کانال</th>
                  <th className="py-2 px-3">مرجع دستگاه / حساب</th>
                  <th className="py-2 px-3">شماره پیگیری / فیش</th>
                  <th className="py-2 px-3">مبلغ (ریال)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {posItems.map((p, i) => (
                  <tr key={`pos-${i}`}>
                    <td className="py-2 px-3 font-bold text-sky-700 dark:text-sky-300">کارتخوان (پوز)</td>
                    <td className="py-2 px-3">پایانه #{p.POSRef ?? '—'}</td>
                    <td className="py-2 px-3 font-mono">{p.TransactionNumber || '—'}</td>
                    <td className="py-2 px-3 font-black tabular-nums">{fmtRial(Number(p.Amount || 0))}</td>
                  </tr>
                ))}
                {bankItems.map((b, i) => (
                  <tr key={`bank-${i}`}>
                    <td className="py-2 px-3 font-bold text-indigo-700 dark:text-indigo-300">فیش / واریز بانکی</td>
                    <td className="py-2 px-3">حساب بانکی #{b.BankAccountRef ?? '—'}</td>
                    <td className="py-2 px-3 font-mono">{b.Number || '—'}</td>
                    <td className="py-2 px-3 font-black tabular-nums">{fmtRial(Number(b.Amount || 0))}</td>
                  </tr>
                ))}
                {chequeItems.map((c, i) => (
                  <tr key={`chq-${i}`}>
                    <td className="py-2 px-3 font-bold text-amber-700 dark:text-amber-300">چک</td>
                    <td className="py-2 px-3">{c.BankTitle || `حساب #${c.BankAccountRef ?? '—'}`}</td>
                    <td className="py-2 px-3 font-mono">{c.Number || c.SayadNumber || '—'}</td>
                    <td className="py-2 px-3 font-black tabular-nums">{fmtRial(Number(c.Amount || 0))}</td>
                  </tr>
                ))}
                {draftItems.map((d, i) => (
                  <tr key={`drf-${i}`}>
                    <td className="py-2 px-3 font-bold text-violet-700 dark:text-violet-300">حواله بانکی</td>
                    <td className="py-2 px-3">حساب #{d.BankAccountRef ?? '—'}</td>
                    <td className="py-2 px-3 font-mono">{d.Number || '—'}</td>
                    <td className="py-2 px-3 font-black tabular-nums">{fmtRial(Number(d.Amount || 0))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {settlements.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-bold text-slate-700 dark:text-slate-200">تسویه فاکتورهای مرتبط ({settlements.length.toLocaleString('fa-IR')})</div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {settlements.map((st, idx) => (
              <div
                key={st.PartySettlementID || idx}
                className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-2.5 flex items-center justify-between gap-2"
              >
                <div>
                  <div className="font-bold text-slate-800 dark:text-slate-100">
                    تسویه #{st.PartySettlementID || idx + 1}
                  </div>
                  {st.SaleInvoiceRef && (
                    <div className="text-[10px] text-slate-500">مرجع فاکتور فروش: {st.SaleInvoiceRef}</div>
                  )}
                </div>
                <div className="font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                  {fmtRial(Number(st.TotalAmount || 0))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Clean Persian Key-Value Grid for Master Records & Additional Attributes */}
      {scalarEntries.length > 0 && (
        <div className="space-y-1.5">
          <div className="font-bold text-slate-700 dark:text-slate-200">
            {isInvoice || isTreasury ? 'سایر مشخصات تکمیلی سند' : 'مشخصات رکورد دریافتی از سپیدار'}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {scalarEntries.map((entry) => (
              <div
                key={entry.key}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-slate-200/80 dark:border-slate-800 bg-white dark:bg-slate-900"
              >
                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 shrink-0">
                  {entry.label}
                </span>
                <span className="text-xs font-bold text-slate-800 dark:text-slate-100 text-left break-all">
                  {entry.formatted}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export const SepidarPosManagement: React.FC<SepidarPosManagementProps> = ({
  currentUser,
  branches,
  activeBranchId,
  periods = [],
  activePeriodId,
  serverMode,
  onRefreshFromServer,
}) => {
  const isAdmin = isAdminUser(currentUser);
  const [activeTab, setActiveTab] = useState<SepidarSubTab>('daily_dashboard');
  const [notice, setNotice] = useState<{ text: string; tone: 'success' | 'error' } | null>(null);
  const [postgresRequired, setPostgresRequired] = useState(serverMode !== 'postgres');

  const [overview, setOverview] = useState<SepidarOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Staging list state + Saman-style pagination
  const [stagingRecords, setStagingRecords] = useState<SepidarStagingRecord[]>([]);
  const [stagingTotal, setStagingTotal] = useState(0);
  const [stagingPage, setStagingPage] = useState(1);
  const [stagingPageSize, setStagingPageSize] = useState(100);
  const [stagingTitleMismatchCount, setStagingTitleMismatchCount] = useState(0);
  const [stagingTitleSyncEligibleCount, setStagingTitleSyncEligibleCount] = useState(0);
  const [loadingStaging, setLoadingStaging] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState<string>('');
  const [titleMismatchFilter, setTitleMismatchFilter] = useState<'' | 'mismatch' | 'matched'>('');

  // Status mappings & ERP candidates
  const [statusMappings, setStatusMappings] = useState<SepidarStatusMappingRecord[]>([]);
  const [erpCandidates, setErpCandidates] = useState<SepidarErpCandidates | null>(null);

  // Operations logs (Sync Runs + Errors) with server-side pagination
  const [syncRunsList, setSyncRunsList] = useState<SepidarSyncRunSummary[]>([]);
  const [syncRunsTotal, setSyncRunsTotal] = useState(0);
  const [syncRunsPage, setSyncRunsPage] = useState(1);
  const [syncRunsPageSize, setSyncRunsPageSize] = useState(100);
  const [loadingOpsLogs, setLoadingOpsLogs] = useState(false);

  const [errorsList, setErrorsList] = useState<SepidarErrorLogItem[]>([]);
  const [errorsTotal, setErrorsTotal] = useState(0);
  const [errorsPage, setErrorsPage] = useState(1);
  const [errorsPageSize, setErrorsPageSize] = useState(100);

  // Transfer history, imported docs & audit logs with server-side pagination
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyPageSize, setHistoryPageSize] = useState(100);
  const [importedDocsPage, setImportedDocsPage] = useState(1);
  const [importedDocsPageSize, setImportedDocsPageSize] = useState(100);
  const [auditLogsPage, setAuditLogsPage] = useState(1);
  const [auditLogsPageSize, setAuditLogsPageSize] = useState(100);
  const [transferData, setTransferData] = useState<{
    history: SepidarTransferHistoryItem[];
    historyTotal: number;
    importedDocuments: SepidarImportedDocumentRecord[];
    importedDocumentsTotal: number;
    auditLogs: SepidarAuditLogItem[];
    auditLogsTotal: number;
  }>({
    history: [],
    historyTotal: 0,
    importedDocuments: [],
    importedDocumentsTotal: 0,
    auditLogs: [],
    auditLogsTotal: 0,
  });

  const tabLoadSeqRef = useRef(0);
  const statusMappingSectionRef = useRef<HTMLDivElement | null>(null);
  const pendingScrollStatusMapRef = useRef(false);

  // Global Date / Financial Period Filter (applied across staging, logs, monthly report & history)
  const [dateFilterMode, setDateFilterMode] = useState<SepidarDateFilterMode>('all');
  const [filterPeriodId, setFilterPeriodId] = useState<string>(() => activePeriodId || periods[0]?.id || '');
  const [filterSingleJalali, setFilterSingleJalali] = useState<string>(() => getTodayJalaliStr());
  const [filterRangeFrom, setFilterRangeFrom] = useState<string>('');
  const [filterRangeTo, setFilterRangeTo] = useState<string>('');

  useEffect(() => {
    if (activePeriodId && !filterPeriodId) {
      setFilterPeriodId(activePeriodId);
    }
  }, [activePeriodId, filterPeriodId]);

  const activeDateFilter = useMemo<SepidarDateFilterParams & { label?: string }>(() => {
    if (dateFilterMode === 'period') {
      const p = periods.find((x) => x.id === filterPeriodId) || periods.find((x) => x.id === activePeriodId);
      const range = getPeriodDateRange(p);
      if (range.dateFrom || range.dateTo) {
        return {
          dateFrom: range.dateFrom,
          dateTo: range.dateTo,
          label: p ? `دوره: ${p.name}` : undefined,
        };
      }
      return {};
    }
    if (dateFilterMode === 'single') {
      const d = filterSingleJalali.trim();
      return d ? { jalaliDate: d, label: `تاریخ ${d}` } : {};
    }
    if (dateFilterMode === 'range') {
      const f = filterRangeFrom.trim();
      const t = filterRangeTo.trim();
      if (!f && !t) return {};
      return {
        dateFrom: f || undefined,
        dateTo: t || undefined,
        label: `${f || '...'} تا ${t || '...'}`,
      };
    }
    return {};
  }, [dateFilterMode, filterPeriodId, activePeriodId, periods, filterSingleJalali, filterRangeFrom, filterRangeTo]);

  // Modals & interactive selection
  const [inspectRecord, setInspectRecord] = useState<SepidarStagingRecord | null>(null);
  const [inspectSearch, setInspectSearch] = useState('');
  const [showRawJson, setShowRawJson] = useState(false);
  const [opsSearchText, setOpsSearchText] = useState('');
  const [historySearchText, setHistorySearchText] = useState('');
  const [linkRecord, setLinkRecord] = useState<SepidarStagingRecord | null>(null);
  const [selectedLinkErpId, setSelectedLinkErpId] = useState('');
  const [selectedLinkErpType, setSelectedLinkErpType] = useState('');
  const [editMasterModal, setEditMasterModal] = useState<{
    record: SepidarStagingRecord;
    action: 'approve_create' | 'approve_update';
    erpRecordId?: string;
    erpEntityType?: string;
  } | null>(null);
  const [overrideTitle, setOverrideTitle] = useState('');
  const [overrideAccCode, setOverrideAccCode] = useState('');
  const [overrideBarcode, setOverrideBarcode] = useState('');
  const [overrideCategoryId, setOverrideCategoryId] = useState('');
  const [overrideCreateSepidarCat, setOverrideCreateSepidarCat] = useState(false);
  const [overrideUnit, setOverrideUnit] = useState<'عدد' | 'کیلو'>('عدد');
  const [overrideSupplyType, setOverrideSupplyType] = useState<'produced' | 'resale' | 'repackaged'>('produced');
  const [rejectTarget, setRejectTarget] = useState<SepidarStagingRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [statementTargetCustomer, setStatementTargetCustomer] =
    useState<SepidarCustomerStatementTarget | null>(null);

  const openCustomerStatement = useCallback(
    (partySourceId?: string | null, partyName?: string | null) => {
      if (!partySourceId && !partyName) return;
      setStatementTargetCustomer({ partySourceId: partySourceId || null, partyName: partyName || null });
      setActiveTab('customer_statement');
    },
    []
  );

  // Master batch reconciliation, product creation & title sync selection + confirmation modals
  const [focusedMissingSourceIds, setFocusedMissingSourceIds] = useState<string[]>([]);
  const pendingMissingFocusRef = useRef<string[] | null>(null);
  const [selectedMasterMap, setSelectedMasterMap] = useState<
    Record<string, { canLink: boolean; canTitleSync: boolean; canCreateProduct: boolean }>
  >({});
  const selectedLinkIds = useMemo(
    () => Object.keys(selectedMasterMap).filter((id) => Boolean(selectedMasterMap[id]?.canLink)),
    [selectedMasterMap]
  );
  const selectedTitleSyncIds = useMemo(
    () => Object.keys(selectedMasterMap).filter((id) => Boolean(selectedMasterMap[id]?.canTitleSync)),
    [selectedMasterMap]
  );
  const selectedCreateProductIds = useMemo(
    () => Object.keys(selectedMasterMap).filter((id) => Boolean(selectedMasterMap[id]?.canCreateProduct)),
    [selectedMasterMap]
  );
  const [batchMasterConfirm, setBatchMasterConfirm] = useState<{
    mode: 'selected' | 'all_matched';
    previewCount?: number | null;
    loadingPreview?: boolean;
  } | null>(null);
  const [titleSyncPreview, setTitleSyncPreview] = useState<{
    preview: SepidarProductTitleSyncPreview;
    stagingIds?: string[];
  } | null>(null);
  const [batchCreateModal, setBatchCreateModal] = useState<{
    mode: 'selected' | 'all_unmatched';
    stagingIds?: string[];
    onlyActive: boolean;
    onlySoldInInvoices: boolean;
    defaultCategoryId: string;
    autoCreateCategories: boolean;
    defaultUnitFallback: 'عدد' | 'کیلو';
    defaultSupplyType: 'produced' | 'resale' | 'repackaged';
    perItemOverrides: Record<string, SepidarMasterOverrideFields>;
    loading: boolean;
    preview: SepidarBatchCreateProductsResponse | null;
  } | null>(null);

  // Document batch transfer selection + preview modal
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [docPreview, setDocPreview] = useState<SepidarDocumentTransferPreview | null>(null);
  const [allowDupWarnings, setAllowDupWarnings] = useState(false);
  const [transferNotes, setTransferNotes] = useState('');
  const [busyAction, setBusyAction] = useState(false);
  const [resyncingRange, setResyncingRange] = useState(false);

  // Operations history (Saman-style dedicated audit & operations log)
  const [opHistoryLogs, setOpHistoryLogs] = useState<SepidarAuditLogItem[]>([]);
  const [opHistoryTotal, setOpHistoryTotal] = useState(0);
  const [opHistoryPage, setOpHistoryPage] = useState(1);
  const [opHistoryPageSize, setOpHistoryPageSize] = useState(50);
  const [opHistorySearch, setOpHistorySearch] = useState('');
  const [loadingOpHistory, setLoadingOpHistory] = useState(false);

  useEffect(() => {
    setInspectSearch('');
    setShowRawJson(false);
  }, [inspectRecord]);

  // Server-side search & pagination already filter errorsList and transferData across all DB records
  const filteredErrorsList = errorsList;
  const filteredTransferHistory = transferData.history;
  const filteredImportedDocs = transferData.importedDocuments;
  const filteredAuditLogs = transferData.auditLogs;

  const filteredInspectPayloadLines = useMemo(() => {
    if (!inspectRecord) return '';
    const fullText = JSON.stringify(inspectRecord.payload, null, 2);
    if (!inspectSearch.trim()) return fullText;
    const lines = fullText.split('\n');
    const matched = lines.filter((line) => matchesSepidarSearchQuery(inspectSearch, [line]));
    return matched.length > 0 ? matched.join('\n') : '// هیچ فیلد یا مبلغی مطابق جستجو در این رکورد یافت نشد.';
  }, [inspectRecord, inspectSearch]);

  const notify = useCallback((text: string, tone: 'success' | 'error' = 'success') => {
    setNotice({ text, tone });
    setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  }, []);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await fetchSepidarOverview(activeBranchId);
      setOverview(data);
      setPostgresRequired(false);
    } catch (err: any) {
      if (err instanceof SepidarApiError && err.postgresRequired) {
        setPostgresRequired(true);
      } else {
        notify(err?.message || 'خطا در دریافت اطلاعات سرویس صندوق سپیدار', 'error');
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [activeBranchId, notify]);

  const loadTabData = useCallback(async () => {
    if (postgresRequired) return;
    const seq = ++tabLoadSeqRef.current;
    const df = activeDateFilter;
    const stagingOffset = (Math.max(1, stagingPage) - 1) * stagingPageSize;
    try {
      if (activeTab === 'master_reconcile') {
        setLoadingStaging(true);
        const [stgRes, mapRes, candRes] = await Promise.all([
          fetchSepidarStagingRecords({
            branchId: activeBranchId,
            entityGroup: 'master',
            entityType: (entityFilter || undefined) as SepidarEntityType | undefined,
            sourceIds: focusedMissingSourceIds.length > 0 ? focusedMissingSourceIds : undefined,
            matchStatus: statusFilter || undefined,
            titleMismatch: titleMismatchFilter || undefined,
            search: searchText || undefined,
            jalaliDate: df.jalaliDate,
            dateFrom: df.dateFrom,
            dateTo: df.dateTo,
            limit: stagingPageSize,
            offset: stagingOffset,
          }),
          fetchSepidarStatusMappings(activeBranchId),
          fetchSepidarErpCandidates(activeBranchId).catch(() => null),
        ]);
        if (seq !== tabLoadSeqRef.current) return;
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        setStagingTitleMismatchCount(stgRes.titleMismatchCount || 0);
        setStagingTitleSyncEligibleCount(stgRes.titleSyncEligibleCount || 0);
        setStatusMappings(mapRes.mappings);
        if (candRes) setErpCandidates(candRes.candidates);
        if (stagingOffset >= stgRes.total && stagingPage > 1 && stgRes.total > 0) {
          setStagingPage(Math.max(1, Math.ceil(stgRes.total / stagingPageSize)));
        }
      } else if (activeTab === 'sales_docs') {
        setLoadingStaging(true);
        const stgRes = await fetchSepidarStagingRecords({
          branchId: activeBranchId,
          entityType: 'sale_invoice',
          matchStatus: statusFilter || undefined,
          search: searchText || undefined,
          jalaliDate: df.jalaliDate,
          dateFrom: df.dateFrom,
          dateTo: df.dateTo,
          limit: stagingPageSize,
          offset: stagingOffset,
        });
        if (seq !== tabLoadSeqRef.current) return;
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        if (stagingOffset >= stgRes.total && stagingPage > 1 && stgRes.total > 0) {
          setStagingPage(Math.max(1, Math.ceil(stgRes.total / stagingPageSize)));
        }
      } else if (activeTab === 'purchase_docs') {
        setLoadingStaging(true);
        const stgRes = await fetchSepidarStagingRecords({
          branchId: activeBranchId,
          entityType: 'purchase_invoice',
          matchStatus: statusFilter || undefined,
          search: searchText || undefined,
          jalaliDate: df.jalaliDate,
          dateFrom: df.dateFrom,
          dateTo: df.dateTo,
          limit: stagingPageSize,
          offset: stagingOffset,
        });
        if (seq !== tabLoadSeqRef.current) return;
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        if (stagingOffset >= stgRes.total && stagingPage > 1 && stgRes.total > 0) {
          setStagingPage(Math.max(1, Math.ceil(stgRes.total / stagingPageSize)));
        }
      } else if (activeTab === 'treasury_docs') {
        setLoadingStaging(true);
        const targetType =
          entityFilter === 'receipt' || entityFilter === 'payment' || entityFilter === 'offsetting'
            ? (entityFilter as SepidarEntityType)
            : undefined;
        const stgRes = await fetchSepidarStagingRecords({
          branchId: activeBranchId,
          entityType: targetType,
          entityTypes: targetType ? undefined : ['receipt', 'payment', 'offsetting'],
          matchStatus: statusFilter || undefined,
          search: searchText || undefined,
          jalaliDate: df.jalaliDate,
          dateFrom: df.dateFrom,
          dateTo: df.dateTo,
          limit: stagingPageSize,
          offset: stagingOffset,
        });
        if (seq !== tabLoadSeqRef.current) return;
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        if (stagingOffset >= stgRes.total && stagingPage > 1 && stgRes.total > 0) {
          setStagingPage(Math.max(1, Math.ceil(stgRes.total / stagingPageSize)));
        }
      } else if (activeTab === 'document_transfer') {
        setLoadingStaging(true);
        const [stgRes, smRes] = await Promise.all([
          fetchSepidarStagingRecords({
            branchId: activeBranchId,
            entityGroup: 'document',
            entityType: (entityFilter || undefined) as SepidarEntityType | undefined,
            matchStatus: statusFilter || undefined,
            search: searchText || undefined,
            jalaliDate: df.jalaliDate,
            dateFrom: df.dateFrom,
            dateTo: df.dateTo,
            limit: stagingPageSize,
            offset: stagingOffset,
          }),
          fetchSepidarStatusMappings(activeBranchId).catch(() => ({ ok: true, mappings: [] })),
        ]);
        if (seq !== tabLoadSeqRef.current) return;
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        if (Array.isArray(smRes.mappings)) setStatusMappings(smRes.mappings);
        if (stagingOffset >= stgRes.total && stagingPage > 1 && stgRes.total > 0) {
          setStagingPage(Math.max(1, Math.ceil(stgRes.total / stagingPageSize)));
        }
      } else if (activeTab === 'operations_logs') {
        setLoadingOpsLogs(true);
        const [runsRes, errRes] = await Promise.all([
          fetchSepidarSyncRuns(activeBranchId, df, {
            limit: syncRunsPageSize,
            offset: (Math.max(1, syncRunsPage) - 1) * syncRunsPageSize,
          }),
          fetchSepidarErrors(activeBranchId, df, {
            limit: errorsPageSize,
            offset: (Math.max(1, errorsPage) - 1) * errorsPageSize,
            search: opsSearchText || undefined,
          }),
        ]);
        if (seq !== tabLoadSeqRef.current) return;
        setSyncRunsList(runsRes.runs);
        setSyncRunsTotal(runsRes.total);
        setErrorsList(errRes.errors);
        setErrorsTotal(errRes.total);
      } else if (activeTab === 'transfer_history') {
        setLoadingHistory(true);
        const res = await fetchSepidarTransferHistory(activeBranchId, df, {
          historyLimit: historyPageSize,
          historyOffset: (Math.max(1, historyPage) - 1) * historyPageSize,
          docsLimit: importedDocsPageSize,
          docsOffset: (Math.max(1, importedDocsPage) - 1) * importedDocsPageSize,
          auditLimit: auditLogsPageSize,
          auditOffset: (Math.max(1, auditLogsPage) - 1) * auditLogsPageSize,
          search: historySearchText || undefined,
        });
        if (seq !== tabLoadSeqRef.current) return;
        setTransferData({
          history: res.history,
          historyTotal: res.historyTotal ?? res.history.length,
          importedDocuments: res.importedDocuments,
          importedDocumentsTotal: res.importedDocumentsTotal ?? res.importedDocuments.length,
          auditLogs: res.auditLogs,
          auditLogsTotal: res.auditLogsTotal ?? res.auditLogs.length,
        });
      } else if (activeTab === 'operation_history') {
        setLoadingOpHistory(true);
        const res = await fetchSepidarOperationHistory(activeBranchId, df, {
          limit: opHistoryPageSize,
          offset: (Math.max(1, opHistoryPage) - 1) * opHistoryPageSize,
          search: opHistorySearch || undefined,
        });
        if (seq !== tabLoadSeqRef.current) return;
        setOpHistoryLogs(res.logs);
        setOpHistoryTotal(res.total);
      }
    } catch (err: any) {
      if (seq !== tabLoadSeqRef.current) return;
      if (err instanceof SepidarApiError && err.postgresRequired) {
        setPostgresRequired(true);
      } else {
        notify(err?.message || 'خطا در بارگذاری داده‌های این بخش', 'error');
      }
    } finally {
      if (seq === tabLoadSeqRef.current) {
        setLoadingStaging(false);
        setLoadingOpsLogs(false);
        setLoadingHistory(false);
        setLoadingOpHistory(false);
      }
    }
  }, [
    activeBranchId,
    activeDateFilter,
    activeTab,
    auditLogsPage,
    auditLogsPageSize,
    entityFilter,
    errorsPage,
    errorsPageSize,
    focusedMissingSourceIds,
    historyPage,
    historyPageSize,
    historySearchText,
    importedDocsPage,
    importedDocsPageSize,
    notify,
    opHistoryPage,
    opHistoryPageSize,
    opHistorySearch,
    opsSearchText,
    postgresRequired,
    searchText,
    stagingPage,
    stagingPageSize,
    statusFilter,
    syncRunsPage,
    syncRunsPageSize,
    titleMismatchFilter,
  ]);

  useEffect(() => {
    setPostgresRequired(serverMode !== 'postgres');
    loadOverview();
  }, [activeBranchId, serverMode, loadOverview]);

  useEffect(() => {
    const pendingFocus = pendingMissingFocusRef.current;
    if (activeTab === 'master_reconcile' && pendingFocus && pendingFocus.length > 0) {
      pendingMissingFocusRef.current = null;
      setEntityFilter('item');
      setFocusedMissingSourceIds(pendingFocus);
    } else {
      setEntityFilter('');
      setFocusedMissingSourceIds([]);
    }
    setStatusFilter('');
    setTitleMismatchFilter('');
    setStagingTitleMismatchCount(0);
    setStagingTitleSyncEligibleCount(0);
    setSearchText('');
    setSelectedDocIds([]);
    setSelectedMasterMap({});
    setStagingPage(1);
    setSyncRunsPage(1);
    setErrorsPage(1);
    setHistoryPage(1);
    setImportedDocsPage(1);
    setAuditLogsPage(1);
  }, [activeTab]);

  // Reset staging page to 1 when branch, filters, search, date filter, or pageSize changes
  useEffect(() => {
    setStagingPage(1);
    setSelectedDocIds([]);
    setSelectedMasterMap({});
  }, [activeBranchId, entityFilter, focusedMissingSourceIds, statusFilter, titleMismatchFilter, searchText, activeDateFilter, stagingPageSize]);

  // Reset operations_logs pages when filters or search change
  useEffect(() => {
    setSyncRunsPage(1);
    setErrorsPage(1);
  }, [activeBranchId, activeDateFilter]);

  useEffect(() => {
    setErrorsPage(1);
  }, [opsSearchText, errorsPageSize]);

  useEffect(() => {
    setSyncRunsPage(1);
  }, [syncRunsPageSize]);

  // Reset transfer_history pages when filters or search change
  useEffect(() => {
    setHistoryPage(1);
    setImportedDocsPage(1);
    setAuditLogsPage(1);
  }, [activeBranchId, activeDateFilter, historySearchText]);

  useEffect(() => {
    setHistoryPage(1);
  }, [historyPageSize]);

  useEffect(() => {
    setImportedDocsPage(1);
  }, [importedDocsPageSize]);

  useEffect(() => {
    setAuditLogsPage(1);
  }, [auditLogsPageSize]);

  useEffect(() => {
    setOpHistoryPage(1);
  }, [activeBranchId, activeDateFilter, opHistorySearch, opHistoryPageSize]);

  useEffect(() => {
    if (
      !postgresRequired &&
      activeTab !== 'daily_dashboard' &&
      activeTab !== 'connection' &&
      activeTab !== 'monthly_report' &&
      activeTab !== 'account_review' &&
      activeTab !== 'customer_statement' &&
      activeTab !== 'product_pricing'
    ) {
      loadTabData();
    }
  }, [activeTab, postgresRequired, loadTabData]);

  useEffect(() => {
    if (activeTab === 'master_reconcile' && pendingScrollStatusMapRef.current && !loadingStaging) {
      pendingScrollStatusMapRef.current = false;
      requestAnimationFrame(() => {
        statusMappingSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }, [activeTab, loadingStaging]);

  const handleRecomputeMatches = async () => {
    setBusyAction(true);
    try {
      const res = await recomputeSepidarMatchesApi(activeBranchId);
      const resetPart =
        res.resetInvalidItemLinksCount && res.resetInvalidItemLinksCount > 0
          ? ` — ${res.resetInvalidItemLinksCount.toLocaleString('fa-IR')} اتصال نامعتبر قبلی کالا (انبار یا دوره غیرفعال) بازنشانی شد`
          : '';
      const docPart =
        res.updatedDocCount > 0 ? ` و ${res.updatedDocCount.toLocaleString('fa-IR')} سند` : '';
      notify(
        `تطبیق مجدد اطلاعات پایه انجام شد (${res.updatedMasterCount.toLocaleString('fa-IR')} رکورد پایه${docPart} به‌روزرسانی گردید${resetPart}).`
      );
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در محاسبه مجدد تطبیق', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const openEditMasterModal = (
    rec: SepidarStagingRecord,
    action: 'approve_create' | 'approve_update',
    erpRecordId?: string,
    erpEntityType?: string
  ) => {
    const p = rec.payload || {};
    if (rec.entityType === 'item') {
      const info = analyzeSepidarItemPayload(p);
      const unitInfo = resolveSepidarItemUnit(p, 'عدد');
      const grpInfo = extractSepidarItemGroupInfo(p);
      const cats = erpCandidates?.productCategories || [];
      const normText = (s?: string | null) =>
        String(s || '')
          .trim()
          .toLowerCase()
          .replace(/ي/g, 'ی')
          .replace(/ك/g, 'ک')
          .replace(/\s+/g, ' ');
      const matchedCat = grpInfo.groupTitle
        ? cats.find((c) => normText(c.name) === normText(grpInfo.groupTitle))
        : undefined;
      setOverrideTitle(info.cleanTitle || (info.titleIsBarcode ? '' : info.rawTitle));
      setOverrideAccCode(info.code || '');
      setOverrideBarcode(info.effectiveBarcode || '');
      setOverrideUnit(unitInfo.unit);
      setOverrideCategoryId(matchedCat?.id || cats[0]?.id || '');
      setOverrideCreateSepidarCat(Boolean(action === 'approve_create' && grpInfo.groupTitle && !matchedCat));
      setOverrideSupplyType(matchedCat?.defaultSupplyType || 'produced');
    } else if (rec.entityType === 'party') {
      const fullName = [p.Title, p.Name || p.FirstName, p.LastName]
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .join(' ');
      setOverrideTitle(fullName);
      setOverrideAccCode(String(p.Code || '').trim());
      setOverrideBarcode('');
      setOverrideCategoryId('');
      setOverrideCreateSepidarCat(false);
    } else {
      setOverrideTitle(String(p.Title || rec.displayTitle || '').trim());
      setOverrideAccCode(String(p.Code || '').trim());
      setOverrideBarcode('');
      setOverrideCategoryId('');
      setOverrideCreateSepidarCat(false);
    }
    setEditMasterModal({
      record: rec,
      action,
      erpRecordId: erpRecordId || rec.erpRecordId || rec.suggestedErpId || undefined,
      erpEntityType:
        rec.entityType === 'item'
          ? 'product'
          : erpEntityType || rec.erpEntityType || undefined,
    });
  };

  const handleMasterDecision = async (
    rec: SepidarStagingRecord,
    action: 'approve_create' | 'approve_update' | 'link_existing' | 'reset_to_review',
    erpRecordId?: string,
    erpEntityType?: string,
    overrideFields?: SepidarMasterOverrideFields
  ) => {
    setBusyAction(true);
    try {
      const res = await applySepidarMasterDecisionApi({
        stagingId: rec.id,
        action,
        erpRecordId,
        erpEntityType,
        overrideFields,
        branchId: activeBranchId,
      });
      notify(res.message);
      setLinkRecord(null);
      setEditMasterModal(null);
      await Promise.all([loadOverview(), loadTabData()]);
      if (onRefreshFromServer) await onRefreshFromServer();
    } catch (err: any) {
      notify(err?.message || 'خطا در اعمال تصمیم اطلاعات پایه', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const canSelectMasterForBatchLink = useCallback((rec: SepidarStagingRecord): boolean => {
    return (
      rec.matchStatus !== 'transferred' &&
      rec.matchStatus !== 'rejected' &&
      Boolean(rec.suggestedErpId)
    );
  }, []);

  const canCreateProductFromSepidar = useCallback((rec: SepidarStagingRecord): boolean => {
    return (
      rec.entityType === 'item' &&
      rec.matchStatus !== 'transferred' &&
      rec.matchStatus !== 'approved' &&
      rec.matchStatus !== 'rejected' &&
      !rec.erpRecordId &&
      !rec.suggestedErpId
    );
  }, []);

  const canSyncProductTitleFromSepidar = useCallback((rec: SepidarStagingRecord): boolean => {
    if (rec.entityType !== 'item' || rec.erpEntityType !== 'product' || !rec.erpRecordId) {
      return false;
    }
    if (rec.matchStatus === 'rejected') return false;
    const hasTitleDiff = (rec.diffSummary || []).some((d) => d.field === 'Title');
    if (!hasTitleDiff) return false;
    const info = analyzeSepidarItemPayload(rec.payload || {});
    if (info.titleIsBarcode && !info.cleanTitle) return false;
    return Boolean((info.cleanTitle || (!info.titleIsBarcode ? info.rawTitle : '')).trim());
  }, []);

  const loadBatchCreatePreview = useCallback(
    async (opts: {
      mode: 'selected' | 'all_unmatched';
      stagingIds?: string[];
      onlyActive: boolean;
      onlySoldInInvoices: boolean;
      defaultCategoryId: string;
      autoCreateCategories: boolean;
      defaultUnitFallback: 'عدد' | 'کیلو';
      defaultSupplyType: 'produced' | 'resale' | 'repackaged';
      perItemOverrides: Record<string, SepidarMasterOverrideFields>;
    }) => {
      setBatchCreateModal((prev) => ({
        ...opts,
        loading: true,
        preview: prev?.preview || null,
      }));
      try {
        const res = await batchCreateSepidarProductsApi({
          mode: opts.mode,
          stagingIds: opts.mode === 'selected' ? opts.stagingIds : undefined,
          dryRun: true,
          onlyActive: opts.onlyActive,
          onlySoldInInvoices: opts.onlySoldInInvoices,
          defaultCategoryId: opts.defaultCategoryId || undefined,
          autoCreateCategories: opts.autoCreateCategories,
          defaultUnitFallback: opts.defaultUnitFallback,
          defaultSupplyType: opts.defaultSupplyType,
          perItemOverrides: opts.perItemOverrides,
          branchId: activeBranchId,
        });
        setBatchCreateModal((prev) =>
          prev
            ? {
                ...prev,
                loading: false,
                preview: res,
              }
            : null
        );
      } catch (err: any) {
        setBatchCreateModal((prev) => (prev ? { ...prev, loading: false } : null));
        notify(err?.message || 'خطا در تهیه پیش‌نمایش ارسال محصولات به ERP', 'error');
      }
    },
    [activeBranchId, notify]
  );

  const handleOpenBatchCreateProductsModal = async (
    mode: 'selected' | 'all_unmatched',
    stagingIds?: string[]
  ) => {
    if (mode === 'selected' && (!stagingIds || stagingIds.length === 0)) return;
    const defaultCategoryId = erpCandidates?.productCategories?.[0]?.id || '';
    await loadBatchCreatePreview({
      mode,
      stagingIds,
      onlyActive: mode === 'all_unmatched',
      onlySoldInInvoices: false,
      defaultCategoryId,
      autoCreateCategories: true,
      defaultUnitFallback: 'عدد',
      defaultSupplyType: 'produced',
      perItemOverrides: {},
    });
  };

  const handleConfirmBatchCreateProducts = async () => {
    if (!batchCreateModal || !batchCreateModal.preview || batchCreateModal.preview.eligibleCount === 0) return;
    setBusyAction(true);
    try {
      const res = await batchCreateSepidarProductsApi({
        mode: batchCreateModal.mode,
        stagingIds: batchCreateModal.mode === 'selected' ? batchCreateModal.stagingIds : undefined,
        dryRun: false,
        onlyActive: batchCreateModal.onlyActive,
        onlySoldInInvoices: batchCreateModal.onlySoldInInvoices,
        defaultCategoryId: batchCreateModal.defaultCategoryId || undefined,
        autoCreateCategories: batchCreateModal.autoCreateCategories,
        defaultUnitFallback: batchCreateModal.defaultUnitFallback,
        defaultSupplyType: batchCreateModal.defaultSupplyType,
        perItemOverrides: batchCreateModal.perItemOverrides,
        branchId: activeBranchId,
      });
      setBatchCreateModal(null);
      setSelectedMasterMap({});
      notify(res.message);
      await Promise.all([loadOverview(), loadTabData()]);
      if (res.createdCount > 0 && onRefreshFromServer) await onRefreshFromServer();
    } catch (err: any) {
      notify(err?.message || 'خطا در ارسال دسته‌ای محصولات به ERP', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenBatchAllMatchedModal = async () => {
    setBatchMasterConfirm({ mode: 'all_matched', previewCount: null, loadingPreview: true });
    try {
      const res = await applySepidarBatchMasterLinkApi({
        mode: 'all_matched',
        entityType: (entityFilter || '') as SepidarEntityType | '',
        dryRun: true,
        branchId: activeBranchId,
      });
      setBatchMasterConfirm((prev) =>
        prev && prev.mode === 'all_matched'
          ? { mode: 'all_matched', previewCount: res.linkedCount, loadingPreview: false }
          : prev
      );
    } catch (err: any) {
      setBatchMasterConfirm((prev) =>
        prev && prev.mode === 'all_matched'
          ? { mode: 'all_matched', previewCount: null, loadingPreview: false }
          : prev
      );
      notify(err?.message || 'خطا در محاسبه تعداد رکوردهای قابل اتصال دسته‌ای', 'error');
    }
  };

  const handleConfirmBatchMasterLink = async () => {
    if (!batchMasterConfirm) return;
    const mode = batchMasterConfirm.mode;
    if (mode === 'selected' && selectedLinkIds.length === 0) {
      setBatchMasterConfirm(null);
      return;
    }
    setBusyAction(true);
    try {
      const res = await applySepidarBatchMasterLinkApi({
        mode,
        stagingIds: mode === 'selected' ? selectedLinkIds : undefined,
        entityType: (entityFilter || '') as SepidarEntityType | '',
        branchId: activeBranchId,
      });
      setBatchMasterConfirm(null);
      setSelectedMasterMap({});
      if (res.linkedCount > 0) {
        const skippedPart =
          res.skippedCount > 0
            ? ` (${res.skippedCount.toLocaleString('fa-IR')} مورد فاقد تطبیق یکتا یا نیازمند بررسی رد شد)`
            : '';
        notify(
          `${res.linkedCount.toLocaleString('fa-IR')} رکورد اطلاعات پایه به‌صورت دسته‌ای به ERP متصل شد${skippedPart}.`
        );
      } else {
        notify('هیچ رکورد واجد شرایطی برای اتصال دسته‌ای یافت نشد.', 'error');
      }
      await Promise.all([loadOverview(), loadTabData()]);
      if (res.linkedCount > 0 && onRefreshFromServer) await onRefreshFromServer();
    } catch (err: any) {
      notify(err?.message || 'خطا در تطبیق دسته‌ای اطلاعات پایه', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenTitleSyncPreview = async (
    mode: 'selected' | 'all_mismatched',
    stagingIds?: string[]
  ) => {
    if (mode === 'selected' && (!stagingIds || stagingIds.length === 0)) return;
    setBusyAction(true);
    try {
      const res = await previewSepidarProductTitleSyncApi({
        mode,
        stagingIds,
        branchId: activeBranchId,
      });
      if (res.preview.eligibleCount === 0 && res.preview.skippedCount === 0) {
        notify('هیچ محصول متصل به ERP با مغایرت عنوان برای یکسان‌سازی یافت نشد.');
        return;
      }
      setTitleSyncPreview({ preview: res.preview, stagingIds });
    } catch (err: any) {
      notify(err?.message || 'خطا در تهیه پیش‌نمایش یکسان‌سازی عنوان محصولات', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleApplyTitleSync = async () => {
    if (!titleSyncPreview || titleSyncPreview.preview.eligibleCount === 0) return;
    setBusyAction(true);
    try {
      const res = await applySepidarProductTitleSyncApi({
        mode: titleSyncPreview.preview.mode,
        stagingIds: titleSyncPreview.stagingIds,
        branchId: activeBranchId,
      });
      setTitleSyncPreview(null);
      setSelectedMasterMap({});
      if (res.updatedCount > 0) {
        const skippedPart =
          res.skippedCount > 0
            ? ` (${res.skippedCount.toLocaleString('fa-IR')} مورد محافظت‌شده/ردشده)`
            : '';
        notify(
          `عنوان ${res.updatedCount.toLocaleString('fa-IR')} محصول نهایی در ERP از صندوق سپیدار یکسان‌سازی شد${skippedPart}.`
        );
      } else {
        notify('هیچ عنوان محصولی نیاز به تغییر نداشت.');
      }
      await Promise.all([loadOverview(), loadTabData()]);
      if (res.updatedCount > 0 && onRefreshFromServer) await onRefreshFromServer();
    } catch (err: any) {
      notify(err?.message || 'خطا در یکسان‌سازی عنوان محصولات ERP', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setBusyAction(true);
    try {
      if (rejectTarget.entityGroup === 'master') {
        await applySepidarMasterDecisionApi({
          stagingId: rejectTarget.id,
          action: 'reject',
          rejectReason: rejectReason || 'ردشده توسط کاربر',
          branchId: activeBranchId,
        });
      } else {
        await rejectSepidarStagingRecordApi(rejectTarget.id, rejectReason || 'ردشده توسط کاربر', activeBranchId);
      }
      setRejectTarget(null);
      setRejectReason('');
      notify('رکورد با دلیل مشخص‌شده رد شد.');
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در رد رکورد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveStatusMapping = async (
    m: SepidarStatusMappingRecord,
    meaning: SepidarMappedStatusMeaning,
    labelFa: string,
    isConfirmed: boolean
  ) => {
    setBusyAction(true);
    try {
      await saveSepidarStatusMappingApi({
        codeGroup: m.codeGroup,
        rawCode: m.rawCode,
        mappedMeaning: meaning,
        labelFa,
        isConfirmed,
        branchId: activeBranchId,
      });
      notify(`نگاشت کد خام ${m.rawCode} ذخیره شد.`);
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در ذخیره نگاشت کد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenDocumentPreview = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      const res = await previewSepidarDocumentTransferApi(ids, activeBranchId);
      setDocPreview(res.preview);
      setAllowDupWarnings(false);
      setTransferNotes('');
    } catch (err: any) {
      notify(err?.message || 'خطا در تهیه پیش‌نمایش انتقال اسناد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCommitDocumentTransfer = async () => {
    if (!docPreview || docPreview.eligibleIds.length === 0) return;
    setBusyAction(true);
    try {
      const res = await approveSepidarDocumentTransferApi({
        stagingIds: docPreview.eligibleIds,
        allowDuplicateWarnings: allowDupWarnings,
        notes: transferNotes,
        branchId: activeBranchId,
      });
      setDocPreview(null);
      setSelectedDocIds([]);
      notify(res.message);
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در انتقال اسناد تاییدشده', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const activePrimaryGroup: SepidarPrimaryGroup = SUBTAB_TO_GROUP[activeTab];

  const primaryGroupTabs: TabOption<SepidarPrimaryGroup>[] = useMemo(() => {
    const c = overview?.countsByEntity || {};
    const masterPending = SEPIDAR_MASTER_ENTITY_TYPES.reduce(
      (sum, et) => sum + (c[et]?.pending || 0) + (c[et]?.needsReview || 0),
      0
    );
    const docPending =
      (c.sale_invoice?.pending || 0) +
      (c.sale_invoice?.needsReview || 0) +
      (c.purchase_invoice?.pending || 0) +
      (c.purchase_invoice?.needsReview || 0) +
      (c.receipt?.pending || 0) +
      (c.receipt?.needsReview || 0) +
      (c.payment?.pending || 0) +
      (c.payment?.needsReview || 0) +
      (c.offsetting?.pending || 0) +
      (c.offsetting?.needsReview || 0);
    const totalDocs =
      (c.sale_invoice?.total || 0) +
      (c.purchase_invoice?.total || 0) +
      (c.receipt?.total || 0) +
      (c.payment?.total || 0) +
      (c.offsetting?.total || 0);

    return [
      { id: 'dashboard', label: 'داشبورد و گزارش فروش', icon: LayoutDashboard },
      { id: 'documents', label: 'اسناد و گردش‌ها', icon: ShoppingCart, count: totalDocs || undefined },
      {
        id: 'reconcile',
        label: 'تطبیق و انتقال به ERP',
        icon: GitCompare,
        count: masterPending + docPending || undefined,
        badge: overview?.unmappedCodesCount ? `${overview.unmappedCodesCount} نگاشت‌نشده` : undefined,
      },
      {
        id: 'settings',
        label: 'تنظیمات سرویس و خطاها',
        icon: Server,
        count: overview?.unresolvedErrorsCount || undefined,
      },
      {
        id: 'operation_history',
        label: 'تاریخچه عملیات',
        icon: ClipboardList,
      },
    ];
  }, [overview]);

  const allSubTabsByGroup: Record<SepidarPrimaryGroup, TabOption<SepidarSubTab>[]> = useMemo(() => {
    const c = overview?.countsByEntity || {};
    const masterPending = SEPIDAR_MASTER_ENTITY_TYPES.reduce(
      (sum, et) => sum + (c[et]?.pending || 0) + (c[et]?.needsReview || 0),
      0
    );
    const docPending =
      (c.sale_invoice?.pending || 0) +
      (c.sale_invoice?.needsReview || 0) +
      (c.purchase_invoice?.pending || 0) +
      (c.purchase_invoice?.needsReview || 0) +
      (c.receipt?.pending || 0) +
      (c.receipt?.needsReview || 0) +
      (c.payment?.pending || 0) +
      (c.payment?.needsReview || 0) +
      (c.offsetting?.pending || 0) +
      (c.offsetting?.needsReview || 0);

    const groups: Record<SepidarPrimaryGroup, TabOption<SepidarSubTab>[]> = {
      dashboard: [
        { id: 'daily_dashboard', label: 'داشبورد روزانه فروش و صندوق', icon: LayoutDashboard },
        { id: 'monthly_report', label: 'گزارش ماهانه تطبیق فروش', icon: BarChart3 },
      ],
      documents: [
        { id: 'sales_docs', label: 'اسناد فروش', icon: ShoppingCart, count: c.sale_invoice?.total },
        { id: 'purchase_docs', label: 'اسناد خرید', icon: ShoppingBag, count: c.purchase_invoice?.total },
        {
          id: 'treasury_docs',
          label: 'دریافت‌ها، پرداخت‌ها و تهاتر',
          icon: Wallet,
          count: (c.receipt?.total || 0) + (c.payment?.total || 0) + (c.offsetting?.total || 0),
        },
        { id: 'account_review', label: 'مرور حساب', icon: Scale },
        { id: 'customer_statement', label: 'صورت‌حساب مشتری', icon: Users },
      ],
      reconcile: [
        {
          id: 'master_reconcile',
          label: 'تطبیق و نگاشت اطلاعات پایه',
          icon: GitCompare,
          count: masterPending,
          badge: overview?.unmappedCodesCount ? `${overview.unmappedCodesCount} کد خام` : undefined,
        },
        { id: 'product_pricing', label: 'به‌روزرسانی قیمت محصولات', icon: Tag },
        { id: 'document_transfer', label: 'تأیید و انتقال اسناد به ERP', icon: FileCheck2, count: docPending },
      ],
      settings: [
        { id: 'connection', label: 'اتصال و وضعیت سرویس ویندوزی', icon: Server, count: overview?.agents.length },
        {
          id: 'operations_logs',
          label: 'عملیات و خطاها',
          icon: AlertTriangle,
          count: overview?.unresolvedErrorsCount,
        },
        { id: 'transfer_history', label: 'سابقه تأییدها و انتقال', icon: History },
      ],
      operation_history: [{ id: 'operation_history', label: 'تاریخچه عملیات سپیدار', icon: ClipboardList }],
    };

    if (!currentUser) return groups;
    const canViewOpHistory =
      canAccessSubTab(currentUser, 'sepidar_pos', 'operation_history') ||
      canAccessSubTab(currentUser, 'sepidar_pos', 'operations_logs') ||
      canAccessSubTab(currentUser, 'sepidar_pos', 'transfer_history');
    const filtered: Record<SepidarPrimaryGroup, TabOption<SepidarSubTab>[]> = {
      dashboard: groups.dashboard.filter((t) => canAccessSubTab(currentUser, 'sepidar_pos', t.id)),
      documents: groups.documents.filter((t) => canAccessSubTab(currentUser, 'sepidar_pos', t.id)),
      reconcile: groups.reconcile.filter((t) => canAccessSubTab(currentUser, 'sepidar_pos', t.id)),
      settings: groups.settings.filter((t) => canAccessSubTab(currentUser, 'sepidar_pos', t.id)),
      operation_history: canViewOpHistory ? groups.operation_history : [],
    };
    return filtered;
  }, [overview, currentUser]);

  const subTabsForActiveGroup: TabOption<SepidarSubTab>[] = useMemo(() => {
    return allSubTabsByGroup[activePrimaryGroup] || [];
  }, [allSubTabsByGroup, activePrimaryGroup]);

  useEffect(() => {
    if (!currentUser) return;
    if (
      activeTab === 'operation_history' &&
      (canAccessSubTab(currentUser, 'sepidar_pos', 'operation_history') ||
        canAccessSubTab(currentUser, 'sepidar_pos', 'operations_logs') ||
        canAccessSubTab(currentUser, 'sepidar_pos', 'transfer_history'))
    ) {
      return;
    }
    if (canAccessSubTab(currentUser, 'sepidar_pos', activeTab)) return;
    const firstAllowed =
      allSubTabsByGroup.dashboard[0]?.id ||
      allSubTabsByGroup.documents[0]?.id ||
      allSubTabsByGroup.reconcile[0]?.id ||
      allSubTabsByGroup.settings[0]?.id ||
      allSubTabsByGroup.operation_history[0]?.id;
    if (firstAllowed && firstAllowed !== activeTab) {
      setActiveTab(firstAllowed);
    }
  }, [currentUser, activeTab, allSubTabsByGroup]);

  const handleResyncBranchAgentsRange = useCallback(async () => {
    const eligible = (overview?.agents || []).filter(
      (a) => a.branchConfirmed && a.status !== 'revoked'
    );
    if (eligible.length === 0) {
      notify('هیچ عامل ویندوزی فعال و تأییدشده‌ای برای این شعبه یافت نشد.', 'error');
      return;
    }
    setResyncingRange(true);
    try {
      await Promise.all(
        eligible.map((ag) =>
          updateSepidarAgentApi(
            ag.agentId,
            { resetAllCheckpoints: true, requestManualSync: true },
            activeBranchId
          )
        )
      );
      const first = eligible[0];
      const dStart = formatSyncStartDateDualFa(first.syncStartDate)?.jalali;
      const dEnd = formatSyncStartDateDualFa(first.syncEndDate)?.jalali;
      const rangeText =
        !dStart && !dEnd ? 'کل بازه تنظیم‌شده' : `بازه ${dStart || 'ابتدا'} تا ${dEnd || 'اکنون'}`;
      notify(
        `درخواست بازخوانی مجدد اطلاعات برای ${eligible.length.toLocaleString('fa-IR')} سرویس فعال ثبت شد (طبق ${rangeText}).`
      );
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در ثبت درخواست بازخوانی مجدد اطلاعات', 'error');
    } finally {
      setResyncingRange(false);
    }
  }, [overview, activeBranchId, notify, loadOverview, loadTabData]);

  const activeBranchName =
    overview?.branchName || branches.find((b) => b.id === activeBranchId)?.name || activeBranchId;

  return (
    <div className="space-y-5">
      <ModuleHeader
        icon={<Database className="w-5 h-5" />}
        title="مدیریت سرویس صندوق سپیدار"
        subtitle={`مخزن ایزوله بررسی، تطبیق و انتقال کنترل‌شده داده‌های ${SEPIDAR_DEFAULT_DB_NAME} (ریال) — جدا از اطلاعات عملیاتی ERP`}
        metaItems={[`شعبه فعال: ${activeBranchName}`, 'واحد مبالغ: ریال']}
        actions={
          !postgresRequired && (
            <div className="flex items-center gap-2">
              <ErpButton
                size="sm"
                variant="secondary"
                disabled={busyAction}
                icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
                onClick={handleRecomputeMatches}
              >
                بروزرسانی تطبیق‌ها
              </ErpButton>
              <ErpButton
                size="sm"
                variant="secondary"
                disabled={loadingOverview || loadingStaging}
                icon={<RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />}
                onClick={() => {
                  loadOverview();
                  if (
                    activeTab !== 'daily_dashboard' &&
                    activeTab !== 'connection' &&
                    activeTab !== 'monthly_report' &&
                    activeTab !== 'account_review' &&
                    activeTab !== 'customer_statement'
                  ) {
                    loadTabData();
                  }
                }}
              >
                بروزرسانی
              </ErpButton>
            </div>
          )
        }
      />

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
            notice.tone === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-[11px] opacity-70 hover:opacity-100">
            بستن
          </button>
        </div>
      )}

      {/* Top KPI Summary Strip */}
      {!postgresRequired && overview && (
        <KpiStrip
          items={[
            {
              label: 'عامل‌های ویندوزی متصل',
              value: `${overview.agents.filter((a) => a.online).length} / ${overview.agents.length}`,
              sublabel: overview.agents.some((a) => !a.branchConfirmed) ? 'در انتظار تایید شعبه' : 'شعبه تاییدشده',
              tone: overview.agents.some((a) => a.online) ? 'success' : 'default',
            },
            {
              label: 'در صف بررسی و تطبیق',
              value:
                (overview.countsByStatus.new || 0) +
                (overview.countsByStatus.matched || 0) +
                (overview.countsByStatus.needs_review || 0) +
                (overview.countsByStatus.conflict || 0),
              sublabel: `${overview.countsByStatus.updated_after_transfer || 0} تغییر پس از انتقال`,
              tone: 'info',
            },
            {
              label: 'منتقل‌شده با تایید کاربر',
              value: overview.countsByStatus.transferred || 0,
              sublabel: 'رکورد پایه + اسناد',
              tone: 'success',
            },
            {
              label: 'خطاهای باز و کدهای نگاشت‌نشده',
              value: overview.unresolvedErrorsCount + overview.unmappedCodesCount,
              sublabel: `${overview.unresolvedErrorsCount} خطا · ${overview.unmappedCodesCount} کد خام`,
              tone:
                overview.unresolvedErrorsCount + overview.unmappedCodesCount > 0 ? 'warning' : 'default',
            },
          ]}
        />
      )}

      <div className="space-y-2.5">
        <ModulePrimaryTabs
          moduleId="sepidar_pos"
          tabs={primaryGroupTabs}
          activeTab={activePrimaryGroup}
          onChange={(group) => {
            if (group !== activePrimaryGroup) {
              const firstInGroup = allSubTabsByGroup[group]?.[0]?.id || GROUP_DEFAULT_SUBTAB[group];
              setActiveTab(firstInGroup);
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-900/70 p-1.5">
          {subTabsForActiveGroup.map((sub) => {
            const Icon = sub.icon;
            const isActive = activeTab === sub.id;
            return (
              <button
                key={sub.id}
                type="button"
                onClick={() => setActiveTab(sub.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                  isActive
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm border border-slate-200 dark:border-slate-700'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 hover:bg-white/60 dark:hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                {Icon && <Icon className="w-3.5 h-3.5" />}
                <span>{sub.label}</span>
                {typeof sub.count === 'number' && sub.count > 0 && (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-black tabular-nums ${
                      isActive
                        ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                        : 'bg-slate-200/80 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {sub.count.toLocaleString('fa-IR')}
                  </span>
                )}
                {sub.badge && (
                  <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 dark:bg-amber-500/20 text-amber-800 dark:text-amber-300">
                    {sub.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Global Date / Financial Period Filter Bar (all tabs except Daily Dashboard & Connection) */}
      {!postgresRequired && activeTab !== 'daily_dashboard' && activeTab !== 'connection' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-black text-slate-700 dark:text-slate-200">
              <Calendar className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              فیلتر تاریخ / دوره:
            </span>
            <select
              value={dateFilterMode}
              onChange={(e) => {
                const next = e.target.value as SepidarDateFilterMode;
                setDateFilterMode(next);
                if (next === 'period' && !filterPeriodId) {
                  setFilterPeriodId(activePeriodId || periods[0]?.id || '');
                }
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
            >
              <option value="all">همه زمان‌ها</option>
              {periods.length > 0 && <option value="period">بر اساس دوره مالی</option>}
              <option value="single">یک روز مشخص (شمسی)</option>
              <option value="range">بازه تاریخ (از ... تا ...)</option>
            </select>

            {dateFilterMode === 'period' && periods.length > 0 && (
              <select
                value={filterPeriodId}
                onChange={(e) => setFilterPeriodId(e.target.value)}
                className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                {periods.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                    {pr.isActive ? ' (فعال)' : ''}
                  </option>
                ))}
              </select>
            )}

            {dateFilterMode === 'single' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  dir="ltr"
                  value={filterSingleJalali}
                  onChange={(e) => setFilterSingleJalali(e.target.value)}
                  placeholder="1405/01/15"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setFilterSingleJalali(getTodayJalaliStr())}
                  className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  امروز
                </button>
              </div>
            )}

            {dateFilterMode === 'range' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">از:</span>
                <input
                  type="text"
                  dir="ltr"
                  value={filterRangeFrom}
                  onChange={(e) => setFilterRangeFrom(e.target.value)}
                  placeholder="1405/01/01"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400">تا:</span>
                <input
                  type="text"
                  dir="ltr"
                  value={filterRangeTo}
                  onChange={(e) => setFilterRangeTo(e.target.value)}
                  placeholder="1405/01/31"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
              </div>
            )}
          </div>

          {dateFilterMode !== 'all' && (
            <div className="flex items-center gap-2 text-xs">
              {activeDateFilter.label && (
                <span className="font-bold text-cyan-700 dark:text-cyan-400">
                  بازه فعال: {activeDateFilter.label}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setDateFilterMode('all');
                  setFilterRangeFrom('');
                  setFilterRangeTo('');
                }}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                پاک‌سازی
              </button>
            </div>
          )}
        </div>
      )}

      {/* Preview / Non-PostgreSQL Mode Safe Notice */}
      {postgresRequired ? (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/30 p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h3 className="text-sm font-black text-amber-900 dark:text-amber-200">
                حالت پیش‌نمایش محلی فعال است (نیازمند سرور PostgreSQL)
              </h3>
              <p className="text-xs text-amber-800 dark:text-amber-300 leading-6">
                ذخیره‌سازی جداول ایزوله <span className="font-mono font-bold">sepidar_*</span>، مدیریت کلید عامل‌های ویندوزی، دریافت بسته‌های HTTPS از دیتابیس <span className="font-mono font-bold">{SEPIDAR_DEFAULT_DB_NAME}</span> و تایید دو مرحله‌ای روی سرور Ubuntu با اتصال PostgreSQL فعال می‌شود. در حالت پیش‌نمایش محلی هیچ داده جعلی یا تستی به صورت خودکار ساخته نمی‌شود.
              </p>
              <div className="text-[11px] text-amber-700 dark:text-amber-400 pt-1">
                برای فعال‌سازی روی سرور: مایگریشن{' '}
                <span className="font-mono font-bold">db/migrations/001_sepidar_pos_staging.sql</span> را اجرا کرده و سرویس ویندوزی پوشه{' '}
                <span className="font-mono font-bold">sepidar-agent-windows</span> را روی سیستم صندوق نصب کنید.
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* PHASE 1: DAILY SALES & CASH DASHBOARD (READ-ONLY ON ERP, STAGING-ONLY) */}
          {activeTab === 'daily_dashboard' && (
            <SepidarDailyDashboardView
              branchId={activeBranchId}
              branches={branches}
              currentUser={currentUser}
              onNotify={notify}
              onJumpToTab={(t) => setActiveTab(t as SepidarSubTab)}
            />
          )}

          {/* SUBSECTION 1: CONNECTION & AGENT STATUS */}
          {activeTab === 'connection' && (
            <SepidarAgentsAndSettingsView
              branchId={activeBranchId}
              branches={branches}
              periods={periods}
              activePeriodId={activePeriodId}
              isAdmin={isAdmin}
              agents={overview?.agents || []}
              checkpoints={overview?.checkpoints || []}
              countsByEntity={overview?.countsByEntity || {}}
              serverAgentRelease={overview?.serverAgentRelease || null}
              onChanged={loadOverview}
              onRefreshErp={onRefreshFromServer}
              onNotify={notify}
            />
          )}

          {/* ACCOUNT REVIEW / COUNTERPARTY TRIAL BALANCE */}
          {activeTab === 'account_review' && (
            <SepidarAccountReviewView
              branchId={activeBranchId}
              dateFilter={activeDateFilter}
              onOpenCustomerStatement={openCustomerStatement}
              onNotify={notify}
            />
          )}

          {/* CUSTOMER DEBIT / CREDIT STATEMENT */}
          {activeTab === 'customer_statement' && (
            <SepidarCustomerStatementView
              branchId={activeBranchId}
              dateFilter={activeDateFilter}
              initialCustomer={statementTargetCustomer}
              onInspectRecord={(rec) => setInspectRecord(rec)}
              onNotify={notify}
            />
          )}

          {/* PRODUCT SALE PRICE UPDATE & HISTORY */}
          {activeTab === 'product_pricing' && (
            <SepidarPricingPanel
              branchId={activeBranchId}
              onNotify={notify}
              onGoToMasterReconcile={() => setActiveTab('master_reconcile')}
              onPricesApplied={async () => {
                await loadOverview();
                if (onRefreshFromServer) await onRefreshFromServer();
              }}
            />
          )}

          {/* SUBSECTION 2, 3, 4, 5, 6, 7: STAGING QUEUES & APPROVAL WORKFLOWS */}
          {(activeTab === 'sales_docs' ||
            activeTab === 'purchase_docs' ||
            activeTab === 'treasury_docs' ||
            activeTab === 'master_reconcile' ||
            activeTab === 'document_transfer') && (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <UnifiedSearchInput
                    value={searchText}
                    onChange={setSearchText}
                    placeholder={
                      activeTab === 'master_reconcile'
                        ? 'جستجو بر اساس مبلغ (ریال)، عنوان، کد، بارکد، شماره سند یا SourceID...'
                        : 'جستجو بر اساس نام مشتری، مبلغ (ریال)، شماره سند، شرح یا SourceID...'
                    }
                  />
                  {activeTab === 'master_reconcile' && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه اطلاعات پایه</option>
                      {SEPIDAR_MASTER_ENTITY_TYPES.map((et) => (
                        <option key={et} value={et}>
                          {SEPIDAR_ENTITY_LABELS_FA[et]}
                        </option>
                      ))}
                    </select>
                  )}
                  {activeTab === 'treasury_docs' && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه دریافت‌ها، پرداخت‌ها و تهاتر</option>
                      <option value="receipt">فقط دریافت‌ها (POS.Receipt)</option>
                      <option value="payment">فقط پرداخت‌ها (POS.Payment)</option>
                      <option value="offsetting">فقط تهاتر حساب (POS.OffSetting)</option>
                    </select>
                  )}
                  {activeTab === 'document_transfer' && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه انواع اسناد</option>
                      <option value="sale_invoice">فاکتور فروش</option>
                      <option value="purchase_invoice">فاکتور خرید</option>
                      <option value="receipt">دریافت</option>
                      <option value="payment">پرداخت</option>
                      <option value="offsetting">تهاتر حساب</option>
                    </select>
                  )}
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                  >
                    <option value="">همه وضعیت‌ها</option>
                    {(Object.keys(SEPIDAR_MATCH_STATUS_LABELS_FA) as SepidarMatchStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {SEPIDAR_MATCH_STATUS_LABELS_FA[st]}
                      </option>
                    ))}
                  </select>
                  {activeTab === 'master_reconcile' && (
                    <select
                      value={titleMismatchFilter}
                      onChange={(e) =>
                        setTitleMismatchFilter(e.target.value as '' | 'mismatch' | 'matched')
                      }
                      className={`h-9 px-3 rounded-xl border text-xs font-bold ${
                        titleMismatchFilter === 'mismatch'
                          ? 'border-amber-400 dark:border-amber-500/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950'
                      }`}
                    >
                      <option value="">تطابق عنوان با ERP (همه)</option>
                      <option value="mismatch">
                        تطبیق‌شده با مغایرت عنوان
                        {stagingTitleMismatchCount > 0
                          ? ` (${stagingTitleMismatchCount.toLocaleString('fa-IR')})`
                          : ''}
                      </option>
                      <option value="matched">تطبیق‌شده با عنوان منطبق</option>
                    </select>
                  )}
                </div>

                {activeTab === 'master_reconcile' && (
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedCreateProductIds.length > 0 && (
                      <ErpButton
                        variant="primary"
                        size="sm"
                        disabled={busyAction}
                        icon={<PackagePlus className="w-4 h-4" />}
                        className="bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-600"
                        onClick={() =>
                          void handleOpenBatchCreateProductsModal('selected', selectedCreateProductIds)
                        }
                      >
                        ارسال محصولات انتخاب‌شده به ERP ({selectedCreateProductIds.length.toLocaleString('fa-IR')})
                      </ErpButton>
                    )}
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={busyAction}
                      icon={<PackagePlus className="w-4 h-4" />}
                      onClick={() => void handleOpenBatchCreateProductsModal('all_unmatched')}
                    >
                      ارسال دسته‌ای محصولات جدید به ERP
                    </ErpButton>
                    <ErpButton
                      variant="primary"
                      size="sm"
                      disabled={selectedLinkIds.length === 0 || busyAction}
                      icon={<Link2 className="w-4 h-4" />}
                      onClick={() => setBatchMasterConfirm({ mode: 'selected' })}
                    >
                      اتصال دسته‌ای انتخاب‌شده ({selectedLinkIds.length.toLocaleString('fa-IR')})
                    </ErpButton>
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={busyAction}
                      icon={<CheckCircle2 className="w-4 h-4" />}
                      onClick={() => void handleOpenBatchAllMatchedModal()}
                    >
                      تطبیق دسته‌ای همه منطبق‌ها
                    </ErpButton>
                    {selectedTitleSyncIds.length > 0 && (
                      <ErpButton
                        variant="primary"
                        size="sm"
                        disabled={busyAction}
                        icon={<ArrowLeftRight className="w-4 h-4" />}
                        onClick={() => handleOpenTitleSyncPreview('selected', selectedTitleSyncIds)}
                      >
                        یکسان‌سازی عنوان انتخاب‌شده ({selectedTitleSyncIds.length.toLocaleString('fa-IR')})
                      </ErpButton>
                    )}
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={busyAction || stagingTitleSyncEligibleCount === 0}
                      title={
                        stagingTitleSyncEligibleCount === 0
                          ? 'هیچ محصول متصل‌شده به ERP با مغایرت عنوان معتبر برای یکسان‌سازی وجود ندارد'
                          : 'یکسان‌سازی عنوان همه محصولات متصل‌شده به ERP که مغایرت عنوان دارند'
                      }
                      icon={<ArrowLeftRight className="w-4 h-4" />}
                      onClick={() => handleOpenTitleSyncPreview('all_mismatched')}
                    >
                      یکسان‌سازی دسته‌ای عنوان‌ها
                      {stagingTitleSyncEligibleCount > 0
                        ? ` (${stagingTitleSyncEligibleCount.toLocaleString('fa-IR')})`
                        : ''}
                    </ErpButton>
                  </div>
                )}

                {activeTab === 'document_transfer' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500">
                      انتخاب‌شده: {selectedDocIds.length.toLocaleString('fa-IR')} سند
                    </span>
                    <ErpButton
                      variant="primary"
                      size="sm"
                      disabled={selectedDocIds.length === 0 || busyAction}
                      icon={<FileCheck2 className="w-4 h-4" />}
                      onClick={() => handleOpenDocumentPreview(selectedDocIds)}
                    >
                      پیش‌نمایش و تأیید انتقال دسته‌ای
                    </ErpButton>
                  </div>
                )}
              </div>

              {/* Final Product Matching Rule Notice for Master Reconcile */}
              {activeTab === 'master_reconcile' && (
                <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs text-slate-700 dark:text-slate-300 leading-5">
                  <strong className="font-black text-slate-900 dark:text-slate-100">قاعده تطبیق اطلاعات پایه سپیدار:</strong>{' '}
                  کالاهای دریافتی از سپیدار صرفاً با <strong className="font-black">محصولات نهایی بخش فروش (Products) در دوره مالی فعال</strong> و بر اساس <strong className="font-black">کد حسابداری محصول (accountId = Code)</strong> تطبیق داده می‌شوند. در تطبیق کد کالاها و طرف‌حساب‌ها، ابتدا تطابق دقیق بررسی می‌شود و در صورت وجود صفرهای ابتدایی اضافه (مثلاً <span className="font-mono font-bold" dir="ltr">0102</span> با <span className="font-mono font-bold" dir="ltr">102</span>)، تطبیق یکتا بدون حساسیت به صفر ابتدایی انجام می‌گردد. می‌توانید موارد منطبق را به‌صورت تکی یا از طریق دکمه‌های <strong className="font-black">تطبیق دسته‌ای</strong> به ERP متصل کنید.
                </div>
              )}

              {/* Stage 2 V1 Isolation Banner + Independent GL Readiness Visibility */}
              {activeTab === 'document_transfer' && (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-2xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/30 text-xs text-cyan-900 dark:text-cyan-200 leading-5">
                    <strong>مرحله ۲ (انتقال کنترل‌شده اسناد):</strong> انتقال فقط برای اسنادی مجاز است که تمام اطلاعات پایه مرتبط (کالا، طرف حساب، حساب/صندوق/کارتخوان) و نگاشت کد وضعیت خام آن‌ها تایید شده باشد. در نسخه اول، اسناد تاییدشده در مخزن ایزوله <span className="font-mono font-bold">sepidar_imported_documents</span> ثبت می‌شوند و بدون تأیید جداگانه، هیچ تغییری در موجودی انبار یا مانده خزانه ایجاد نمی‌کنند.
                  </div>
                  <SepidarGlReadinessPanel
                    activeBranchId={activeBranchId}
                    activePeriodId={activePeriodId || filterPeriodId || periods[0]?.id || ''}
                    statusMappings={statusMappings}
                    onNavigateStatusMapping={() => {
                      pendingScrollStatusMapRef.current = true;
                      setActiveTab('master_reconcile');
                    }}
                  />
                </div>
              )}

              {/* Focused Missing Items Filter Banner (from Document Transfer Shortcut) */}
              {activeTab === 'master_reconcile' && focusedMissingSourceIds.length > 0 && (
                <div className="p-3 rounded-2xl border border-indigo-200 dark:border-indigo-500/40 bg-indigo-50/80 dark:bg-indigo-950/35 text-xs text-indigo-900 dark:text-indigo-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-bold">
                    <PackagePlus className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>
                      در حال نمایش {focusedMissingSourceIds.length.toLocaleString('fa-IR')} کالای جاافتاده از اسناد مسدودشده — می‌توانید آن‌ها را انتخاب کرده و یکجا به ERP ارسال یا متصل کنید.
                    </span>
                  </div>
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    icon={<X className="w-3.5 h-3.5" />}
                    onClick={() => setFocusedMissingSourceIds([])}
                  >
                    حذف فیلتر کالاهای جاافتاده
                  </ErpButton>
                </div>
              )}

              {/* Staging Records Table */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-300">
                    تعداد کل رکوردهای staging مطابق فیلتر: {stagingTotal.toLocaleString('fa-IR')}
                  </span>
                  <div className="flex items-center gap-2">
                    {activeTab === 'master_reconcile' &&
                      stagingTitleMismatchCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setTitleMismatchFilter((prev) => (prev === 'mismatch' ? '' : 'mismatch'))
                          }
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                            titleMismatchFilter === 'mismatch'
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-500/40 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {stagingTitleMismatchCount.toLocaleString('fa-IR')} مورد تطبیق‌شده دارای مغایرت عنوان با ERP
                          </span>
                          {titleMismatchFilter === 'mismatch' && <X className="w-3 h-3" />}
                        </button>
                      )}
                    {loadingStaging && <span className="text-slate-400">در حال بارگذاری...</span>}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        {activeTab === 'master_reconcile' && (() => {
                          const selectableEntries = stagingRecords
                            .map((r) => ({
                              id: r.id,
                              canLink: canSelectMasterForBatchLink(r),
                              canTitleSync: canSyncProductTitleFromSepidar(r),
                              canCreateProduct: canCreateProductFromSepidar(r),
                            }))
                            .filter((x) => x.canLink || x.canTitleSync || x.canCreateProduct);
                          const allSelectableChecked =
                            selectableEntries.length > 0 &&
                            selectableEntries.every((x) => Boolean(selectedMasterMap[x.id]));
                          return (
                            <th className="py-2.5 px-3 w-10">
                              <input
                                type="checkbox"
                                disabled={selectableEntries.length === 0}
                                title={
                                  selectableEntries.length === 0
                                    ? 'هیچ رکورد قابل انتخابی در این صفحه وجود ندارد'
                                    : 'انتخاب همه رکوردهای قابل ارسال، اتصال یا یکسان‌سازی عنوان در این صفحه'
                                }
                                checked={allSelectableChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedMasterMap((prev) => {
                                      const next = { ...prev };
                                      for (const item of selectableEntries) {
                                        next[item.id] = {
                                          canLink: item.canLink,
                                          canTitleSync: item.canTitleSync,
                                          canCreateProduct: item.canCreateProduct,
                                        };
                                      }
                                      return next;
                                    });
                                  } else {
                                    const idList: string[] = selectableEntries.map((x) => x.id);
                                    setSelectedMasterMap((prev) => {
                                      const next = { ...prev };
                                      for (const id of idList) delete next[id];
                                      return next;
                                    });
                                  }
                                }}
                              />
                            </th>
                          );
                        })()}
                        {activeTab === 'document_transfer' && (() => {
                          const selectableDocIdsOnPage = stagingRecords
                            .filter((r) => r.matchStatus !== 'transferred' && r.matchStatus !== 'rejected')
                            .map((r) => r.id);
                          const allSelectableDocsChecked =
                            selectableDocIdsOnPage.length > 0 &&
                            selectableDocIdsOnPage.every((id) => selectedDocIds.includes(id));
                          return (
                            <th className="py-2.5 px-3 w-10">
                              <input
                                type="checkbox"
                                disabled={selectableDocIdsOnPage.length === 0}
                                title={
                                  selectableDocIdsOnPage.length === 0
                                    ? 'هیچ سند قابل انتخابی برای انتقال در این صفحه وجود ندارد'
                                    : 'انتخاب همه اسناد قابل انتقال در این صفحه'
                                }
                                checked={allSelectableDocsChecked}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedDocIds((prev) =>
                                      Array.from(new Set([...prev, ...selectableDocIdsOnPage]))
                                    );
                                  } else {
                                    const pageSet = new Set(selectableDocIdsOnPage);
                                    setSelectedDocIds((prev) => prev.filter((id) => !pageSet.has(id)));
                                  }
                                }}
                              />
                            </th>
                          );
                        })()}
                        <th className="py-2.5 px-3 font-bold">نوع / شناسه مبدأ</th>
                        <th className="py-2.5 px-3 font-bold">عنوان / شماره سند</th>
                        {activeTab !== 'master_reconcile' && (
                          <th className="py-2.5 px-3 font-bold">نام مشتری / طرف‌حساب</th>
                        )}
                        <th className="py-2.5 px-3 font-bold">
                          {activeTab === 'master_reconcile'
                            ? 'کد / بارکد'
                            : 'تاریخ / کد وضعیت خام'}
                        </th>
                        <th className="py-2.5 px-3 font-bold">
                          {activeTab === 'master_reconcile'
                            ? 'پیشنهاد تطبیق ERP'
                            : activeTab === 'treasury_docs'
                            ? 'تفکیک کانال‌های پرداخت (ریال)'
                            : 'مبلغ خالص (ریال)'}
                        </th>
                        <th className="py-2.5 px-3 font-bold">وضعیت بررسی</th>
                        <th className="py-2.5 px-3 font-bold">عملیات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {stagingRecords.length === 0 ? (
                        <tr>
                          <td colSpan={9} className="py-8 text-center text-slate-400">
                            رکوردی در این صف وجود ندارد.
                          </td>
                        </tr>
                      ) : (
                        stagingRecords.map((rec) => {
                          const isDoc = rec.entityGroup === 'document';
                          const receiptBreakdown =
                            rec.entityType === 'receipt' ? extractReceiptChannelBreakdown(rec.payload) : null;
                          const canSelectForTransfer =
                            rec.matchStatus !== 'transferred' && rec.matchStatus !== 'rejected';
                          const canLinkMaster = canSelectMasterForBatchLink(rec);
                          const canSyncTitle = canSyncProductTitleFromSepidar(rec);
                          const canCreateProd = canCreateProductFromSepidar(rec);
                          const canSelectMasterRow = canLinkMaster || canSyncTitle || canCreateProd;
                          const itemUnitMeta =
                            rec.entityType === 'item' ? resolveSepidarItemUnit(rec.payload) : null;
                          const itemGroupMeta =
                            rec.entityType === 'item' ? extractSepidarItemGroupInfo(rec.payload) : null;
                          const itemSalePriceRial =
                            rec.entityType === 'item' ? extractSepidarItemSalePriceRial(rec.payload) : 0;

                          return (
                            <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top">
                              {activeTab === 'master_reconcile' && (
                                <td className="py-2.5 px-3">
                                  <input
                                    type="checkbox"
                                    disabled={!canSelectMasterRow}
                                    title={
                                      canCreateProd
                                        ? 'انتخاب برای ارسال و ایجاد دسته‌ای محصول جدید در ERP'
                                        : canLinkMaster
                                        ? 'انتخاب برای اتصال دسته‌ای به رکورد پیشنهادی ERP'
                                        : canSyncTitle
                                        ? 'انتخاب برای یکسان‌سازی عنوان محصول ERP از سپیدار'
                                        : rec.matchStatus === 'transferred'
                                        ? 'متصل به ERP و بدون مغایرت عنوان'
                                        : rec.matchStatus === 'rejected'
                                        ? 'رد شده است'
                                        : 'قابل انتخاب برای عملیات دسته‌ای نیست'
                                    }
                                    checked={Boolean(selectedMasterMap[rec.id])}
                                    onChange={(e) => {
                                      setSelectedMasterMap((prev) => {
                                        const next = { ...prev };
                                        if (e.target.checked) {
                                          next[rec.id] = {
                                            canLink: canLinkMaster,
                                            canTitleSync: canSyncTitle,
                                            canCreateProduct: canCreateProd,
                                          };
                                        } else {
                                          delete next[rec.id];
                                        }
                                        return next;
                                      });
                                    }}
                                  />
                                </td>
                              )}
                              {activeTab === 'document_transfer' && (
                                <td className="py-2.5 px-3">
                                  <input
                                    type="checkbox"
                                    disabled={!canSelectForTransfer}
                                    checked={selectedDocIds.includes(rec.id)}
                                    onChange={(e) => {
                                      setSelectedDocIds((prev) =>
                                        e.target.checked
                                          ? [...prev, rec.id]
                                          : prev.filter((id) => id !== rec.id)
                                      );
                                    }}
                                  />
                                </td>
                              )}
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-800 dark:text-slate-200">
                                  {SEPIDAR_ENTITY_LABELS_FA[rec.entityType]}
                                </div>
                                <div className="font-mono text-[11px] text-slate-400">ID: {rec.sourceId}</div>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-900 dark:text-slate-100">
                                  {rec.displayTitle || rec.docNumber || '—'}
                                  {rec.isReturn && (
                                    <span className="mr-1.5 text-[10px] font-black text-rose-600 dark:text-rose-400">
                                      [مرجوعی]
                                    </span>
                                  )}
                                </div>
                                {activeTab === 'master_reconcile' && rec.entityType === 'item' && (
                                  <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                                    <span>
                                      واحد:{' '}
                                      <strong className="text-slate-700 dark:text-slate-200">
                                        {itemUnitMeta?.sourceUnitTitle || itemUnitMeta?.unit || 'عدد'}
                                      </strong>
                                    </span>
                                    {itemGroupMeta?.groupTitle && (
                                      <span>
                                        · گروه:{' '}
                                        <strong className="text-slate-700 dark:text-slate-200">
                                          {itemGroupMeta.groupTitle}
                                        </strong>
                                      </span>
                                    )}
                                    {itemSalePriceRial > 0 && (
                                      <span>
                                        · قیمت:{' '}
                                        <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                                          {fmtRial(itemSalePriceRial)}
                                        </strong>
                                      </span>
                                    )}
                                  </div>
                                )}
                                {rec.titleIsBarcode && (
                                  <div className="mt-1 inline-flex items-start gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                    <span>
                                      {rec.titleBarcodeWarning || 'در سپیدار مقدار بارکد در فیلد Title ثبت شده است.'}
                                    </span>
                                  </div>
                                )}
                                {rec.matchReason && (
                                  <p className="text-[11px] text-slate-500 mt-0.5 max-w-md">{rec.matchReason}</p>
                                )}
                                {rec.duplicateCandidates.length > 0 && (
                                  <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400 mt-0.5">
                                    هشدار شباهت با سابقه اکسل ERP ({rec.duplicateCandidates.length} مورد)
                                  </p>
                                )}
                              </td>
                              {activeTab !== 'master_reconcile' && (
                                <td className="py-2.5 px-3">
                                  {(() => {
                                    const p = rec.payload && typeof rec.payload === 'object' ? rec.payload : {};
                                    const allowStatement =
                                      !currentUser || canAccessSubTab(currentUser, 'sepidar_pos', 'customer_statement');
                                    if (rec.entityType === 'offsetting') {
                                      const debitRef =
                                        p.DebitPartyRef !== undefined && p.DebitPartyRef !== null && String(p.DebitPartyRef).trim() !== ''
                                          ? String(p.DebitPartyRef).trim()
                                          : null;
                                      const creditRef =
                                        p.CreditPartyRef !== undefined && p.CreditPartyRef !== null && String(p.CreditPartyRef).trim() !== ''
                                          ? String(p.CreditPartyRef).trim()
                                          : null;
                                      const debitName = p.DebitPartyName || (debitRef ? `طرف‌حساب #${debitRef}` : '—');
                                      const creditName = p.CreditPartyName || (creditRef ? `طرف‌حساب #${creditRef}` : '—');
                                      return (
                                        <div className="space-y-1 max-w-[220px] text-[11px]">
                                          <div className="flex items-center gap-1 flex-wrap">
                                            <span className="px-1.5 py-0.5 rounded bg-rose-100 dark:bg-rose-500/20 text-rose-700 dark:text-rose-300 font-black text-[10px]">
                                              بدهکار
                                            </span>
                                            {allowStatement && debitRef ? (
                                              <button
                                                type="button"
                                                onClick={() => openCustomerStatement(debitRef, debitName)}
                                                className="text-right font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                                              >
                                                {debitName}
                                              </button>
                                            ) : (
                                              <span className="font-bold text-slate-700 dark:text-slate-200">{debitName}</span>
                                            )}
                                          </div>
                                          <div className="flex items-center gap-1 flex-wrap">
                                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-black text-[10px]">
                                              بستانکار
                                            </span>
                                            {allowStatement && creditRef ? (
                                              <button
                                                type="button"
                                                onClick={() => openCustomerStatement(creditRef, creditName)}
                                                className="text-right font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                                              >
                                                {creditName}
                                              </button>
                                            ) : (
                                              <span className="font-bold text-slate-700 dark:text-slate-200">{creditName}</span>
                                            )}
                                          </div>
                                        </div>
                                      );
                                    }
                                    const partyName =
                                      rec.resolvedPartyName ||
                                      p.PartyRealName ||
                                      p.OtherPartyName ||
                                      (p.PartyRef ? `طرف‌حساب #${p.PartyRef}` : 'مشتری حضوری / بدون طرف‌حساب');
                                    const partyRef =
                                      rec.resolvedPartySourceId ||
                                      (p.PartyRef !== undefined && p.PartyRef !== null && String(p.PartyRef).trim() !== ''
                                        ? String(p.PartyRef).trim()
                                        : null);
                                    const partyPhone =
                                      String(p.PartyPhone || '').trim() || rec.resolvedPartyPhone || null;
                                    const canOpenStatement =
                                      Boolean(partyRef || p.PartyRealName || p.OtherPartyName) &&
                                      (rec.entityType === 'sale_invoice' ||
                                        rec.entityType === 'purchase_invoice' ||
                                        rec.entityType === 'receipt' ||
                                        rec.entityType === 'payment') &&
                                      allowStatement;
                                    return (
                                      <div className="space-y-0.5 max-w-[200px]">
                                        {canOpenStatement ? (
                                          <button
                                            type="button"
                                            onClick={() => openCustomerStatement(partyRef, partyName)}
                                            title="مشاهده صورت‌حساب بدهکار / بستانکار این مشتری"
                                            className="text-right font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                                          >
                                            {partyName}
                                          </button>
                                        ) : (
                                          <div className="font-bold text-slate-700 dark:text-slate-200">{partyName}</div>
                                        )}
                                        {partyPhone && (
                                          <div className="text-[11px] text-slate-600 dark:text-slate-300 font-mono" dir="ltr">
                                            {partyPhone}
                                          </div>
                                        )}
                                      </div>
                                    );
                                  })()}
                                </td>
                              )}
                              <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                {!isDoc ? (
                                  <div>
                                    <div>
                                      {rec.entityType === 'item' ? 'کد حسابداری (Code): ' : 'کد: '}
                                      {rec.sourceCode || '—'}
                                    </div>
                                    {rec.sourceBarcode && <div>بارکد: {rec.sourceBarcode}</div>}
                                  </div>
                                ) : (
                                  <div>
                                    <div>{rec.jalaliDate || rec.docDate?.slice(0, 10) || '—'}</div>
                                    <div className="text-slate-400">
                                      State={rec.rawStateCode ?? '—'}
                                      {rec.rawTypeCode ? ` · Type=${rec.rawTypeCode}` : ''}
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                {!isDoc ? (
                                  <div className="text-[11px] space-y-1.5">
                                    {rec.erpRecordId ? (
                                      <span className="text-emerald-700 dark:text-emerald-400 font-bold block">
                                        متصل به ERP: {rec.suggestedErpLabel || rec.erpRecordId}
                                      </span>
                                    ) : rec.suggestedErpLabel ? (
                                      <span className="text-cyan-700 dark:text-cyan-400 font-bold block">
                                        {rec.suggestedErpLabel}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">ایجاد جدید پیشنهادی</span>
                                    )}
                                    {(() => {
                                      const isLinkedOrMatched = Boolean(rec.erpRecordId || rec.suggestedErpId);
                                      if (!isLinkedOrMatched) return null;
                                      const titleDiff = (rec.diffSummary || []).find(
                                        (d) => d.field === 'Title' || d.field === 'TitleWarning'
                                      );
                                      if (!titleDiff) return null;
                                      return (
                                        <div className="p-2 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 space-y-0.5 max-w-xs">
                                          <div className="flex items-center gap-1 font-black text-[10px]">
                                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                            <span>مغایرت عنوان بین صندوق و ERP</span>
                                          </div>
                                          <div className="text-[10px] leading-4">
                                            <span className="text-amber-700 dark:text-amber-400">صندوق: </span>
                                            <span className="font-bold">{titleDiff.sourceValue || '—'}</span>
                                          </div>
                                          <div className="text-[10px] leading-4">
                                            <span className="text-amber-700 dark:text-amber-400">ERP: </span>
                                            <span className="font-bold">{titleDiff.erpValue || '—'}</span>
                                          </div>
                                        </div>
                                      );
                                    })()}
                                  </div>
                                ) : receiptBreakdown ? (
                                  <div className="text-[11px] font-mono space-y-0.5">
                                    {activeTab === 'document_transfer' && (
                                      <div className="font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                        {fmtRial(rec.netAmountRial)}
                                      </div>
                                    )}
                                    <div className={activeTab === 'document_transfer' ? 'text-[10px] text-slate-500 dark:text-slate-400' : ''}>
                                      نقد: {fmtRial(receiptBreakdown.cashRial)}
                                    </div>
                                    <div className={activeTab === 'document_transfer' ? 'text-[10px] text-slate-500 dark:text-slate-400' : ''}>
                                      کارت‌خوان: {fmtRial(receiptBreakdown.posCardRial)}
                                    </div>
                                    <div className={activeTab === 'document_transfer' ? 'text-[10px] text-slate-500 dark:text-slate-400' : ''}>
                                      بانک/حواله: {fmtRial(receiptBreakdown.bankTransferRial)}
                                    </div>
                                  </div>
                                ) : (
                                  <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                    {fmtRial(rec.netAmountRial)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                <StatusText tone={statusToneForMatch(rec.matchStatus)}>
                                  {SEPIDAR_MATCH_STATUS_LABELS_FA[rec.matchStatus] || rec.matchStatus}
                                </StatusText>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <ErpButton
                                    size="sm"
                                    variant="ghost"
                                    icon={<Eye className="w-3.5 h-3.5" />}
                                    onClick={() => setInspectRecord(rec)}
                                  >
                                    جزئیات
                                  </ErpButton>

                                  {activeTab === 'master_reconcile' && canSyncTitle && (
                                    <ErpButton
                                      size="sm"
                                      variant="primary"
                                      disabled={busyAction}
                                      icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
                                      onClick={() => handleOpenTitleSyncPreview('selected', [rec.id])}
                                    >
                                      یکسان‌سازی عنوان
                                    </ErpButton>
                                  )}

                                  {activeTab === 'master_reconcile' &&
                                    rec.matchStatus !== 'transferred' &&
                                    rec.matchStatus !== 'rejected' && (
                                      <>
                                        {!rec.suggestedErpId ? (
                                          <ErpButton
                                            size="sm"
                                            variant="primary"
                                            disabled={busyAction}
                                            icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                            onClick={() => {
                                              if (rec.entityType === 'item') {
                                                openEditMasterModal(rec, 'approve_create');
                                              } else {
                                                handleMasterDecision(rec, 'approve_create');
                                              }
                                            }}
                                          >
                                            تایید ایجاد
                                          </ErpButton>
                                        ) : (
                                          <ErpButton
                                            size="sm"
                                            variant="primary"
                                            disabled={busyAction}
                                            icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                            onClick={() => {
                                              if (rec.entityType === 'item') {
                                                openEditMasterModal(
                                                  rec,
                                                  'approve_update',
                                                  rec.suggestedErpId || undefined,
                                                  'product'
                                                );
                                              } else {
                                                handleMasterDecision(
                                                  rec,
                                                  'approve_update',
                                                  rec.suggestedErpId || undefined,
                                                  rec.erpEntityType || undefined
                                                );
                                              }
                                            }}
                                          >
                                            تایید بروزرسانی
                                          </ErpButton>
                                        )}
                                        <ErpButton
                                          size="sm"
                                          variant="secondary"
                                          disabled={busyAction}
                                          icon={<Link2 className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setLinkRecord(rec);
                                            setSelectedLinkErpId(rec.suggestedErpId || '');
                                            setSelectedLinkErpType(
                                              rec.entityType === 'item' ? 'product' : rec.erpEntityType || ''
                                            );
                                          }}
                                        >
                                          اتصال دستی
                                        </ErpButton>
                                        <ErpButton
                                          size="sm"
                                          variant="danger-subtle"
                                          disabled={busyAction}
                                          icon={<XCircle className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setRejectTarget(rec);
                                            setRejectReason('');
                                          }}
                                        >
                                          رد
                                        </ErpButton>
                                      </>
                                    )}

                                  {activeTab === 'master_reconcile' &&
                                    (rec.matchStatus === 'transferred' ||
                                      rec.matchStatus === 'approved' ||
                                      rec.matchStatus === 'rejected') && (
                                      <>
                                        <ErpButton
                                          size="sm"
                                          variant="secondary"
                                          disabled={busyAction}
                                          icon={<Link2 className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setLinkRecord(rec);
                                            setSelectedLinkErpId(rec.erpRecordId || rec.suggestedErpId || '');
                                            setSelectedLinkErpType(
                                              rec.entityType === 'item' ? 'product' : rec.erpEntityType || ''
                                            );
                                          }}
                                        >
                                          ویرایش اتصال
                                        </ErpButton>
                                        {rec.matchStatus !== 'rejected' && rec.erpRecordId && (
                                          <ErpButton
                                            size="sm"
                                            variant="secondary"
                                            disabled={busyAction}
                                            icon={<Edit3 className="w-3.5 h-3.5" />}
                                            onClick={() =>
                                              openEditMasterModal(
                                                rec,
                                                'approve_update',
                                                rec.erpRecordId || undefined,
                                                rec.entityType === 'item' ? 'product' : rec.erpEntityType || undefined
                                              )
                                            }
                                          >
                                            اصلاح و بروزرسانی
                                          </ErpButton>
                                        )}
                                        <ErpButton
                                          size="sm"
                                          variant="ghost"
                                          disabled={busyAction}
                                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                                          onClick={() => handleMasterDecision(rec, 'reset_to_review')}
                                        >
                                          بازگردانی به بررسی
                                        </ErpButton>
                                      </>
                                    )}

                                  {activeTab === 'document_transfer' && canSelectForTransfer && (
                                    <>
                                      <ErpButton
                                        size="sm"
                                        variant="primary"
                                        disabled={busyAction}
                                        onClick={() => handleOpenDocumentPreview([rec.id])}
                                      >
                                        پیش‌نمایش و انتقال
                                      </ErpButton>
                                      <ErpButton
                                        size="sm"
                                        variant="danger-subtle"
                                        disabled={busyAction}
                                        onClick={() => {
                                          setRejectTarget(rec);
                                          setRejectReason('');
                                        }}
                                      >
                                        رد
                                      </ErpButton>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                <SepidarPaginationBar
                  page={stagingPage}
                  pageSize={stagingPageSize}
                  total={stagingTotal}
                  loading={loadingStaging}
                  itemLabel={activeTab === 'master_reconcile' ? 'رکورد' : 'سند'}
                  onPageChange={setStagingPage}
                  onPageSizeChange={setStagingPageSize}
                />
              </div>

              {/* Manual Raw Status/Type Code Mapping Table (inside Master Reconcile) */}
              {activeTab === 'master_reconcile' && (
                <div
                  ref={statusMappingSectionRef}
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden scroll-mt-4"
                >
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                      جدول نگاشت دستی کدهای وضعیت خام صندوق (بدون حدس خودکار)
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      هر کد خام State / Type / SaleType که در داده‌های سپیدار مشاهده شود اینجا ظاهر می‌گردد. تا زمانی که معنی یک کد تأیید نشود، اسناد دارای آن کد در وضعیت «نیازمند بررسی» می‌مانند.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-right">
                      <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">گروه کد</th>
                          <th className="py-2.5 px-3 font-bold">کد خام مبدأ</th>
                          <th className="py-2.5 px-3 font-bold">معنی نگاشت‌شده</th>
                          <th className="py-2.5 px-3 font-bold">تایید وضعیت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {statusMappings.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-slate-400">
                              هنوز کد وضعیت خامی از صندوق دریافت نشده است.
                            </td>
                          </tr>
                        ) : (
                          statusMappings.map((m) => (
                            <tr key={`${m.codeGroup}:${m.rawCode}`}>
                              <td className="py-2.5 px-3 font-bold text-slate-700 dark:text-slate-300">
                                {CODE_GROUP_LABELS[m.codeGroup] || m.codeGroup}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-black text-slate-900 dark:text-slate-100">
                                {m.rawCode}
                              </td>
                              <td className="py-2 px-3">
                                <select
                                  value={m.mappedMeaning}
                                  disabled={busyAction}
                                  onChange={(e) => {
                                    const nextMeaning = e.target.value as SepidarMappedStatusMeaning;
                                    handleSaveStatusMapping(
                                      m,
                                      nextMeaning,
                                      SEPIDAR_MAPPED_MEANING_LABELS_FA[nextMeaning],
                                      nextMeaning !== 'unmapped'
                                    );
                                  }}
                                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                                >
                                  {(Object.keys(SEPIDAR_MAPPED_MEANING_LABELS_FA) as SepidarMappedStatusMeaning[]).map(
                                    (meaning) => (
                                      <option key={meaning} value={meaning}>
                                        {SEPIDAR_MAPPED_MEANING_LABELS_FA[meaning]}
                                      </option>
                                    )
                                  )}
                                </select>
                              </td>
                              <td className="py-2.5 px-3">
                                <StatusText tone={m.isConfirmed && m.mappedMeaning !== 'unmapped' ? 'success' : 'warning'}>
                                  {m.isConfirmed && m.mappedMeaning !== 'unmapped' ? 'تاییدشده' : 'نیازمند تعیین دستی'}
                                </StatusText>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUBSECTION 8: OPERATIONS, ERRORS & DISCREPANCIES */}
          {activeTab === 'operations_logs' && (
            <div className="space-y-4">
              {/* Quick Re-fetch Data According to Configured Range */}
              <div className="rounded-2xl border border-cyan-200 dark:border-cyan-800/60 bg-cyan-50/70 dark:bg-cyan-950/25 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-1 text-xs">
                  <div className="font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                    <RefreshCw className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                    <span>بازخوانی مجدد اطلاعات سرویس سپیدار مطابق بازه تاریخ تنظیم‌شده</span>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300">
                    {(() => {
                      const activeAg = (overview?.agents || []).find(
                        (a) => a.branchConfirmed && a.status !== 'revoked'
                      );
                      if (!activeAg) return 'ابتدا یک عامل ویندوزی تأییدشده برای این شعبه تنظیم کنید.';
                      const dStart = formatSyncStartDateDualFa(activeAg.syncStartDate)?.jalali;
                      const dEnd = formatSyncStartDateDualFa(activeAg.syncEndDate)?.jalali;
                      return `بازه فعال سرویس «${activeAg.agentName}»: ${
                        !dStart && !dEnd
                          ? 'بدون محدودیت تاریخ'
                          : `از ${dStart || 'ابتدا'} تا ${dEnd || 'اکنون'}`
                      } — با کلیک روی بازخوانی مجدد، چک‌پوینت‌ها ریست و تمام اطلاعات این بازه مجدداً دریافت می‌شود.`;
                    })()}
                  </p>
                </div>
                <ErpButton
                  size="sm"
                  variant="primary"
                  disabled={
                    resyncingRange ||
                    !(overview?.agents || []).some((a) => a.branchConfirmed && a.status !== 'revoked')
                  }
                  icon={<RefreshCw className={`w-3.5 h-3.5 ${resyncingRange ? 'animate-spin' : ''}`} />}
                  onClick={() => void handleResyncBranchAgentsRange()}
                >
                  {resyncingRange ? 'در حال ثبت درخواست...' : 'بازخوانی مجدد اطلاعات'}
                </ErpButton>
              </div>

              {/* Sync Runs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    بسته‌های دریافت‌شده از سرویس ویندوزی (Sync Runs — {syncRunsTotal.toLocaleString('fa-IR')})
                  </h4>
                  {loadingOpsLogs && <span className="text-[11px] text-slate-400">در حال بارگذاری...</span>}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">موجودیت</th>
                        <th className="py-2.5 px-3 font-bold">حالت</th>
                        <th className="py-2.5 px-3 font-bold">دریافتی / درج / بروزرسانی / خطا</th>
                        <th className="py-2.5 px-3 font-bold">وضعیت</th>
                        <th className="py-2.5 px-3 font-bold">زمان اجرا</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {syncRunsList.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-400">
                            هنوز اجرای همگام‌سازی ثبت نشده است.
                          </td>
                        </tr>
                      ) : (
                        syncRunsList.map((run) => (
                          <tr key={run.runId}>
                            <td className="py-2.5 px-3 font-bold">{SEPIDAR_ENTITY_LABELS_FA[run.entityType]}</td>
                            <td className="py-2.5 px-3 font-mono">{run.mode}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {run.receivedCount} / +{run.insertedCount} / ~{run.updatedCount} / !{run.errorCount}
                            </td>
                            <td className="py-2.5 px-3">
                              <StatusText
                                tone={
                                  run.status === 'completed'
                                    ? 'success'
                                    : run.status === 'partial'
                                    ? 'warning'
                                    : 'danger'
                                }
                              >
                                {run.status}
                              </StatusText>
                            </td>
                            <td className="py-2.5 px-3 text-slate-500">{fmtDateFa(run.startedAt)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <SepidarPaginationBar
                  page={syncRunsPage}
                  pageSize={syncRunsPageSize}
                  total={syncRunsTotal}
                  loading={loadingOpsLogs}
                  itemLabel="بسته"
                  onPageChange={setSyncRunsPage}
                  onPageSizeChange={setSyncRunsPageSize}
                />
              </div>

              {/* Error Logs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    گزارش خطاها، رکوردهای معیوب و مغایرت‌ها ({errorsTotal.toLocaleString('fa-IR')})
                  </h4>
                  <div className="w-full sm:w-80">
                    <UnifiedSearchInput
                      value={opsSearchText}
                      onChange={setOpsSearchText}
                      placeholder="جستجو بر اساس مبلغ (ریال)، کد خطا، SourceID یا شرح..."
                    />
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredErrorsList.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">
                      {opsSearchText.trim()
                        ? 'هیچ خطا یا مغایرتی مطابق عبارت یا مبلغ جستجو‌شده یافت نشد.'
                        : 'هیچ خطا یا مغایرت ثبت‌شده‌ای وجود ندارد.'}
                    </div>
                  ) : (
                    filteredErrorsList.map((err) => (
                      <div key={err.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusText tone={err.resolved ? 'success' : err.severity === 'error' ? 'danger' : 'warning'}>
                              {err.errorCode}
                            </StatusText>
                            {err.entityType && <span className="font-mono text-slate-500">{err.entityType}</span>}
                            {err.sourceId && <span className="font-mono text-slate-500">#{err.sourceId}</span>}
                            <span className="text-[11px] text-slate-400">{fmtDateFa(err.createdAt)}</span>
                          </div>
                          <p className="text-slate-700 dark:text-slate-300">{err.errorMessage}</p>
                        </div>
                        {!err.resolved && (
                          <ErpButton
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              await resolveSepidarErrorApi(err.id, activeBranchId);
                              notify('هشدار به عنوان بررسی‌شده بسته شد.');
                              await Promise.all([loadOverview(), loadTabData()]);
                            }}
                          >
                            علامت‌گذاری حل‌شده
                          </ErpButton>
                        )}
                      </div>
                    ))
                  )}
                </div>
                <SepidarPaginationBar
                  page={errorsPage}
                  pageSize={errorsPageSize}
                  total={errorsTotal}
                  loading={loadingOpsLogs}
                  itemLabel="خطا"
                  onPageChange={setErrorsPage}
                  onPageSizeChange={setErrorsPageSize}
                />
              </div>
            </div>
          )}

          {/* SUBSECTION 9: MONTHLY SALES RECONCILIATION */}
          {activeTab === 'monthly_report' && (
            <SepidarMonthlyReconciliationView
              branchId={activeBranchId}
              dateFilter={activeDateFilter}
              onNotify={notify}
            />
          )}

          {/* SUBSECTION 10: TRANSFER HISTORY, IMPORTED DOCS & AUDIT LOGS */}
          {activeTab === 'transfer_history' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex-1">
                  <UnifiedSearchInput
                    value={historySearchText}
                    onChange={setHistorySearchText}
                    placeholder="جستجو بر اساس مبلغ (ریال)، شماره سند، شناسه دسته، SourceID یا تأییدکننده..."
                  />
                </div>
                {historySearchText.trim() && (
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                    {transferData.historyTotal.toLocaleString('fa-IR')} دسته · {transferData.importedDocumentsTotal.toLocaleString('fa-IR')} سند تاییدشده · {transferData.auditLogsTotal.toLocaleString('fa-IR')} ممیزی
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    سابقه تأییدها و انتقال به ERP ({transferData.historyTotal.toLocaleString('fa-IR')} دسته)
                  </h4>
                  {loadingHistory && <span className="text-[11px] text-slate-400">در حال بارگذاری...</span>}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">شناسه دسته</th>
                        <th className="py-2.5 px-3 font-bold">دامنه / نوع</th>
                        <th className="py-2.5 px-3 font-bold">تعداد</th>
                        <th className="py-2.5 px-3 font-bold">جمع خالص (ریال)</th>
                        <th className="py-2.5 px-3 font-bold">تأییدکننده</th>
                        <th className="py-2.5 px-3 font-bold">زمان</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredTransferHistory.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-400">
                            {historySearchText.trim()
                              ? 'موردی مطابق جستجو در سابقه انتقال‌ها یافت نشد.'
                              : 'هنوز هیچ انتقالی تأیید نشده است.'}
                          </td>
                        </tr>
                      ) : (
                        filteredTransferHistory.map((h) => (
                          <tr key={h.id}>
                            <td className="py-2.5 px-3 font-mono">{h.transferBatchId}</td>
                            <td className="py-2.5 px-3 font-bold">
                              {h.transferScope === 'master' ? 'اطلاعات پایه' : 'اسناد'} · {h.entityType}
                            </td>
                            <td className="py-2.5 px-3 font-mono">{h.recordCount.toLocaleString('fa-IR')}</td>
                            <td className="py-2.5 px-3 font-mono font-bold">{fmtRial(h.totalAmountRial)}</td>
                            <td className="py-2.5 px-3">{h.approvedBy}</td>
                            <td className="py-2.5 px-3 text-slate-500">{fmtDateFa(h.approvedAt)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <SepidarPaginationBar
                  page={historyPage}
                  pageSize={historyPageSize}
                  total={transferData.historyTotal}
                  loading={loadingHistory}
                  itemLabel="دسته"
                  onPageChange={setHistoryPage}
                  onPageSizeChange={setHistoryPageSize}
                />
              </div>

              {/* Imported Documents Isolated Repository */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    مخزن اسناد تاییدشده صندوق (v1 — بدون اثر خودکار روی انبار/خزانه)
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    {transferData.importedDocumentsTotal.toLocaleString('fa-IR')} سند
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">نوع سند</th>
                        <th className="py-2.5 px-3 font-bold">شماره / SourceID</th>
                        <th className="py-2.5 px-3 font-bold">تاریخ شمسی</th>
                        <th className="py-2.5 px-3 font-bold">مبلغ خالص (ریال)</th>
                        <th className="py-2.5 px-3 font-bold">اثر انبار / خزانه</th>
                        <th className="py-2.5 px-3 font-bold">تأییدکننده</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredImportedDocs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-400">
                            {historySearchText.trim()
                              ? 'سندی مطابق جستجو در مخزن اسناد تاییدشده یافت نشد.'
                              : 'سندی در مخزن اسناد تاییدشده ثبت نشده است.'}
                          </td>
                        </tr>
                      ) : (
                        filteredImportedDocs.map((d) => (
                          <tr key={d.id}>
                            <td className="py-2.5 px-3 font-bold">{SEPIDAR_ENTITY_LABELS_FA[d.docType]}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {d.docNumber || '—'} (#{d.sourceId})
                            </td>
                            <td className="py-2.5 px-3 font-mono">{d.jalaliDate || d.docDate?.slice(0, 10) || '—'}</td>
                            <td className="py-2.5 px-3 font-mono font-bold">{fmtRial(d.netAmountRial)}</td>
                            <td className="py-2.5 px-3">
                              <StatusText tone="neutral">
                                انبار: {d.affectsInventory ? 'فعال' : 'خیر'} · خزانه: {d.affectsTreasury ? 'فعال' : 'خیر'}
                              </StatusText>
                            </td>
                            <td className="py-2.5 px-3">{d.approvedBy}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                <SepidarPaginationBar
                  page={importedDocsPage}
                  pageSize={importedDocsPageSize}
                  total={transferData.importedDocumentsTotal}
                  loading={loadingHistory}
                  itemLabel="سند"
                  onPageChange={setImportedDocsPage}
                  onPageSizeChange={setImportedDocsPageSize}
                />
              </div>

              {/* Audit Logs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    گزارش ممیزی عملیات کاربران و عامل‌ها (Audit Trail — {transferData.auditLogsTotal.toLocaleString('fa-IR')})
                  </h4>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredAuditLogs.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      {historySearchText.trim() ? 'موردی مطابق جستجو در ممیزی یافت نشد.' : 'سابقه‌ای ثبت نشده است.'}
                    </div>
                  ) : (
                    filteredAuditLogs.map((a) => (
                      <div key={a.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{a.action}</span>
                          <span className="text-slate-500">توسط {a.actorUsername}</span>
                          {a.targetId && <span className="font-mono text-[11px] text-slate-400">[{a.targetId}]</span>}
                        </div>
                        <span className="text-[11px] text-slate-400">{fmtDateFa(a.createdAt)}</span>
                      </div>
                    ))
                  )}
                </div>
                <SepidarPaginationBar
                  page={auditLogsPage}
                  pageSize={auditLogsPageSize}
                  total={transferData.auditLogsTotal}
                  loading={loadingHistory}
                  itemLabel="رویداد"
                  onPageChange={setAuditLogsPage}
                  onPageSizeChange={setAuditLogsPageSize}
                />
              </div>
            </div>
          )}

          {/* SUBSECTION 11: DEDICATED OPERATIONS HISTORY (MATCHING SAMAN LOGS TAB) */}
          {activeTab === 'operation_history' && (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                  <ClipboardList className="w-4 h-4 text-cyan-600 dark:text-cyan-400" />
                  <span>
                    تاریخچه عملیات سرویس صندوق سپیدار ({opHistoryTotal.toLocaleString('fa-IR')})
                  </span>
                </h3>
                <div className="w-full sm:w-80">
                  <UnifiedSearchInput
                    value={opHistorySearch}
                    onChange={setOpHistorySearch}
                    placeholder="جستجو در نوع عملیات، کاربر، شناسه مرجع یا شرح..."
                  />
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                <table className="w-full text-[11px] text-right border-collapse">
                  <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                    <tr>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">زمان</th>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">عملیات / مبدأ</th>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">کاربر / عامل</th>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">شناسه مرجع</th>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">وضعیت</th>
                      <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">شرح رویداد</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                    {loadingOpHistory && opHistoryLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-slate-500">
                          در حال بارگذاری تاریخچه عملیات...
                        </td>
                      </tr>
                    ) : opHistoryLogs.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="text-center py-8 text-slate-500">
                          هنوز رویدادی در تاریخچه عملیات سپیدار ثبت نشده است.
                        </td>
                      </tr>
                    ) : (
                      opHistoryLogs.map((lg) => {
                        const st = getSepidarOperationStatus(lg);
                        return (
                          <tr key={lg.id} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                            <td className="px-3 py-2 whitespace-nowrap font-mono">{fmtDateFa(lg.createdAt)}</td>
                            <td className="px-3 py-2">
                              <div className="font-bold text-slate-800 dark:text-slate-100">
                                {SEPIDAR_AUDIT_ACTION_LABELS_FA[lg.action] || lg.action}
                              </div>
                              <div className="text-[10px] font-mono text-slate-400">{lg.action}</div>
                            </td>
                            <td className="px-3 py-2">
                              <div>{lg.actorUsername || 'سیستم'}</div>
                              {lg.agentId && (
                                <div className="text-[10px] font-mono text-slate-400">{lg.agentId}</div>
                              )}
                            </td>
                            <td className="px-3 py-2 font-mono">{lg.targetId || lg.entityType || '—'}</td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                                  st === 'error'
                                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                                    : st === 'warning'
                                    ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'
                                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                                }`}
                              >
                                {st === 'error' ? 'خطا' : st === 'warning' ? 'هشدار' : 'موفق'}
                              </span>
                            </td>
                            <td className="px-3 py-2">{formatSepidarOperationSummary(lg)}</td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <SepidarPaginationBar
                page={opHistoryPage}
                pageSize={opHistoryPageSize}
                total={opHistoryTotal}
                loading={loadingOpHistory}
                itemLabel="رویداد"
                onPageChange={setOpHistoryPage}
                onPageSizeChange={setOpHistoryPageSize}
              />
            </div>
          )}
        </>
      )}

      {/* Inspect Staging Record Detail Modal */}
      <UnifiedModal
        open={Boolean(inspectRecord)}
        onClose={() => setInspectRecord(null)}
        title={`جزئیات سند / رکورد — ${inspectRecord ? SEPIDAR_ENTITY_LABELS_FA[inspectRecord.entityType] : ''}`}
        subtitle={
          inspectRecord
            ? `شناسه سپیدار: ${inspectRecord.sourceId} | وضعیت تطبیق: ${SEPIDAR_MATCH_STATUS_LABELS_FA[inspectRecord.matchStatus]}`
            : ''
        }
        icon={<Receipt className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
      >
        {inspectRecord && (
          <div className="space-y-4 text-xs">
            {inspectRecord.validationErrors.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-500/30 space-y-1">
                <div className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4" /> موارد نیازمند بررسی پیش از انتقال:
                </div>
                <ul className="list-disc pr-5 text-amber-700 dark:text-amber-200 space-y-0.5">
                  {inspectRecord.validationErrors.map((e, idx) => (
                    <li key={idx}>{e}</li>
                  ))}
                </ul>
              </div>
            )}

            {inspectRecord.diffSummary.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-slate-700 dark:text-slate-300">مقایسه فیلدها (صندوق در برابر ERP):</div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500">
                      <tr>
                        <th className="py-2 px-3">فیلد</th>
                        <th className="py-2 px-3">مقدار صندوق سپیدار</th>
                        <th className="py-2 px-3">مقدار فعلی ERP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {inspectRecord.diffSummary.map((d) => (
                        <tr key={d.field}>
                          <td className="py-2 px-3 font-bold">{d.labelFa}</td>
                          <td className="py-2 px-3 font-mono text-rose-700 dark:text-rose-400">{String(d.sourceValue ?? '—')}</td>
                          <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">{String(d.erpValue ?? '—')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                نمایش خوانای اطلاعات دریافتی از {inspectRecord.sourceDbName || SEPIDAR_DEFAULT_DB_NAME} (اطلاعات حساس ماسک شده‌اند)
              </div>
              <div className="w-full sm:w-64">
                <UnifiedSearchInput
                  value={inspectSearch}
                  onChange={setInspectSearch}
                  placeholder="جستجوی کالا، مبلغ (ریال) یا فیلد..."
                />
              </div>
            </div>

            <SepidarReadablePayloadView record={inspectRecord} searchQuery={inspectSearch} />

            {/* Collapsed Technical JSON View (Hidden by Default) */}
            <div className="pt-2 border-t border-slate-200 dark:border-slate-800">
              <button
                type="button"
                onClick={() => setShowRawJson((v) => !v)}
                className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 transition-colors"
              >
                <Code2 className="w-3.5 h-3.5" />
                <span>مشاهده داده فنی خام (JSON — ویژه پشتیبانی)</span>
                {showRawJson ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
              </button>
              {showRawJson && (
                <pre
                  dir="ltr"
                  className="mt-2 p-3 rounded-xl bg-slate-950 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-72"
                >
                  {filteredInspectPayloadLines}
                </pre>
              )}
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Master Create / Update with Field Overrides Modal (Title, Accounting Code, Barcode) */}
      <UnifiedModal
        open={Boolean(editMasterModal)}
        onClose={() => setEditMasterModal(null)}
        title={
          editMasterModal?.action === 'approve_create'
            ? 'بررسی، اصلاح و ایجاد محصول نهایی در ERP'
            : 'بررسی، اصلاح و بروزرسانی رکورد در ERP'
        }
        subtitle={
          editMasterModal
            ? `${SEPIDAR_ENTITY_LABELS_FA[editMasterModal.record.entityType]} · SourceID: ${editMasterModal.record.sourceId}`
            : ''
        }
        icon={<Edit3 className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        onSave={() => {
          if (!editMasterModal) return;
          if (editMasterModal.record.entityType === 'item' && !overrideTitle.trim()) {
            notify('وارد کردن نام فارسی/متنی محصول نهایی الزامی است (بارکد در فیلد جداگانه ثبت می‌شود).', 'error');
            return;
          }
          const isItem = editMasterModal.record.entityType === 'item';
          const grpInfo = isItem ? extractSepidarItemGroupInfo(editMasterModal.record.payload || {}) : null;
          handleMasterDecision(
            editMasterModal.record,
            editMasterModal.action,
            editMasterModal.erpRecordId,
            editMasterModal.erpEntityType,
            {
              title: overrideTitle.trim() || undefined,
              accountingCode: overrideAccCode.trim() || undefined,
              barcode: overrideBarcode.trim() || undefined,
              ...(isItem
                ? {
                    categoryId:
                      !overrideCreateSepidarCat && overrideCategoryId ? overrideCategoryId : undefined,
                    createCategoryName:
                      overrideCreateSepidarCat && grpInfo?.groupTitle ? grpInfo.groupTitle : undefined,
                    unit: overrideUnit,
                    productSupplyType: overrideSupplyType,
                  }
                : {}),
            }
          );
        }}
        saveLabel={editMasterModal?.action === 'approve_create' ? 'تأیید و ایجاد در ERP' : 'تأیید و بروزرسانی در ERP'}
        saveDisabled={busyAction}
      >
        {editMasterModal && (() => {
          const isItem = editMasterModal.record.entityType === 'item';
          const p = editMasterModal.record.payload || {};
          const unitMeta = isItem ? resolveSepidarItemUnit(p, 'عدد') : null;
          const grpMeta = isItem ? extractSepidarItemGroupInfo(p) : null;
          const salePriceRial = isItem ? extractSepidarItemSalePriceRial(p) : 0;
          const cats = erpCandidates?.productCategories || [];
          const normCat = (s?: string | null) =>
            String(s || '')
              .trim()
              .toLowerCase()
              .replace(/ي/g, 'ی')
              .replace(/ك/g, 'ک')
              .replace(/\s+/g, ' ');
          const hasMatchingErpCat = Boolean(
            grpMeta?.groupTitle && cats.some((c) => normCat(c.name) === normCat(grpMeta.groupTitle))
          );

          return (
            <div className="space-y-3.5 text-xs">
              {editMasterModal.record.titleIsBarcode && (
                <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                  <span>
                    {editMasterModal.record.titleBarcodeWarning ||
                      'در سپیدار مقدار بارکد داخل فیلد عنوان (Title) ثبت شده است. بارکد به فیلد بارکد منتقل شد؛ لطفاً نام واقعی محصول نهایی را وارد کنید.'}
                  </span>
                </div>
              )}

              {isItem && (
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-slate-600 dark:text-slate-300">
                  <span>
                    قیمت فروش سپیدار:{' '}
                    <strong className="font-mono text-emerald-700 dark:text-emerald-400">
                      {salePriceRial > 0 ? fmtRial(salePriceRial) : 'ثبت نشده (۰)'}
                    </strong>
                  </span>
                  <span>
                    واحد در سپیدار:{' '}
                    <strong className="text-slate-900 dark:text-slate-100">
                      {unitMeta?.sourceUnitTitle || (unitMeta?.readFromScale ? 'ترازویی (کیلو)' : 'همگام‌سازی نشده')}
                    </strong>
                  </span>
                  <span>
                    گروه در سپیدار:{' '}
                    <strong className="text-slate-900 dark:text-slate-100">
                      {grpMeta?.groupTitle || 'ثبت نشده'}
                    </strong>
                  </span>
                </div>
              )}

              <div className="space-y-1">
                <label className="block font-bold text-slate-700 dark:text-slate-200">
                  {isItem ? 'نام محصول نهایی در بخش فروش' : 'عنوان / نام رکورد'}
                </label>
                <input
                  type="text"
                  value={overrideTitle}
                  onChange={(e) => setOverrideTitle(e.target.value)}
                  placeholder="مثال: شیرینی تر مخلوط ممتاز"
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="block font-bold text-slate-700 dark:text-slate-200">
                    {isItem ? 'کد حسابداری محصول (accountId / Code)' : 'کد'}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={overrideAccCode}
                    onChange={(e) => setOverrideAccCode(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-slate-100"
                  />
                </div>

                {isItem && (
                  <div className="space-y-1">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">بارکد محصول</label>
                    <input
                      type="text"
                      dir="ltr"
                      value={overrideBarcode}
                      onChange={(e) => setOverrideBarcode(e.target.value)}
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-slate-100"
                    />
                  </div>
                )}
              </div>

              {isItem && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="block font-bold text-slate-700 dark:text-slate-200">واحد سنجش در ERP</label>
                      <select
                        value={overrideUnit}
                        onChange={(e) => setOverrideUnit(e.target.value === 'کیلو' ? 'کیلو' : 'عدد')}
                        className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
                      >
                        <option value="عدد">عدد</option>
                        <option value="کیلو">کیلو</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="block font-bold text-slate-700 dark:text-slate-200">نوع تأمین محصول</label>
                      <select
                        value={overrideSupplyType}
                        onChange={(e) =>
                          setOverrideSupplyType(
                            e.target.value === 'resale' || e.target.value === 'repackaged'
                              ? e.target.value
                              : 'produced'
                          )
                        }
                        className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
                      >
                        <option value="produced">تولیدی (دارای فرمول تولید)</option>
                        <option value="resale">خریداری (بازرگانی مستقیم)</option>
                        <option value="repackaged">خریداری با بسته‌بندی مجدد</option>
                      </select>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">دسته‌بندی محصول در ERP</label>
                    <select
                      value={overrideCategoryId}
                      disabled={overrideCreateSepidarCat}
                      onChange={(e) => setOverrideCategoryId(e.target.value)}
                      className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100 disabled:opacity-50"
                    >
                      {cats.length === 0 ? (
                        <option value="">دسته پیش‌فرض سیستم</option>
                      ) : (
                        cats.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))
                      )}
                    </select>

                    {grpMeta?.groupTitle && !hasMatchingErpCat && (
                      <label className="flex items-center gap-2 pt-1 cursor-pointer font-bold text-emerald-700 dark:text-emerald-400">
                        <input
                          type="checkbox"
                          checked={overrideCreateSepidarCat}
                          onChange={(e) => setOverrideCreateSepidarCat(e.target.checked)}
                        />
                        <span>
                          ایجاد خودکار دسته‌بندی هم‌نام «{grpMeta.groupTitle}» در ERP و تخصیص به این محصول
                        </span>
                      </label>
                    )}
                  </div>
                </>
              )}
            </div>
          );
        })()}
      </UnifiedModal>

      {/* Manual Link Existing ERP Record Modal */}
      <UnifiedModal
        open={Boolean(linkRecord)}
        onClose={() => setLinkRecord(null)}
        title="اتصال دستی رکورد صندوق به رکورد موجود در ERP"
        subtitle={linkRecord?.displayTitle || ''}
        icon={<Link2 className="w-5 h-5" />}
        onSave={() => {
          if (!linkRecord || !selectedLinkErpId) return;
          handleMasterDecision(
            linkRecord,
            'link_existing',
            selectedLinkErpId,
            linkRecord.entityType === 'item' ? 'product' : selectedLinkErpType
          );
        }}
        saveLabel="تایید و ثبت اتصال"
        saveDisabled={!selectedLinkErpId || busyAction}
      >
        {linkRecord && (
          <div className="space-y-3 text-xs min-h-[260px]">
            <p className="text-slate-600 dark:text-slate-400">
              {linkRecord.entityType === 'item' ? (
                <>
                  محصول نهایی متناظر در <strong className="font-bold text-slate-800 dark:text-slate-200">بخش فروش (Products)</strong> را انتخاب کنید تا نگاشت پایدار بین <span className="font-mono font-bold">item#{linkRecord.sourceId}</span> (کد سپیدار: <span className="font-mono font-bold">{linkRecord.sourceCode || '—'}</span>) و ERP ذخیره شود:
                </>
              ) : (
                <>
                  رکورد متناظر در ERP را انتخاب کنید تا نگاشت پایدار بین <span className="font-mono font-bold">{linkRecord.entityType}#{linkRecord.sourceId}</span> و ERP ذخیره شود:
                </>
              )}
            </p>
            <SearchableSelect
              options={getCandidateListForEntity(linkRecord.entityType, erpCandidates).map((c) => ({
                value: `${c.erpEntityType}|${c.id}`,
                label: c.label,
                searchText: c.searchBlob,
              }))}
              value={selectedLinkErpId ? `${selectedLinkErpType}|${selectedLinkErpId}` : ''}
              onChange={(val) => {
                if (!val) {
                  setSelectedLinkErpType('');
                  setSelectedLinkErpId('');
                  return;
                }
                const [etype, eid] = val.split('|');
                setSelectedLinkErpType(etype || '');
                setSelectedLinkErpId(eid || '');
              }}
              placeholder="جستجو و انتخاب رکورد موجود ERP..."
              searchPlaceholder="جستجوی فارسی نام، کد حسابداری (accountId)، بارکد یا دوره..."
              className="w-full"
              usePortal
            />
          </div>
        )}
      </UnifiedModal>

      {/* Reject Reason Modal */}
      <UnifiedModal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="رد کردن رکورد staging"
        subtitle={rejectTarget?.displayTitle || ''}
        icon={<XCircle className="w-5 h-5" />}
        onSave={handleConfirmReject}
        saveLabel="ثبت رد رکورد"
        saveDisabled={busyAction}
      >
        <div className="space-y-3 text-xs">
          <label className="block font-bold text-slate-700 dark:text-slate-300">علت رد کردن (در سابقه ممیزی ذخیره می‌شود):</label>
          <textarea
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="مثال: فاکتور تکراری با سابقه فروش اکسل ماه گذشته..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
      </UnifiedModal>

      {/* Mandatory Document Transfer Preview & Approval Modal */}
      <UnifiedModal
        open={Boolean(docPreview)}
        onClose={() => setDocPreview(null)}
        title="پیش‌نمایش نهایی و تأیید انتقال اسناد به ERP"
        subtitle="لطفاً تعداد اسناد، جمع ریالی و هشدارها را پیش از تأیید نهایی بررسی کنید."
        icon={<FileCheck2 className="w-5 h-5" />}
        maxWidthClass="max-w-3xl"
        onSave={handleCommitDocumentTransfer}
        saveLabel={`تایید و انتقال ${docPreview?.eligibleCount || 0} سند`}
        saveDisabled={
          busyAction ||
          !docPreview ||
          docPreview.eligibleCount === 0 ||
          (docPreview.duplicateWarningCount > 0 && !allowDupWarnings)
        }
      >
        {docPreview && (
          <div className="space-y-4 text-xs">
            <KpiStrip
              items={[
                { label: 'قابل انتقال / مسدود', value: `${docPreview.eligibleCount} / ${docPreview.blockedCount}`, tone: docPreview.eligibleCount > 0 ? 'success' : 'danger' },
                { label: 'فروش ناخالص (ریال)', value: fmtRial(docPreview.grossAmountRial), isAmount: true },
                { label: 'تخفیف / مالیات', value: fmtRial(docPreview.taxDutyAmountRial - docPreview.discountAmountRial), isAmount: true },
                { label: 'خالص قابل انتقال (ریال)', value: fmtRial(docPreview.netAmountRial), tone: 'success', isAmount: true },
              ]}
            />

            <div className="p-3 rounded-xl bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 text-cyan-900 dark:text-cyan-200 leading-5">
              {docPreview.safetyNoticeFa}
            </div>

            {docPreview.blockedItems.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 space-y-1.5">
                <div className="font-bold text-rose-800 dark:text-rose-300">
                  {docPreview.blockedItems.length} سند مسدود (منتقل نخواهند شد):
                </div>
                <ul className="list-disc pr-5 text-rose-700 dark:text-rose-300 max-h-36 overflow-y-auto space-y-0.5">
                  {docPreview.blockedItems.map((b) => (
                    <li key={b.id}>
                      <span className="font-mono font-bold">{b.docNumber || b.sourceId}</span>: {b.reasons.join(' | ')}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {docPreview.missingItems && docPreview.missingItems.length > 0 && (
              <div className="p-3 rounded-xl bg-indigo-50/80 dark:bg-indigo-950/35 border border-indigo-200 dark:border-indigo-500/35 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-indigo-900 dark:text-indigo-200 flex items-center gap-1.5">
                    <PackagePlus className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <span>
                      کالاهای جاافتاده در اسناد مسدودشده ({docPreview.missingItems.length.toLocaleString('fa-IR')} کالا):
                    </span>
                  </div>
                  <ErpButton
                    size="sm"
                    variant="primary"
                    icon={<PackagePlus className="w-3.5 h-3.5" />}
                    onClick={() => {
                      const ids = (docPreview.missingItems || [])
                        .map((m) => m.sourceId)
                        .filter(Boolean);
                      pendingMissingFocusRef.current = ids;
                      setDocPreview(null);
                      setActiveTab('master_reconcile');
                    }}
                  >
                    مشاهده و ارسال این کالاها در اطلاعات پایه
                  </ErpButton>
                </div>
                <div className="max-h-40 overflow-y-auto rounded-lg border border-indigo-200/70 dark:border-indigo-800/60 bg-white/80 dark:bg-slate-900/70">
                  <table className="w-full text-[11px] text-right">
                    <thead className="bg-indigo-100/60 dark:bg-indigo-950/60 text-indigo-900 dark:text-indigo-200">
                      <tr>
                        <th className="py-1.5 px-2.5">کد کالا</th>
                        <th className="py-1.5 px-2.5">عنوان کالا</th>
                        <th className="py-1.5 px-2.5">قیمت فروش</th>
                        <th className="py-1.5 px-2.5">تعداد سند</th>
                        <th className="py-1.5 px-2.5">وضعیت در اطلاعات پایه</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-indigo-100 dark:divide-indigo-900/50">
                      {docPreview.missingItems.map((mi) => (
                        <tr key={mi.sourceId}>
                          <td className="py-1.5 px-2.5 font-mono font-bold" dir="ltr">
                            {mi.code}
                          </td>
                          <td className="py-1.5 px-2.5 font-bold text-slate-800 dark:text-slate-100">
                            {mi.title}
                          </td>
                          <td className="py-1.5 px-2.5 font-mono text-emerald-700 dark:text-emerald-400">
                            {mi.salePriceRial > 0 ? fmtRial(mi.salePriceRial) : '—'}
                          </td>
                          <td className="py-1.5 px-2.5 font-mono">
                            {mi.referencedDocCount.toLocaleString('fa-IR')}
                          </td>
                          <td className="py-1.5 px-2.5">
                            {mi.suggestedErpId ? (
                              <span className="font-bold text-emerald-700 dark:text-emerald-400">
                                دارای معادل در ERP (آماده اتصال)
                              </span>
                            ) : mi.stagingId ? (
                              <span className="font-bold text-amber-700 dark:text-amber-300">
                                جدید (نیاز به ارسال به ERP)
                              </span>
                            ) : (
                              <span className="font-bold text-rose-700 dark:text-rose-400">
                                هنوز از سپیدار همگام‌سازی نشده
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {docPreview.duplicateWarnings.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 space-y-2">
                <div className="font-bold text-amber-800 dark:text-amber-300">
                  هشدار احتمال تکراری بودن با سابقه اکسل ERP ({docPreview.duplicateWarnings.length} سند):
                </div>
                <ul className="list-disc pr-5 text-amber-800 dark:text-amber-200 max-h-32 overflow-y-auto space-y-0.5">
                  {docPreview.duplicateWarnings.map((w) => (
                    <li key={w.id}>
                      سند <span className="font-mono font-bold">{w.docNumber || w.sourceId}</span> مشابه {w.candidates[0]?.reason}
                    </li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 pt-1 cursor-pointer font-bold text-amber-900 dark:text-amber-200">
                  <input
                    type="checkbox"
                    checked={allowDupWarnings}
                    onChange={(e) => setAllowDupWarnings(e.target.checked)}
                  />
                  <span>موارد تکراری را بررسی کردم و ثبت این اسناد را صریحاً تایید می‌کنم.</span>
                </label>
              </div>
            )}

            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">یادداشت دسته انتقال (اختیاری):</label>
              <input
                type="text"
                value={transferNotes}
                onChange={(e) => setTransferNotes(e.target.value)}
                placeholder="مثال: تایید اسناد فروش نیمه اول فروردین..."
                className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Batch Master Reconciliation Confirmation Modal */}
      <UnifiedModal
        open={Boolean(batchMasterConfirm)}
        onClose={() => setBatchMasterConfirm(null)}
        title={
          batchMasterConfirm?.mode === 'all_matched'
            ? 'تطبیق دسته‌ای همه رکوردهای منطبق با ERP'
            : 'اتصال دسته‌ای رکوردهای انتخاب‌شده به ERP'
        }
        subtitle="اتصال رکوردهای اطلاعات پایه سپیدار به رکوردهای موجود و تأییدشده در ERP (بدون تغییر نام یا قیمت در ERP)"
        icon={<Link2 className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        onSave={handleConfirmBatchMasterLink}
        saveLabel={
          busyAction
            ? 'در حال اعمال اتصال دسته‌ای...'
            : batchMasterConfirm?.mode === 'all_matched'
            ? batchMasterConfirm.loadingPreview
              ? 'در حال محاسبه تعداد...'
              : typeof batchMasterConfirm.previewCount === 'number'
              ? `تأیید و اتصال ${batchMasterConfirm.previewCount.toLocaleString('fa-IR')} رکورد منطبق`
              : 'تأیید و اتصال همه منطبق‌ها'
            : `تأیید و اتصال ${selectedLinkIds.length.toLocaleString('fa-IR')} رکورد`
        }
        saveDisabled={
          busyAction ||
          (batchMasterConfirm?.mode === 'selected' && selectedLinkIds.length === 0) ||
          (batchMasterConfirm?.mode === 'all_matched' &&
            (Boolean(batchMasterConfirm.loadingPreview) || batchMasterConfirm.previewCount === 0))
        }
      >
        {batchMasterConfirm && (
          <div className="space-y-3 text-xs leading-6 text-slate-700 dark:text-slate-300">
            <div className="p-3 rounded-xl bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 text-cyan-900 dark:text-cyan-200 space-y-2">
              {batchMasterConfirm.mode === 'all_matched' ? (
                <>
                  <p>
                    تمام رکوردهای اطلاعات پایه در محدوده{' '}
                    <strong className="font-black">
                      {entityFilter
                        ? SEPIDAR_ENTITY_LABELS_FA[entityFilter as SepidarEntityType]
                        : 'همه انواع اطلاعات پایه'}
                    </strong>{' '}
                    که تطبیق یکتا با رکورد موجود در دوره فعال ERP دارند (شامل تطبیق دقیق کد و تطبیق بدون حساسیت به صفرهای ابتدایی کد مانند{' '}
                    <span className="font-mono font-bold" dir="ltr">0102</span> و{' '}
                    <span className="font-mono font-bold" dir="ltr">102</span>) به‌صورت یکجا متصل می‌شوند.
                  </p>
                  <div className="pt-1 border-t border-cyan-200/70 dark:border-cyan-500/30 font-black">
                    {batchMasterConfirm.loadingPreview ? (
                      <span>در حال محاسبه تعداد دقیق رکوردهای آماده اتصال...</span>
                    ) : typeof batchMasterConfirm.previewCount === 'number' ? (
                      batchMasterConfirm.previewCount > 0 ? (
                        <span className="text-emerald-700 dark:text-emerald-300">
                          تعداد {batchMasterConfirm.previewCount.toLocaleString('fa-IR')} رکورد آماده اتصال یکجا یافت شد.
                        </span>
                      ) : (
                        <span className="text-amber-700 dark:text-amber-300">
                          در حال حاضر هیچ رکورد واجد شرایط جدیدی برای اتصال خودکار در این محدوده وجود ندارد.
                        </span>
                      )
                    ) : null}
                  </div>
                </>
              ) : (
                <p>
                  تعداد{' '}
                  <strong className="font-black">
                    {selectedLinkIds.length.toLocaleString('fa-IR')} رکورد انتخاب‌شده
                  </strong>{' '}
                  به رکورد پیشنهادی و معتبر ERP متصل خواهند شد.
                </p>
              )}
            </div>
            <ul className="list-disc pr-5 space-y-1 text-slate-600 dark:text-slate-400">
              <li>رکوردهای مبهم، بدون تطبیق یا دارای چند کاندیدای هم‌کد به هیچ عنوان به‌صورت خودکار متصل نمی‌شوند و در صف بررسی باقی می‌مانند.</li>
              <li>این عملیات صرفاً نگاشت اتصال را ثبت می‌کند و هیچ تغییری در نام یا قیمت محصولات ERP ایجاد نمی‌کند.</li>
              <li>تمام موارد متصل‌شده در تاریخچه عملیات سپیدار ثبت و در صورت نیاز قابل بازگردانی به بررسی هستند.</li>
            </ul>
          </div>
        )}
      </UnifiedModal>

      {/* Product Title Sync Preview & Approval Modal (Single & Batch, Confirmed Links Only) */}
      <UnifiedModal
        open={Boolean(titleSyncPreview)}
        onClose={() => setTitleSyncPreview(null)}
        title="پیش‌نمایش و تأیید یکسان‌سازی عنوان محصولات ERP از صندوق سپیدار"
        subtitle={
          titleSyncPreview
            ? `دوره مالی فعال: ${titleSyncPreview.preview.activePeriodName} · فقط محصولات متصل‌شده به ERP`
            : undefined
        }
        icon={<ArrowLeftRight className="w-5 h-5" />}
        maxWidthClass="max-w-3xl"
        onSave={handleApplyTitleSync}
        saveLabel={
          busyAction
            ? 'در حال یکسان‌سازی عنوان‌ها...'
            : `تأیید و یکسان‌سازی عنوان ${(titleSyncPreview?.preview.eligibleCount || 0).toLocaleString('fa-IR')} محصول`
        }
        saveDisabled={busyAction || !titleSyncPreview || titleSyncPreview.preview.eligibleCount === 0}
      >
        {titleSyncPreview && (
          <div className="space-y-4 text-xs">
            <KpiStrip
              items={[
                {
                  label: 'قابل یکسان‌سازی',
                  value: titleSyncPreview.preview.eligibleCount.toLocaleString('fa-IR'),
                  tone: titleSyncPreview.preview.eligibleCount > 0 ? 'success' : 'default',
                },
                {
                  label: 'محافظت‌شده / ردشده',
                  value: titleSyncPreview.preview.skippedCount.toLocaleString('fa-IR'),
                  tone: titleSyncPreview.preview.skippedCount > 0 ? 'warning' : 'default',
                },
              ]}
            />

            <div className="p-3 rounded-xl bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 text-cyan-900 dark:text-cyan-200 leading-5">
              در این عملیات <strong>فقط فیلد نام محصول (name)</strong> در دوره مالی فعال ERP با عنوان ثبت‌شده در صندوق سپیدار یکسان‌سازی می‌شود و هیچ تغییری در کد حسابداری، بارکد یا قیمت فروش ایجاد نخواهد شد.
            </div>

            {titleSyncPreview.preview.items.length > 0 ? (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
                <div className="max-h-72 overflow-y-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500 sticky top-0">
                      <tr>
                        <th className="py-2 px-3 font-bold">کد حسابداری</th>
                        <th className="py-2 px-3 font-bold">عنوان فعلی در ERP</th>
                        <th className="py-2 px-3 font-bold">عنوان جدید (از سپیدار)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {titleSyncPreview.preview.items.map((item) => (
                        <tr key={item.stagingId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                          <td className="py-2 px-3 font-mono text-[11px] text-slate-500" dir="ltr">
                            {item.erpAccountId || item.sourceCode || item.sourceItemId}
                          </td>
                          <td className="py-2 px-3 text-slate-500 line-through decoration-rose-400/70">
                            {item.currentErpTitle}
                          </td>
                          <td className="py-2 px-3 font-bold text-emerald-700 dark:text-emerald-400">
                            {item.newSepidarTitle}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-center text-slate-500">
                هیچ محصول واجد شرایطی برای تغییر عنوان وجود ندارد.
              </div>
            )}

            {titleSyncPreview.preview.skipped.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 space-y-1.5">
                <div className="font-bold text-amber-800 dark:text-amber-300">
                  موارد محافظت‌شده یا ردشده ({titleSyncPreview.preview.skipped.length.toLocaleString('fa-IR')} مورد — بدون تغییر باقی می‌مانند):
                </div>
                <ul className="list-disc pr-5 text-amber-800 dark:text-amber-200 max-h-32 overflow-y-auto space-y-0.5">
                  {titleSyncPreview.preview.skipped.slice(0, 30).map((s) => (
                    <li key={`${s.stagingId}-${s.sourceItemId}`}>
                      <span className="font-mono font-bold">{s.sourceCode || s.sourceItemId}</span>
                      {s.currentErpTitle ? ` (${s.currentErpTitle})` : ''}: {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </UnifiedModal>

      {/* Batch Create New ERP Products from Sepidar POS Preview & Approval Modal */}
      <UnifiedModal
        open={Boolean(batchCreateModal)}
        onClose={() => {
          if (!busyAction) setBatchCreateModal(null);
        }}
        title={
          batchCreateModal?.mode === 'selected'
            ? 'پیش‌نمایش ارسال محصولات انتخاب‌شده از سپیدار به ERP'
            : 'پیش‌نمایش ارسال دسته‌ای محصولات جدید از سپیدار به ERP'
        }
        subtitle="واحد سنجش (POS.Unit)، گروه کالا (POS.ItemGroup) و قیمت فروش (POS.ItemSalePrice) پیش از ثبت نهایی بررسی می‌شوند."
        icon={<PackagePlus className="w-5 h-5" />}
        maxWidthClass="max-w-5xl"
        onSave={handleConfirmBatchCreateProducts}
        saveLabel={
          busyAction
            ? 'در حال ارسال و ایجاد در ERP...'
            : batchCreateModal?.loading
            ? 'در حال محاسبه پیش‌نمایش...'
            : `تأیید و ارسال ${(batchCreateModal?.preview?.eligibleCount || 0).toLocaleString('fa-IR')} محصول به ERP`
        }
        saveDisabled={
          busyAction ||
          !batchCreateModal ||
          batchCreateModal.loading ||
          !batchCreateModal.preview ||
          batchCreateModal.preview.eligibleCount === 0
        }
      >
        {batchCreateModal && (() => {
          const cats = erpCandidates?.productCategories || [];
          const prev = batchCreateModal.preview;
          const updateSettingAndReload = (
            patch: Partial<
              Pick<
                NonNullable<typeof batchCreateModal>,
                | 'onlyActive'
                | 'onlySoldInInvoices'
                | 'defaultCategoryId'
                | 'autoCreateCategories'
                | 'defaultUnitFallback'
                | 'defaultSupplyType'
                | 'perItemOverrides'
              >
            >
          ) => {
            const nextOpts = {
              mode: batchCreateModal.mode,
              stagingIds: batchCreateModal.stagingIds,
              onlyActive: patch.onlyActive ?? batchCreateModal.onlyActive,
              onlySoldInInvoices: patch.onlySoldInInvoices ?? batchCreateModal.onlySoldInInvoices,
              defaultCategoryId: patch.defaultCategoryId ?? batchCreateModal.defaultCategoryId,
              autoCreateCategories: patch.autoCreateCategories ?? batchCreateModal.autoCreateCategories,
              defaultUnitFallback: patch.defaultUnitFallback ?? batchCreateModal.defaultUnitFallback,
              defaultSupplyType: patch.defaultSupplyType ?? batchCreateModal.defaultSupplyType,
              perItemOverrides: patch.perItemOverrides ?? batchCreateModal.perItemOverrides,
            };
            void loadBatchCreatePreview(nextOpts);
          };

          return (
            <div className="space-y-4 text-xs">
              {/* Settings & Filters Bar */}
              <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="space-y-1">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">
                      دسته‌بندی پیش‌فرض ERP (برای کالاهای بدون گروه)
                    </label>
                    <select
                      value={batchCreateModal.defaultCategoryId}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) => updateSettingAndReload({ defaultCategoryId: e.target.value })}
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                    >
                      {cats.length === 0 ? (
                        <option value="">دسته پیش‌فرض سیستم</option>
                      ) : (
                        cats.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">نوع تأمین پیش‌فرض</label>
                    <select
                      value={batchCreateModal.defaultSupplyType}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) =>
                        updateSettingAndReload({
                          defaultSupplyType:
                            e.target.value === 'resale' || e.target.value === 'repackaged'
                              ? e.target.value
                              : 'produced',
                        })
                      }
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                    >
                      <option value="produced">تولیدی</option>
                      <option value="resale">خریداری (بازرگانی مستقیم)</option>
                      <option value="repackaged">خریداری با بسته‌بندی مجدد</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block font-bold text-slate-700 dark:text-slate-200">
                      واحد پیش‌فرض (در صورت نبود در سپیدار)
                    </label>
                    <select
                      value={batchCreateModal.defaultUnitFallback}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) =>
                        updateSettingAndReload({
                          defaultUnitFallback: e.target.value === 'کیلو' ? 'کیلو' : 'عدد',
                        })
                      }
                      className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-bold"
                    >
                      <option value="عدد">عدد</option>
                      <option value="کیلو">کیلو</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 pt-1 border-t border-slate-200 dark:border-slate-800">
                  <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-emerald-700 dark:text-emerald-400">
                    <input
                      type="checkbox"
                      checked={batchCreateModal.autoCreateCategories}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) => updateSettingAndReload({ autoCreateCategories: e.target.checked })}
                    />
                    <span>ساخت خودکار دسته‌بندی هم‌نام گروه سپیدار در ERP (در صورت نبودن)</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={batchCreateModal.onlyActive}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) => updateSettingAndReload({ onlyActive: e.target.checked })}
                    />
                    <span>فقط کالاهای فعال در سپیدار</span>
                  </label>

                  <label className="inline-flex items-center gap-2 cursor-pointer font-bold text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={batchCreateModal.onlySoldInInvoices}
                      disabled={batchCreateModal.loading || busyAction}
                      onChange={(e) => updateSettingAndReload({ onlySoldInInvoices: e.target.checked })}
                    />
                    <span>فقط کالاهایی که در فاکتورهای فروش آمده‌اند</span>
                  </label>
                </div>
              </div>

              {batchCreateModal.loading && !prev ? (
                <div className="p-8 text-center text-slate-500 font-bold">
                  در حال بررسی کالاهای جدید، واحدها و گروه‌های سپیدار...
                </div>
              ) : prev ? (
                <>
                  <KpiStrip
                    items={[
                      {
                        label: 'قابل ارسال به ERP',
                        value: prev.eligibleCount.toLocaleString('fa-IR'),
                        tone: prev.eligibleCount > 0 ? 'success' : 'warning',
                      },
                      {
                        label: 'دسته‌بندی جدید (خودکار)',
                        value: prev.plannedNewCategories.length.toLocaleString('fa-IR'),
                        tone: prev.plannedNewCategories.length > 0 ? 'info' : 'default',
                      },
                      {
                        label: 'ردشده / محافظت‌شده',
                        value: prev.skippedCount.toLocaleString('fa-IR'),
                        tone: prev.skippedCount > 0 ? 'warning' : 'default',
                      },
                      {
                        label: 'مجموع بررسی‌شده',
                        value: prev.totalScanned.toLocaleString('fa-IR'),
                      },
                    ]}
                  />

                  {prev.plannedNewCategories.length > 0 && (
                    <div className="p-3 rounded-xl bg-emerald-50/80 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-500/35 text-emerald-900 dark:text-emerald-200 space-y-1">
                      <div className="font-bold">
                        دسته‌بندی‌های جدیدی که همزمان در ERP ایجاد می‌شوند ({prev.plannedNewCategories.length.toLocaleString('fa-IR')} مورد):
                      </div>
                      <div className="text-[11px] leading-5">
                        {prev.plannedNewCategories.join(' · ')}
                      </div>
                    </div>
                  )}

                  {prev.eligibleItems.length > 0 ? (
                    <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      <div className="max-h-72 overflow-y-auto">
                        <table className="w-full text-xs text-right">
                          <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500 sticky top-0 z-10 border-b border-slate-200 dark:border-slate-800">
                            <tr>
                              <th className="py-2 px-3">کد حسابداری</th>
                              <th className="py-2 px-3">نام محصول</th>
                              <th className="py-2 px-3">واحد سنجش</th>
                              <th className="py-2 px-3">دسته‌بندی ERP</th>
                              <th className="py-2 px-3">قیمت فروش سپیدار</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                            {prev.eligibleItems.map((item) => {
                              const rowOv = batchCreateModal.perItemOverrides[item.stagingId] || {};
                              return (
                                <tr key={item.stagingId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                                  <td className="py-2 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300" dir="ltr">
                                    {item.code || item.sourceId}
                                  </td>
                                  <td className="py-2 px-3">
                                    <div className="font-bold text-slate-900 dark:text-slate-100">{item.title}</div>
                                    <div className="text-[10px] text-slate-400">
                                      {item.soldInInvoices ? 'دارای سابقه فروش' : 'بدون فاکتور فروش'}
                                      {item.barcode ? ` · بارکد: ${item.barcode}` : ''}
                                    </div>
                                  </td>
                                  <td className="py-2 px-3">
                                    <select
                                      value={rowOv.unit || item.resolvedUnit}
                                      disabled={batchCreateModal.loading || busyAction}
                                      onChange={(e) => {
                                        const nextUnit = e.target.value === 'کیلو' ? 'کیلو' : 'عدد';
                                        const nextOv = {
                                          ...batchCreateModal.perItemOverrides,
                                          [item.stagingId]: { ...rowOv, unit: nextUnit },
                                        };
                                        updateSettingAndReload({ perItemOverrides: nextOv });
                                      }}
                                      className="h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold"
                                    >
                                      <option value="عدد">عدد</option>
                                      <option value="کیلو">کیلو</option>
                                    </select>
                                    {item.sepidarUnitTitle && (
                                      <div className="text-[10px] text-slate-400 mt-0.5">
                                        سپیدار: {item.sepidarUnitTitle}
                                      </div>
                                    )}
                                  </td>
                                  <td className="py-2 px-3">
                                    {item.willCreateCategory && !rowOv.categoryId ? (
                                      <div className="space-y-0.5">
                                        <span className="inline-flex px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 text-[10px] font-bold">
                                          ایجاد دسته جدید: {item.resolvedCategoryName}
                                        </span>
                                        {cats.length > 0 && (
                                          <div>
                                            <button
                                              type="button"
                                              className="text-[10px] text-indigo-600 dark:text-indigo-400 underline"
                                              onClick={() => {
                                                const nextOv = {
                                                  ...batchCreateModal.perItemOverrides,
                                                  [item.stagingId]: {
                                                    ...rowOv,
                                                    categoryId: batchCreateModal.defaultCategoryId || cats[0].id,
                                                    createCategoryName: undefined,
                                                  },
                                                };
                                                updateSettingAndReload({ perItemOverrides: nextOv });
                                              }}
                                            >
                                              انتخاب از دسته‌های موجود
                                            </button>
                                          </div>
                                        )}
                                      </div>
                                    ) : (
                                      <select
                                        value={rowOv.categoryId || item.resolvedCategoryId || ''}
                                        disabled={batchCreateModal.loading || busyAction}
                                        onChange={(e) => {
                                          const nextOv = {
                                            ...batchCreateModal.perItemOverrides,
                                            [item.stagingId]: {
                                              ...rowOv,
                                              categoryId: e.target.value || undefined,
                                              createCategoryName: undefined,
                                            },
                                          };
                                          updateSettingAndReload({ perItemOverrides: nextOv });
                                        }}
                                        className="h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold max-w-[180px]"
                                      >
                                        {cats.length === 0 ? (
                                          <option value="">{item.resolvedCategoryName}</option>
                                        ) : (
                                          cats.map((c) => (
                                            <option key={c.id} value={c.id}>
                                              {c.name}
                                            </option>
                                          ))
                                        )}
                                      </select>
                                    )}
                                  </td>
                                  <td className="py-2 px-3 font-mono font-bold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                                    {item.salePriceRial > 0 ? fmtRial(item.salePriceRial) : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ) : (
                    <div className="p-5 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 text-center text-slate-500 font-bold">
                      هیچ محصول جدید واجد شرایطی با فیلترهای فعلی برای ارسال به ERP یافت نشد.
                    </div>
                  )}

                  {prev.skippedItems.length > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 space-y-1.5">
                      <div className="font-bold text-amber-800 dark:text-amber-300">
                        موارد ردشده / محافظت‌شده ({prev.skippedItems.length.toLocaleString('fa-IR')} مورد — در ERP ساخته نمی‌شوند):
                      </div>
                      <ul className="list-disc pr-5 text-amber-800 dark:text-amber-200 max-h-32 overflow-y-auto space-y-0.5 text-[11px]">
                        {prev.skippedItems.slice(0, 40).map((s) => (
                          <li key={`${s.stagingId}-${s.sourceId}`}>
                            <span className="font-mono font-bold">{s.code || s.sourceId}</span> ({s.title}): {s.reason}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          );
        })()}
      </UnifiedModal>
    </div>
  );
};
