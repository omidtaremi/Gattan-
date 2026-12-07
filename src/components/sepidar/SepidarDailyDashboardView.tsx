/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 1: Daily Sales & Cash Dashboard («داشبورد روزانه فروش و صندوق»)
 * Strictly isolated inside «مدیریت سرویس صندوق سپیدار».
 * Read-only on operational ERP — reads only from sanitized staging tables +
 * isolated daily cash-count & opening-balance staging tables.
 * Monetary unit: Rials only (zero Rial/Toman conversion).
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowUpRight,
  Banknote,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  HelpCircle,
  History,
  Info,
  Landmark,
  Receipt,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Users,
  Wallet,
  XCircle,
} from 'lucide-react';
import type { BranchDefinition, User } from '../../types';
import { isAdminUser } from '../../shared/rbac';
import {
  SEPIDAR_ENTITY_LABELS_FA,
  SEPIDAR_MAPPED_MEANING_LABELS_FA,
  formatSyncStartDateDualFa,
  matchesSepidarSearchQuery,
  normalizeSyncStartDate,
  type SepidarCheckStatus,
  type SepidarDailyCashBoxLedger,
  type SepidarDailyControlCheck,
  type SepidarDailyCreditDebtor,
  type SepidarDailyDashboardReport,
  type SepidarDailyDrilldownDoc,
  type SepidarDailyHealthStatus,
} from '../../shared/sepidarPos';
import {
  fetchSepidarDailyDashboard,
  saveSepidarCashBoxSettingApi,
  saveSepidarDailyCashEntryApi,
} from '../../services/sepidarPosService';
import { ErpButton, UnifiedModal, UnifiedSearchInput } from '../ui/UnifiedErpUi';

export interface SepidarDailyDashboardViewProps {
  branchId: string;
  branches: BranchDefinition[];
  currentUser: User | null;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
  onJumpToTab?: (tabId: string) => void;
}

function getTodayIsoTehranClient(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return isoDate;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

function fmtRial(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const rounded = Math.round(v);
  const absFormatted = Math.abs(rounded).toLocaleString('fa-IR');
  return `${rounded < 0 ? '-' : ''}${absFormatted} ریال`;
}

function fmtSignedRial(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  const rounded = Math.round(v);
  const absFormatted = Math.abs(rounded).toLocaleString('fa-IR');
  if (rounded > 0) return `+${absFormatted} ریال`;
  if (rounded < 0) return `-${absFormatted} ریال`;
  return '۰ ریال';
}

function fmtCount(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '۰';
  return Math.round(v).toLocaleString('fa-IR');
}

function fmtDateTimeFa(iso?: string | null): string {
  if (!iso) return 'ثبت نشده';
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

function overallStatusMeta(status: SepidarDailyHealthStatus): {
  label: string;
  description: string;
  icon: React.ReactNode;
  containerClass: string;
  badgeClass: string;
} {
  switch (status) {
    case 'reconciled':
      return {
        label: 'تطبیق‌شده',
        description: 'داده‌های دریافتی به‌روز هستند، شمارش صندوق ثبت شده و هیچ مغایرت کنترلی یافت نشد.',
        icon: <CheckCircle2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />,
        containerClass:
          'border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/70 dark:bg-emerald-950/25',
        badgeClass:
          'text-emerald-800 dark:text-emerald-200 bg-emerald-100/80 dark:bg-emerald-900/40 border-emerald-300 dark:border-emerald-500/40',
      };
    case 'has_discrepancy':
      return {
        label: 'دارای مغایرت',
        description: 'یک یا چند کنترل روزانه یا اختلاف شمارش صندوق نیازمند بررسی و پیگیری است.',
        icon: <XCircle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0" />,
        containerClass:
          'border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-950/25',
        badgeClass:
          'text-rose-800 dark:text-rose-200 bg-rose-100/80 dark:bg-rose-900/40 border-rose-300 dark:border-rose-500/40',
      };
    default:
      return {
        label: 'نیازمند بررسی',
        description: 'داده‌ها کامل/به‌روز نیستند یا موارد نگاشت‌نشده / شمارش ثبت‌نشده وجود دارد.',
        icon: <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0" />,
        containerClass:
          'border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25',
        badgeClass:
          'text-amber-800 dark:text-amber-200 bg-amber-100/80 dark:bg-amber-900/40 border-amber-300 dark:border-amber-500/40',
      };
  }
}

function checkStatusMeta(status: SepidarCheckStatus): {
  label: string;
  icon: React.ReactNode;
  textClass: string;
} {
  switch (status) {
    case 'ok':
      return {
        label: 'بدون مغایرت',
        icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />,
        textClass: 'text-emerald-700 dark:text-emerald-300',
      };
    case 'discrepancy':
      return {
        label: 'دارای مغایرت',
        icon: <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />,
        textClass: 'text-rose-700 dark:text-rose-300',
      };
    default:
      return {
        label: 'قابل بررسی نیست',
        icon: <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />,
        textClass: 'text-amber-700 dark:text-amber-300',
      };
  }
}

export const SepidarDailyDashboardView: React.FC<SepidarDailyDashboardViewProps> = ({
  branchId,
  branches,
  currentUser,
  onNotify,
  onJumpToTab,
}) => {
  const accessibleBranches = useMemo(() => {
    if (!currentUser || isAdminUser(currentUser)) return branches;
    const allowed = Array.isArray(currentUser.allowedBranches) ? currentUser.allowedBranches : [];
    if (allowed.length === 0) return branches;
    return branches.filter((b) => allowed.includes(b.id));
  }, [branches, currentUser]);

  const [selectedBranchId, setSelectedBranchId] = useState<string>(branchId);
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoTehranClient());
  const [jalaliInput, setJalaliInput] = useState<string>(() => {
    const dual = formatSyncStartDateDualFa(getTodayIsoTehranClient());
    return dual?.jalali || '';
  });
  const [selectedCashId, setSelectedCashId] = useState<string>('all');

  const [report, setReport] = useState<SepidarDailyDashboardReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Drilldown modals & modal search filters (supports Rial amount + text search)
  const [docDrilldown, setDocDrilldown] = useState<{
    title: string;
    subtitle?: string;
    docs: SepidarDailyDrilldownDoc[];
  } | null>(null);
  const [docModalSearch, setDocModalSearch] = useState<string>('');
  const [debtorsModalOpen, setDebtorsModalOpen] = useState<boolean>(false);
  const [debtorModalSearch, setDebtorModalSearch] = useState<string>('');
  const [expandedDebtorId, setExpandedDebtorId] = useState<string | null>(null);
  const [checkDrilldown, setCheckDrilldown] = useState<SepidarDailyControlCheck | null>(null);
  const [checkModalSearch, setCheckModalSearch] = useState<string>('');

  // Cash daily entry modal (handed over & actual physical count)
  const [entryModalCash, setEntryModalCash] = useState<SepidarDailyCashBoxLedger | null>(null);
  const [entryHandedOver, setEntryHandedOver] = useState<string>('0');
  const [entryActualCount, setEntryActualCount] = useState<string>('');
  const [entryNotes, setEntryNotes] = useState<string>('');
  const [savingEntry, setSavingEntry] = useState<boolean>(false);

  // Cash box history modal
  const [historyModalCash, setHistoryModalCash] = useState<SepidarDailyCashBoxLedger | null>(null);
  const [historyModalSearch, setHistoryModalSearch] = useState<string>('');

  // Opening balance settings modal
  const [openingModalOpen, setOpeningModalOpen] = useState<boolean>(false);
  const [openingCashId, setOpeningCashId] = useState<string>('');
  const [openingCashTitle, setOpeningCashTitle] = useState<string>('');
  const [openingBalanceInput, setOpeningBalanceInput] = useState<string>('0');
  const [openingDateInput, setOpeningDateInput] = useState<string>('');
  const [openingNotesInput, setOpeningNotesInput] = useState<string>('');
  const [savingOpening, setSavingOpening] = useState<boolean>(false);

  useEffect(() => {
    setDocModalSearch('');
  }, [docDrilldown]);

  useEffect(() => {
    if (!debtorsModalOpen) setDebtorModalSearch('');
  }, [debtorsModalOpen]);

  useEffect(() => {
    setCheckModalSearch('');
  }, [checkDrilldown]);

  useEffect(() => {
    setHistoryModalSearch('');
  }, [historyModalCash]);

  const filteredModalDocs = useMemo(() => {
    const docs = docDrilldown?.docs || [];
    if (!docModalSearch.trim()) return docs;
    return docs.filter((doc) =>
      matchesSepidarSearchQuery(
        docModalSearch,
        [
          doc.docNumber,
          doc.sourceId,
          doc.partyName,
          doc.partyPhone,
          doc.cashTitle,
          doc.detailsText,
          doc.rawStateCode,
          SEPIDAR_ENTITY_LABELS_FA[doc.entityType],
          doc.mappedMeaning ? SEPIDAR_MAPPED_MEANING_LABELS_FA[doc.mappedMeaning] : 'نگاشت‌نشده',
        ],
        [doc.amountRial, doc.grossRial, doc.discountRial, doc.taxDutyRial, doc.remainingRial]
      )
    );
  }, [docDrilldown, docModalSearch]);

  const filteredModalDocsSum = useMemo(
    () => filteredModalDocs.reduce((acc, d) => acc + (d.amountRial || 0), 0),
    [filteredModalDocs]
  );

  const filteredCreditDebtors = useMemo(() => {
    const debtors = report?.salesSummary.creditDebtors || [];
    if (!debtorModalSearch.trim()) return debtors;
    return debtors.filter((debtor) => {
      const invTexts: Array<string | number | null | undefined> = [];
      const invAmounts: Array<number | null | undefined> = [
        debtor.totalNetRial,
        debtor.creditRemainingRial,
      ];
      for (const inv of debtor.invoices) {
        invTexts.push(inv.docNumber, inv.sourceId, inv.cashTitle, inv.detailsText);
        invAmounts.push(inv.amountRial, inv.remainingRial);
      }
      return matchesSepidarSearchQuery(
        debtorModalSearch,
        [debtor.partyName, debtor.partyPhone, debtor.partySourceId, ...invTexts],
        invAmounts
      );
    });
  }, [report, debtorModalSearch]);

  const filteredCreditDebtorsSum = useMemo(
    () => filteredCreditDebtors.reduce((acc, d) => acc + (d.creditRemainingRial || 0), 0),
    [filteredCreditDebtors]
  );

  const filteredCheckRecords = useMemo(() => {
    const recs = checkDrilldown?.records || [];
    if (!checkModalSearch.trim()) return recs;
    return recs.filter((rec) =>
      matchesSepidarSearchQuery(
        checkModalSearch,
        [rec.label, rec.docNumber, rec.sourceId, rec.reason],
        [rec.expectedRial, rec.actualRial, rec.diffRial]
      )
    );
  }, [checkDrilldown, checkModalSearch]);

  const filteredCashHistory = useMemo(() => {
    const hist = historyModalCash?.history || [];
    if (!historyModalSearch.trim()) return hist;
    return hist.filter((h) =>
      matchesSepidarSearchQuery(
        historyModalSearch,
        [h.updatedByName, h.updatedBy, h.notes, fmtDateTimeFa(h.updatedAt)],
        [h.handedOverRial, h.actualCountRial]
      )
    );
  }, [historyModalCash, historyModalSearch]);

  useEffect(() => {
    setSelectedBranchId(branchId);
    setSelectedCashId('all');
  }, [branchId]);

  useEffect(() => {
    const dual = formatSyncStartDateDualFa(selectedDate);
    if (dual?.jalali) setJalaliInput(dual.jalali);
  }, [selectedDate]);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchSepidarDailyDashboard({
        branchId: selectedBranchId,
        date: selectedDate,
        cashId: selectedCashId,
      });
      setReport(res.report);
    } catch (err: any) {
      const msg = err?.message || 'خطا در دریافت داشبورد روزانه فروش و صندوق';
      setErrorMsg(msg);
      onNotify(msg, 'error');
    } finally {
      setLoading(false);
    }
  }, [selectedBranchId, selectedDate, selectedCashId, onNotify]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  const handleApplyJalaliDate = () => {
    try {
      const iso = normalizeSyncStartDate(jalaliInput);
      if (!iso) {
        setSelectedDate(getTodayIsoTehranClient());
        return;
      }
      setSelectedDate(iso);
    } catch (err: any) {
      onNotify(err?.message || 'فرمت تاریخ نامعتبر است (مثال: 1405/01/15)', 'error');
    }
  };

  const openEntryModal = (box: SepidarDailyCashBoxLedger) => {
    setEntryModalCash(box);
    setEntryHandedOver(String(box.handedOverRial || 0));
    setEntryActualCount(box.actualCountRial !== null ? String(box.actualCountRial) : '');
    setEntryNotes(box.notes || '');
  };

  const handleSaveDailyCashEntry = async () => {
    if (!entryModalCash || !report) return;
    const handed = Number(String(entryHandedOver).replace(/,/g, '').trim() || '0');
    if (!Number.isFinite(handed) || handed < 0) {
      onNotify('مبلغ تحویل‌شده باید عدد غیرمنفی (به ریال) باشد.', 'error');
      return;
    }
    const actualStr = String(entryActualCount).replace(/,/g, '').trim();
    const actual = actualStr === '' ? null : Number(actualStr);
    if (actual !== null && (!Number.isFinite(actual) || actual < 0)) {
      onNotify('مبلغ شمارش واقعی پایان روز نامعتبر است.', 'error');
      return;
    }

    setSavingEntry(true);
    try {
      const res = await saveSepidarDailyCashEntryApi({
        branchId: selectedBranchId,
        cashSourceId: entryModalCash.cashSourceId,
        entryDate: report.date,
        handedOverRial: Math.round(handed),
        actualCountRial: actual === null ? null : Math.round(actual),
        notes: entryNotes,
        filterCashId: selectedCashId,
      });
      setReport(res.report);
      setEntryModalCash(null);
      onNotify(`شمارش و تحویل روزانه «${entryModalCash.cashTitle}» با موفقیت ثبت شد.`);
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره شمارش صندوق', 'error');
    } finally {
      setSavingEntry(false);
    }
  };

  const openOpeningBalanceModal = (preferredCashId?: string) => {
    const list = report?.availableCashes || [];
    const targetId = preferredCashId || (selectedCashId !== 'all' ? selectedCashId : list[0]?.cashSourceId || 'default');
    const found = list.find((c) => c.cashSourceId === targetId);
    setOpeningCashId(targetId);
    setOpeningCashTitle(found?.title || (targetId === 'default' ? 'صندوق اصلی' : `صندوق #${targetId}`));
    setOpeningBalanceInput(String(found?.openingBalanceRial ?? 0));
    setOpeningDateInput(found?.openingBalanceDate || report?.date || selectedDate);
    setOpeningNotesInput('');
    setOpeningModalOpen(true);
  };

  const handleOpeningCashSelectionChange = (newCashId: string) => {
    setOpeningCashId(newCashId);
    const found = (report?.availableCashes || []).find((c) => c.cashSourceId === newCashId);
    setOpeningCashTitle(found?.title || `صندوق #${newCashId}`);
    setOpeningBalanceInput(String(found?.openingBalanceRial ?? 0));
    setOpeningDateInput(found?.openingBalanceDate || report?.date || selectedDate);
  };

  const handleSaveOpeningSetting = async () => {
    if (!openingCashId.trim()) {
      onNotify('شناسه صندوق را انتخاب کنید.', 'error');
      return;
    }
    const amount = Number(String(openingBalanceInput).replace(/,/g, '').trim() || '0');
    if (!Number.isFinite(amount)) {
      onNotify('مبلغ موجودی اول دوره نامعتبر است.', 'error');
      return;
    }
    let normalizedDate: string | null = null;
    try {
      normalizedDate = normalizeSyncStartDate(openingDateInput);
    } catch (err: any) {
      onNotify(err?.message || 'تاریخ شروع موجودی اول دوره نامعتبر است.', 'error');
      return;
    }
    if (!normalizedDate) {
      onNotify('تاریخ شروع موجودی اول دوره الزامی است.', 'error');
      return;
    }

    setSavingOpening(true);
    try {
      await saveSepidarCashBoxSettingApi({
        branchId: selectedBranchId,
        cashSourceId: openingCashId.trim(),
        cashTitle: openingCashTitle.trim() || undefined,
        openingBalanceRial: Math.round(amount),
        openingBalanceDate: normalizedDate,
        notes: openingNotesInput.trim(),
      });
      setOpeningModalOpen(false);
      onNotify(`موجودی اول دوره «${openingCashTitle || openingCashId}» ذخیره شد و مانده روزانه بروزرسانی می‌شود.`);
      await loadDashboard();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در ذخیره موجودی اول دوره صندوق', 'error');
    } finally {
      setSavingOpening(false);
    }
  };

  const handleExportExcel = async () => {
    if (!report) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    const summaryRows = [
      { بخش: 'اطلاعات روز', شاخص: 'شعبه', مقدار: report.branchName, واحد: '' },
      { بخش: 'اطلاعات روز', شاخص: 'صندوق انتخاب‌شده', مقدار: report.selectedCashTitle, واحد: '' },
      { بخش: 'اطلاعات روز', شاخص: 'تاریخ شمسی / میلادی', مقدار: `${report.jalaliDate} (${report.date})`, واحد: '' },
      { بخش: 'اطلاعات روز', شاخص: 'وضعیت کلی روز', مقدار: overallStatusMeta(report.overallStatus).label, واحد: '' },
      { بخش: 'اطلاعات روز', شاخص: 'آخرین دریافت موفق سرویس', مقدار: fmtDateTimeFa(report.syncStatus.lastSuccessfulSyncAt), واحد: '' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد فاکتورهای فروش تاییدشده', مقدار: report.salesSummary.confirmedInvoiceCount, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تخفیف', مقدار: report.salesSummary.discountRial, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'فروش خالص', مقدار: report.salesSummary.netSalesRial, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'فروش نقدی', مقدار: report.salesSummary.cashSalesRial ?? Math.max(0, report.salesSummary.netSalesRial - report.salesSummary.creditSalesRial), واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد مرجوعی‌ها', مقدار: report.salesSummary.returnsCount, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'مبلغ مرجوعی‌ها', مقدار: report.salesSummary.returnsRial, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد فاکتورهای باطل‌شده', مقدار: report.salesSummary.cancelledCount, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'مبلغ فاکتورهای باطل‌شده', مقدار: report.salesSummary.cancelledRial, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد فاکتورهای تعلیقی (State 2)', مقدار: report.salesSummary.suspendedCount ?? 0, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'مبلغ فاکتورهای تعلیقی (State 2)', مقدار: report.salesSummary.suspendedRial ?? 0, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد فاکتورهای فروش اعتباری روز', مقدار: report.salesSummary.creditSalesCount, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'مبلغ فروش اعتباری ایجادشده در روز', مقدار: report.salesSummary.creditSalesRial, واحد: 'ریال' },
      { بخش: 'خلاصه فروش روز', شاخص: 'تعداد فاکتورهای تسویه‌نشده', مقدار: report.salesSummary.unsettledInvoiceCount, واحد: 'فقره' },
      { بخش: 'خلاصه فروش روز', شاخص: 'اسناد نیازمند بررسی / نگاشت‌نشده (خارج از فروش قطعی)', مقدار: report.salesSummary.unmappedOrNeedsReviewCount, واحد: 'فقره' },
      { بخش: 'خلاصه دریافت وجه (جدا از فروش)', شاخص: 'دریافت نقدی', مقدار: report.receiptsSummary.cashRial, واحد: 'ریال' },
      { بخش: 'خلاصه دریافت وجه (جدا از فروش)', شاخص: 'دریافت کارت‌خوان (کل)', مقدار: report.receiptsSummary.posTotalRial, واحد: 'ریال' },
      ...report.receiptsSummary.posByDevice.map((d) => ({
        بخش: 'تفکیک کارت‌خوان',
        شاخص: `${d.title}${d.terminalNumber ? ` (${d.terminalNumber})` : ''}`,
        مقدار: d.amountRial,
        واحد: `ریال (${d.receiptCount} سند)`,
      })),
      { بخش: 'خلاصه دریافت وجه (جدا از فروش)', شاخص: 'حواله یا واریز بانکی', مقدار: report.receiptsSummary.bankTransferRial, واحد: 'ریال' },
      { بخش: 'خلاصه دریافت وجه (جدا از فروش)', شاخص: 'سایر روش‌های شناسایی‌شده', مقدار: report.receiptsSummary.otherIdentifiedRial, واحد: 'ریال' },
      { بخش: 'خلاصه دریافت وجه (جدا از فروش)', شاخص: 'دریافت‌های بدون فاکتور مرتبط یا نیازمند بررسی', مقدار: report.receiptsSummary.unlinkedOrNeedsReviewRial, واحد: 'ریال' },
    ];
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'خلاصه روز');

    const cashRows = report.cashBoxes.map((b) => ({
      'شناسه صندوق': b.cashSourceId,
      'عنوان صندوق': b.cashTitle,
      'موجودی اول روز (ریال)': b.openingBalanceRial,
      'منبع موجودی اول روز': b.openingSourceNote,
      'دریافت نقدی روز (ریال)': b.cashReceiptsRial,
      'پرداخت نقدی روز (ریال)': b.cashPaymentsRial,
      'مبلغ تحویل‌شده به صندوق‌دار/مدیر (ریال)': b.handedOverRial,
      'مانده محاسباتی پایان روز (ریال)': b.computedClosingRial,
      'شمارش واقعی پایان روز (ریال)': b.actualCountRial ?? '',
      'اختلاف شمارش با مانده محاسباتی (ریال)': b.countVarianceRial ?? '',
      'ثبت‌کننده': b.updatedByName || b.updatedBy || '',
      'زمان ثبت': fmtDateTimeFa(b.updatedAt),
      'توضیحات': b.notes || '',
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(cashRows), 'صندوق‌های نقدی');

    const checkRows = report.controlChecks.map((c) => ({
      'عنوان کنترل': c.title,
      'وضعیت': checkStatusMeta(c.status).label,
      'تعداد موارد': c.discrepancyCount,
      'مبلغ اختلاف (ریال)': c.discrepancyAmountRial ?? '',
      'خلاصه': c.summary,
      'علت احتمالی': c.probableCause,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(checkRows), 'کنترل و مغایرت‌ها');

    const debtorRows = report.salesSummary.creditDebtors.map((d) => ({
      'شناسه طرف‌حساب': d.partySourceId,
      'نام بدهکار': d.partyName,
      'تلفن': d.partyPhone || '',
      'تعداد فاکتور': d.invoiceCount,
      'جمع خالص فاکتورها (ریال)': d.totalNetRial,
      'مبلغ فروش اعتباری / مانده (ریال)': d.creditRemainingRial,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(debtorRows), 'بدهکاران اعتباری روز');

    const safeDate = report.jalaliDate.replace(/\//g, '-');
    XLSX.writeFile(wb, `sepidar-daily-dashboard-${report.branchId}-${safeDate}.xlsx`);
    onNotify('فایل اکسل داشبورد روزانه فروش و صندوق ذخیره شد.');
  };

  const handleExportCsv = () => {
    if (!report) return;
    const esc = (v: unknown) => {
      const s = String(v ?? '').replace(/"/g, '""');
      return `"${s}"`;
    };
    const lines: string[] = [];
    lines.push([esc('بخش'), esc('عنوان'), esc('مقدار / وضعیت'), esc('توضیح / مبلغ (ریال)')].join(','));
    lines.push([esc('وضعیت روز'), esc('شعبه و تاریخ'), esc(`${report.branchName} - ${report.jalaliDate}`), esc(overallStatusMeta(report.overallStatus).label)].join(','));
    lines.push([esc('فروش روز'), esc('تعداد فاکتورهای فروش تاییدشده'), esc(report.salesSummary.confirmedInvoiceCount), esc('')].join(','));
    lines.push([esc('فروش روز'), esc('تخفیف'), esc(report.salesSummary.discountRial), esc('ریال')].join(','));
    lines.push([esc('فروش روز'), esc('فروش خالص'), esc(report.salesSummary.netSalesRial), esc('ریال')].join(','));
    lines.push([esc('فروش روز'), esc('فروش نقدی'), esc(report.salesSummary.cashSalesRial ?? Math.max(0, report.salesSummary.netSalesRial - report.salesSummary.creditSalesRial)), esc('ریال')].join(','));
    lines.push([esc('فروش روز'), esc('مرجوعی‌ها'), esc(report.salesSummary.returnsCount), esc(report.salesSummary.returnsRial)].join(','));
    lines.push([esc('فروش روز'), esc('فاکتورهای باطل‌شده'), esc(report.salesSummary.cancelledCount), esc(report.salesSummary.cancelledRial)].join(','));
    lines.push([esc('فروش روز'), esc('فاکتورهای تعلیقی (State 2)'), esc(report.salesSummary.suspendedCount ?? 0), esc(report.salesSummary.suspendedRial ?? 0)].join(','));
    lines.push([esc('فروش روز'), esc('فروش اعتباری روز'), esc(report.salesSummary.creditSalesCount), esc(report.salesSummary.creditSalesRial)].join(','));
    lines.push([esc('فروش روز'), esc('فاکتورهای تسویه‌نشده'), esc(report.salesSummary.unsettledInvoiceCount), esc(report.salesSummary.unsettledRemainingRial)].join(','));
    lines.push([esc('دریافت وجه روز'), esc('نقدی'), esc(report.receiptsSummary.cashCount), esc(report.receiptsSummary.cashRial)].join(','));
    lines.push([esc('دریافت وجه روز'), esc('کارت‌خوان (کل)'), esc(report.receiptsSummary.posTotalCount), esc(report.receiptsSummary.posTotalRial)].join(','));
    for (const dev of report.receiptsSummary.posByDevice) {
      lines.push([esc('کارت‌خوان به تفکیک دستگاه'), esc(dev.title), esc(dev.receiptCount), esc(dev.amountRial)].join(','));
    }
    lines.push([esc('دریافت وجه روز'), esc('حواله یا واریز بانکی'), esc(report.receiptsSummary.bankTransferCount), esc(report.receiptsSummary.bankTransferRial)].join(','));
    lines.push([esc('دریافت وجه روز'), esc('سایر روش‌های شناسایی‌شده'), esc(report.receiptsSummary.otherIdentifiedCount), esc(report.receiptsSummary.otherIdentifiedRial)].join(','));
    lines.push([esc('دریافت وجه روز'), esc('دریافت‌های بدون فاکتور یا نیازمند بررسی'), esc(report.receiptsSummary.unlinkedOrNeedsReviewCount), esc(report.receiptsSummary.unlinkedOrNeedsReviewRial)].join(','));
    for (const b of report.cashBoxes) {
      lines.push([
        esc('صندوق نقدی'),
        esc(b.cashTitle),
        esc(`مانده محاسباتی: ${b.computedClosingRial} | شمارش واقعی: ${b.actualCountRial ?? 'ثبت نشده'}`),
        esc(`اختلاف: ${b.countVarianceRial ?? '—'}`),
      ].join(','));
    }
    for (const c of report.controlChecks) {
      lines.push([
        esc('کنترل و مغایرت'),
        esc(c.title),
        esc(checkStatusMeta(c.status).label),
        esc(`${c.summary}${c.discrepancyAmountRial ? ` (${c.discrepancyAmountRial} ریال)` : ''}`),
      ].join(','));
    }

    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const safeDate = report.jalaliDate.replace(/\//g, '-');
    a.download = `sepidar-daily-dashboard-${report.branchId}-${safeDate}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify('فایل CSV داشبورد روزانه ذخیره شد.');
  };

  const healthMeta = report ? overallStatusMeta(report.overallStatus) : null;

  return (
    <div className="space-y-5">
      {/* Filter & Export Toolbar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Branch Filter */}
            <div className="flex items-center gap-1.5">
              <Building2 className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
              <select
                value={selectedBranchId}
                onChange={(e) => {
                  setSelectedBranchId(e.target.value);
                  setSelectedCashId('all');
                }}
                aria-label="انتخاب شعبه"
                className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                {accessibleBranches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>

            {/* Cash Box Filter */}
            <div className="flex items-center gap-1.5">
              <Wallet className="w-4 h-4 text-slate-400 dark:text-slate-500 shrink-0" />
              <select
                value={selectedCashId}
                onChange={(e) => setSelectedCashId(e.target.value)}
                aria-label="انتخاب صندوق"
                className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                <option value="all">همه صندوق‌ها</option>
                {(report?.availableCashes || []).map((c) => (
                  <option key={c.cashSourceId} value={c.cashSourceId}>
                    {c.title}
                  </option>
                ))}
              </select>
            </div>

            {/* Date Controls: Prev / Today / Next + Jalali + Native Date Picker */}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setSelectedDate((d) => shiftIsoDate(d, -1))}
                title="روز قبل"
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                روز قبل
              </button>

              <div className="flex items-center gap-1 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 px-2 h-9">
                <Calendar className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
                <input
                  type="text"
                  dir="ltr"
                  value={jalaliInput}
                  onChange={(e) => setJalaliInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleApplyJalaliDate();
                  }}
                  placeholder="1405/01/15"
                  aria-label="تاریخ شمسی"
                  className="w-24 bg-transparent text-xs font-mono font-bold text-slate-800 dark:text-slate-100 text-center focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleApplyJalaliDate}
                  className="px-2 py-0.5 rounded-lg bg-slate-200/80 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  اعمال
                </button>
              </div>

              <input
                type="date"
                dir="ltr"
                value={selectedDate}
                onChange={(e) => {
                  if (e.target.value) setSelectedDate(e.target.value);
                }}
                aria-label="انتخاب تاریخ میلادی"
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-slate-700 dark:text-slate-200"
              />

              <button
                type="button"
                onClick={() => setSelectedDate(getTodayIsoTehranClient())}
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
              >
                امروز
              </button>

              <button
                type="button"
                onClick={() => setSelectedDate((d) => shiftIsoDate(d, 1))}
                title="روز بعد"
                className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                روز بعد
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ErpButton
              size="sm"
              variant="secondary"
              icon={<Settings2 className="w-3.5 h-3.5" />}
              onClick={() => openOpeningBalanceModal()}
              disabled={!report}
            >
              موجودی اول دوره صندوق
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              icon={<FileSpreadsheet className="w-3.5 h-3.5" />}
              onClick={handleExportExcel}
              disabled={!report}
            >
              خروجی اکسل
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              icon={<Download className="w-3.5 h-3.5" />}
              onClick={handleExportCsv}
              disabled={!report}
            >
              خروجی CSV
            </ErpButton>
            <ErpButton
              size="sm"
              variant="secondary"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={loadDashboard}
              disabled={loading}
            >
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        <div className="text-[11px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 border-t border-slate-100 dark:border-slate-800/80">
          <ShieldCheck className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 shrink-0" />
          <span>نمای فقط‌خواندنی از داده‌های دریافت‌شده صندوق (staging)</span>
          <span aria-hidden="true">·</span>
          <span>بدون تغییر در ماژول‌های عملیاتی ERP</span>
          <span aria-hidden="true">·</span>
          <span>تمامی مبالغ به ریال</span>
        </div>
      </div>

      {/* Loading / Error States */}
      {loading && !report && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-2">
          <RefreshCw className="w-6 h-6 animate-spin text-slate-400 mx-auto" />
          <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
            در حال محاسبه داشبورد روزانه فروش و صندوق...
          </p>
        </div>
      )}

      {errorMsg && !report && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-500/30 bg-rose-50/70 dark:bg-rose-950/30 p-5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs font-bold text-rose-700 dark:text-rose-300">
            <XCircle className="w-5 h-5 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <ErpButton size="sm" variant="secondary" onClick={loadDashboard}>
            تلاش مجدد
          </ErpButton>
        </div>
      )}

      {report && healthMeta && (
        <>
          {/* 1. DAY OVERALL STATUS BANNER */}
          <section className={`rounded-2xl border p-4 sm:p-5 space-y-3 ${healthMeta.containerClass}`}>
            <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="mt-0.5">{healthMeta.icon}</div>
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100">
                      وضعیت روز {report.jalaliDate}
                    </h3>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg border text-xs font-black ${healthMeta.badgeClass}`}
                    >
                      {healthMeta.label}
                    </span>
                  </div>
                  <p className="text-xs text-slate-700 dark:text-slate-300 leading-5">
                    {healthMeta.description}
                  </p>
                </div>
              </div>

              <div className="text-xs text-slate-700 dark:text-slate-300 flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  شعبه: <strong className="font-black text-slate-900 dark:text-slate-100">{report.branchName}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  صندوق: <strong className="font-black text-slate-900 dark:text-slate-100">{report.selectedCashTitle}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
                  آخرین دریافت موفق:{' '}
                  <strong className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {fmtDateTimeFa(report.syncStatus.lastSuccessfulSyncAt)}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  سرویس آنلاین:{' '}
                  <strong className="font-mono font-bold text-slate-900 dark:text-slate-100">
                    {fmtCount(report.syncStatus.onlineAgentsCount)}/{fmtCount(report.syncStatus.totalAgentsCount)}
                  </strong>
                </span>
              </div>
            </div>

            {(!report.syncStatus.isDataFresh || report.overallStatusReasons.length > 0) && (
              <div className="pt-2.5 border-t border-slate-900/10 dark:border-white/10 space-y-1.5">
                {!report.syncStatus.isDataFresh && report.syncStatus.freshnessReason && (
                  <div className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                    <span>
                      هشدار به‌روزرسانی دریافت داده: {report.syncStatus.freshnessReason} (آخرین دریافت موفق:{' '}
                      {fmtDateTimeFa(report.syncStatus.lastSuccessfulSyncAt)})
                    </span>
                  </div>
                )}
                {report.overallStatusReasons.length > 0 && (
                  <ul className="text-xs text-slate-700 dark:text-slate-300 space-y-1 pr-5 list-disc">
                    {report.overallStatusReasons.map((reason, idx) => (
                      <li key={idx}>{reason}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </section>

          {/* 2. DAILY SALES SUMMARY */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  خلاصه فروش روز
                </h3>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  (برای مشاهده فاکتورهای زیربنایی روی هر کارت کلیک کنید)
                </span>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                فروش عادی، مرجوعی، ابطال و تعلیقی به‌صورت جداگانه نمایش داده می‌شوند
              </span>
            </div>

            {/* Primary Sales Figures: Count, Discount, Net Sales, Cash Sales */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فاکتورهای فروش تاییدشده روز',
                    subtitle: `${fmtCount(report.salesSummary.confirmedInvoiceCount)} فاکتور · تاریخ ${report.jalaliDate}`,
                    docs: report.salesSummary.confirmedInvoices,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>تعداد فاکتورهای فروش</span>
                  <Eye className="w-3.5 h-3.5 opacity-60" />
                </div>
                <div className="mt-2 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtCount(report.salesSummary.confirmedInvoiceCount)} <span className="text-xs font-sans font-bold text-slate-500">فقره</span>
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  فروش عادی تاییدشده
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'تخفیفات فاکتورهای فروش روز',
                    subtitle: `جمع تخفیف (عادی + وفاداری): ${fmtRial(report.salesSummary.discountRial)}`,
                    docs: report.salesSummary.confirmedInvoices.filter((d) => (d.discountRial || 0) > 0),
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>تخفیف</span>
                  <Eye className="w-3.5 h-3.5 opacity-60" />
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.salesSummary.discountRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مجموع تخفیف فاکتورها
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فروش خالص روز (فاکتورهای تاییدشده)',
                    subtitle: `جمع خالص: ${fmtRial(report.salesSummary.netSalesRial)}`,
                    docs: report.salesSummary.confirmedInvoices,
                  })
                }
                className="text-right rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-100/70 dark:bg-slate-800/70 hover:border-slate-500 dark:hover:border-slate-500 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-700 dark:text-slate-200">
                  <span>فروش خالص</span>
                  <Eye className="w-3.5 h-3.5 opacity-70" />
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-950 dark:text-white">
                  {fmtRial(report.salesSummary.netSalesRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-300">
                  بدون کسر مرجوعی و ابطال
                </div>
              </button>

              {(() => {
                const cashSalesRial =
                  report.salesSummary.cashSalesRial ??
                  Math.max(0, report.salesSummary.netSalesRial - report.salesSummary.creditSalesRial);
                const cashSalesCount =
                  report.salesSummary.cashSalesCount ??
                  report.salesSummary.confirmedInvoices.filter((d) => Math.max(0, (d.amountRial || 0) - (d.remainingRial || 0)) > 0).length;
                const cashSalesDocs =
                  report.salesSummary.cashSalesInvoices ??
                  report.salesSummary.confirmedInvoices.filter((d) => Math.max(0, (d.amountRial || 0) - (d.remainingRial || 0)) > 0);
                return (
                  <button
                    type="button"
                    onClick={() =>
                      setDocDrilldown({
                        title: 'فروش نقدی روز (بخش تسویه‌شده فاکتورهای فروش)',
                        subtitle: `${fmtCount(cashSalesCount)} فاکتور · جمع ${fmtRial(cashSalesRial)}`,
                        docs: cashSalesDocs,
                      })
                    }
                    className="text-right rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50/50 dark:bg-emerald-950/20 hover:border-emerald-400 dark:hover:border-emerald-500/60 p-3.5 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-[11px] font-bold text-emerald-800 dark:text-emerald-300">
                      <span>فروش نقدی</span>
                      <span className="font-mono">{fmtCount(cashSalesCount)} فقره</span>
                    </div>
                    <div className="mt-2 text-base font-black font-mono tabular-nums text-emerald-900 dark:text-emerald-100">
                      {fmtRial(cashSalesRial)}
                    </div>
                    <div className="mt-1 text-[11px] text-emerald-700 dark:text-emerald-300">
                      فروش خالص منهای فروش اعتباری
                    </div>
                  </button>
                );
              })()}
            </div>

            {/* Secondary Sales Cards: Returns, Cancelled, Suspended (State=2), Credit Sales */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فاکتورهای مرجوعی روز (جدا از فروش عادی)',
                    subtitle: `${fmtCount(report.salesSummary.returnsCount)} فقره · جمع ${fmtRial(report.salesSummary.returnsRial)}`,
                    docs: report.salesSummary.returnInvoices,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>مرجوعی‌ها (جداگانه)</span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {fmtCount(report.salesSummary.returnsCount)} فقره
                  </span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-amber-700 dark:text-amber-300">
                  {fmtRial(report.salesSummary.returnsRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده جزئیات مرجوعی‌ها
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فاکتورهای باطل‌شده روز (جدا از فروش عادی)',
                    subtitle: `${fmtCount(report.salesSummary.cancelledCount)} فقره · جمع ${fmtRial(report.salesSummary.cancelledRial)}`,
                    docs: report.salesSummary.cancelledInvoices,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>فاکتورهای باطل‌شده (جداگانه)</span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {fmtCount(report.salesSummary.cancelledCount)} فقره
                  </span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-rose-700 dark:text-rose-300">
                  {fmtRial(report.salesSummary.cancelledRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده جزئیات ابطال‌ها
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فاکتورهای تعلیقی روز (State = 2)',
                    subtitle: `${fmtCount(report.salesSummary.suspendedCount ?? 0)} فقره · جمع ${fmtRial(report.salesSummary.suspendedRial ?? 0)}`,
                    docs: report.salesSummary.suspendedInvoices || [],
                  })
                }
                className="text-right rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/40 dark:bg-amber-950/15 hover:border-amber-400 dark:hover:border-amber-500/60 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  <span>فاکتورهای تعلیقی</span>
                  <span className="font-mono text-amber-700 dark:text-amber-300">
                    {fmtCount(report.salesSummary.suspendedCount ?? 0)} فقره
                  </span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-amber-900 dark:text-amber-200">
                  {fmtRial(report.salesSummary.suspendedRial ?? 0)}
                </div>
                <div className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">
                  فاکتورهای فروش با وضعیت State 2
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setExpandedDebtorId(null);
                  setDebtorsModalOpen(true);
                }}
                className="text-right rounded-xl border border-sky-200 dark:border-sky-500/30 bg-sky-50/50 dark:bg-sky-950/20 hover:border-sky-400 dark:hover:border-sky-500/60 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-sky-800 dark:text-sky-300">
                  <span className="inline-flex items-center gap-1">
                    <Users className="w-3.5 h-3.5" />
                    فروش اعتباری ایجادشده در روز
                  </span>
                  <span className="font-mono">{fmtCount(report.salesSummary.creditDebtors.length)} بدهکار</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-sky-900 dark:text-sky-100">
                  {fmtRial(report.salesSummary.creditSalesRial)}
                </div>
                <div className="mt-1 text-[11px] font-bold text-sky-700 dark:text-sky-300">
                  {fmtCount(report.salesSummary.creditSalesCount)} فاکتور · مشاهده جزئیات بدهکاران
                </div>
              </button>
            </div>

            {/* Tertiary Row: Unsettled Invoices, Cash Receipts, Bank Transfers */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'فاکتورهای تسویه‌نشده روز',
                    subtitle: `${fmtCount(report.salesSummary.unsettledInvoiceCount)} فاکتور · جمع مانده ${fmtRial(report.salesSummary.unsettledRemainingRial)}`,
                    docs: report.salesSummary.unsettledInvoices,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>تعداد فاکتورهای تسویه‌نشده</span>
                  <Eye className="w-3.5 h-3.5 opacity-60" />
                </div>
                <div className="mt-2 text-lg font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtCount(report.salesSummary.unsettledInvoiceCount)}{' '}
                  <span className="text-xs font-sans font-bold text-slate-500">فقره</span>
                </div>
                <div className="mt-1 text-[11px] font-mono text-slate-500 dark:text-slate-400">
                  مانده: {fmtRial(report.salesSummary.unsettledRemainingRial)}
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'اسناد دریافت نقدی روز',
                    subtitle: `${fmtCount(report.receiptsSummary.cashCount)} سند · جمع ${fmtRial(report.receiptsSummary.cashRial)}`,
                    docs: report.receiptsSummary.cashDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Banknote className="w-3.5 h-3.5" />
                    دریافت نقدی
                  </span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {fmtCount(report.receiptsSummary.cashCount)} سند
                  </span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.cashRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده اسناد دریافت نقدی روز
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'اسناد حواله به حساب (واریز بانکی) روز',
                    subtitle: `${fmtCount(report.receiptsSummary.bankTransferCount)} سند · جمع ${fmtRial(report.receiptsSummary.bankTransferRial)}`,
                    docs: report.receiptsSummary.bankDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-950/40 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Landmark className="w-3.5 h-3.5" />
                    حواله به حساب
                  </span>
                  <span className="font-mono text-slate-700 dark:text-slate-300">
                    {fmtCount(report.receiptsSummary.bankTransferCount)} سند
                  </span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.bankTransferRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده اسناد حواله و واریز بانکی
                </div>
              </button>
            </div>

            {/* Unmapped Status Warning Strip */}
            {report.salesSummary.unmappedOrNeedsReviewCount > 0 && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/25 p-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs text-amber-900 dark:text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-black">
                      {fmtCount(report.salesSummary.unmappedOrNeedsReviewCount)} فاکتور با وضعیت نگاشت‌نشده یا نیازمند بررسی
                    </strong>{' '}
                    (به مبلغ{' '}
                    <span className="font-mono font-bold">
                      {fmtRial(report.salesSummary.unmappedOrNeedsReviewRial)}
                    </span>
                    ) در مبلغ قطعی فروش روز لحاظ نشده است.
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <ErpButton
                    size="sm"
                    variant="secondary"
                    icon={<Eye className="w-3.5 h-3.5" />}
                    onClick={() =>
                      setDocDrilldown({
                        title: 'فاکتورهای با وضعیت نامشخص یا نیازمند بررسی',
                        subtitle: 'این اسناد تا زمان نگاشت و تأیید کد وضعیت، در فروش قطعی روز محاسبه نمی‌شوند.',
                        docs: report.salesSummary.unmappedInvoices,
                      })
                    }
                  >
                    مشاهده اسناد
                  </ErpButton>
                  {onJumpToTab && (
                    <ErpButton
                      size="sm"
                      variant="secondary"
                      onClick={() => onJumpToTab('master_reconcile')}
                    >
                      تنظیم نگاشت وضعیت‌ها
                    </ErpButton>
                  )}
                </div>
              </div>
            )}
          </section>

          {/* 3. DAILY RECEIPTS SUMMARY (STRICTLY SEPARATE FROM SALES) */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Banknote className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  خلاصه دریافت وجه روز
                </h3>
                <span className="text-xs font-mono font-bold text-slate-600 dark:text-slate-300">
                  · جمع دریافت‌های تاییدشده: {fmtRial(report.receiptsSummary.totalConfirmedReceiptsRial)} ({fmtCount(report.receiptsSummary.totalConfirmedReceiptsCount)} سند)
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3.5 py-2.5 flex items-start gap-2 text-xs text-slate-600 dark:text-slate-300">
              <Info className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0 mt-0.5" />
              <span>
                فروش فاکتورها و دریافت وجه دو رویداد مالی مستقل هستند و با هم جمع نمی‌شوند؛ بخشی از دریافت روز ممکن است بابت فاکتورهای روزهای قبل باشد و بخشی از فروش امروز به‌صورت اعتباری ثبت شده باشد.
              </span>
            </div>

            {/* Receipt Channel Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'اسناد دریافت نقدی روز',
                    subtitle: `${fmtCount(report.receiptsSummary.cashCount)} سند · جمع ${fmtRial(report.receiptsSummary.cashRial)}`,
                    docs: report.receiptsSummary.cashDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Banknote className="w-3.5 h-3.5" />
                    نقدی
                  </span>
                  <span className="font-mono">{fmtCount(report.receiptsSummary.cashCount)} سند</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.cashRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده دریافت‌های نقدی
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'اسناد دریافت کارت‌خوان روز (کل دستگاه‌ها)',
                    subtitle: `${fmtCount(report.receiptsSummary.posTotalCount)} سند · جمع ${fmtRial(report.receiptsSummary.posTotalRial)}`,
                    docs: report.receiptsSummary.posDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <CreditCard className="w-3.5 h-3.5" />
                    کارت‌خوان (کل)
                  </span>
                  <span className="font-mono">{fmtCount(report.receiptsSummary.posTotalCount)} سند</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.posTotalRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  {fmtCount(report.receiptsSummary.posByDevice.length)} دستگاه فعال در این روز
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'اسناد حواله و واریز بانکی روز',
                    subtitle: `${fmtCount(report.receiptsSummary.bankTransferCount)} سند · جمع ${fmtRial(report.receiptsSummary.bankTransferRial)}`,
                    docs: report.receiptsSummary.bankDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span className="inline-flex items-center gap-1">
                    <Landmark className="w-3.5 h-3.5" />
                    حواله یا واریز بانکی
                  </span>
                  <span className="font-mono">{fmtCount(report.receiptsSummary.bankTransferCount)} سند</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.bankTransferRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  مشاهده واریزهای بانکی
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'سایر روش‌های دریافت شناسایی‌شده',
                    subtitle: `${fmtCount(report.receiptsSummary.otherIdentifiedCount)} سند · جمع ${fmtRial(report.receiptsSummary.otherIdentifiedRial)}`,
                    docs: report.receiptsSummary.otherDocs,
                  })
                }
                className="text-right rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400 dark:hover:border-slate-600 p-3.5 transition-colors cursor-pointer"
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 dark:text-slate-400">
                  <span>سایر روش‌های شناسایی‌شده</span>
                  <span className="font-mono">{fmtCount(report.receiptsSummary.otherIdentifiedCount)} سند</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.otherIdentifiedRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  تخفیف نقدی / سایر اسناد
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  setDocDrilldown({
                    title: 'دریافت‌های بدون فاکتور مرتبط یا نیازمند بررسی',
                    subtitle: `${fmtCount(report.receiptsSummary.unlinkedOrNeedsReviewCount)} سند · جمع ${fmtRial(report.receiptsSummary.unlinkedOrNeedsReviewRial)}`,
                    docs: report.receiptsSummary.unlinkedOrNeedsReviewDocs,
                  })
                }
                className={`text-right rounded-xl border p-3.5 transition-colors cursor-pointer ${
                  report.receiptsSummary.unlinkedOrNeedsReviewCount > 0
                    ? 'border-amber-200 dark:border-amber-500/30 bg-amber-50/50 dark:bg-amber-950/20 hover:border-amber-400'
                    : 'border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60 hover:border-slate-400'
                }`}
              >
                <div className="flex items-center justify-between text-[11px] font-bold text-amber-800 dark:text-amber-300">
                  <span>بدون فاکتور / نیازمند بررسی</span>
                  <span className="font-mono">{fmtCount(report.receiptsSummary.unlinkedOrNeedsReviewCount)} سند</span>
                </div>
                <div className="mt-2 text-base font-black font-mono tabular-nums text-slate-900 dark:text-slate-100">
                  {fmtRial(report.receiptsSummary.unlinkedOrNeedsReviewRial)}
                </div>
                <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                  دریافت‌های بدون اتصال یا نگاشت‌نشده
                </div>
              </button>
            </div>

            {/* POS Breakdown by Device */}
            <div className="space-y-2 pt-1">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-black text-slate-700 dark:text-slate-200">
                  تفکیک دریافت کارت‌خوان بر اساس دستگاه POS
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  برای مشاهده تراکنش‌های هر دستگاه کلیک کنید
                </span>
              </div>

              {report.receiptsSummary.posByDevice.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-4 text-center text-xs text-slate-500 dark:text-slate-400">
                  تراکنش کارت‌خوان تاییدشده‌ای برای این تاریخ و فیلتر ثبت نشده است.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">دستگاه کارت‌خوان</th>
                        <th className="py-2.5 px-3 font-bold">شماره پایانه / شناسه</th>
                        <th className="py-2.5 px-3 font-bold">تعداد سند</th>
                        <th className="py-2.5 px-3 font-bold">مبلغ دریافتی (ریال)</th>
                        <th className="py-2.5 px-3 font-bold text-left">جزئیات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                      {report.receiptsSummary.posByDevice.map((dev) => (
                        <tr
                          key={dev.posSourceId}
                          onClick={() =>
                            setDocDrilldown({
                              title: `دریافت‌های کارت‌خوان: ${dev.title}`,
                              subtitle: `${fmtCount(dev.receiptCount)} سند · جمع ${fmtRial(dev.amountRial)}`,
                              docs: dev.records,
                            })
                          }
                          className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition-colors"
                        >
                          <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-slate-100">
                            {dev.title}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-600 dark:text-slate-300">
                            {dev.terminalNumber || `#${dev.posSourceId}`}
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                            {fmtCount(dev.receiptCount)}
                          </td>
                          <td className="py-2.5 px-3 font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                            {fmtRial(dev.amountRial)}
                          </td>
                          <td className="py-2.5 px-3 text-left">
                            <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                              <Eye className="w-3.5 h-3.5" />
                              مشاهده
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>

          {/* 4. CASH BOX & DAILY BALANCE LEDGER */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <Wallet className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  بخش صندوق و مانده نقدی روز
                </h3>
              </div>
              <ErpButton
                size="sm"
                variant="secondary"
                icon={<Settings2 className="w-3.5 h-3.5" />}
                onClick={() => openOpeningBalanceModal()}
              >
                تنظیم موجودی اول دوره
              </ErpButton>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 px-3.5 py-2.5 text-xs text-slate-600 dark:text-slate-300 space-y-1">
              <div>
                <strong className="font-black text-slate-800 dark:text-slate-100">فرمول مانده محاسباتی:</strong>{' '}
                مانده پایان روز = موجودی اول روز + دریافت نقدی روز − پرداخت نقدی روز − مبلغ تحویل‌شده به صندوق‌دار/مدیر
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                در صورت ثبت واریز نقدی به بانک درون پرداخت‌های نقدی، آن مبلغ مجدداً از مانده صندوق کسر نمی‌شود. موجودی اول دوره توسط کاربر تنظیم و برای روزهای بعد به‌صورت خودکار از مانده محاسباتی روز قبل منتقل می‌شود.
              </div>
            </div>

            {report.cashBoxes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 dark:border-slate-800 p-8 text-center space-y-2">
                <p className="text-xs font-bold text-slate-600 dark:text-slate-300">
                  هیچ صندوق نقدی فعالی برای این فیلتر یافت نشد.
                </p>
                <ErpButton size="sm" variant="secondary" onClick={() => openOpeningBalanceModal('default')}>
                  تعریف موجودی اول دوره صندوق اصلی
                </ErpButton>
              </div>
            ) : (
              <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
                {report.cashBoxes.map((box) => {
                  const variance = box.countVarianceRial;
                  const varianceState =
                    variance === null
                      ? {
                          label: 'شمارش پایان روز ثبت نشده',
                          icon: <HelpCircle className="w-4 h-4 text-amber-600 dark:text-amber-400" />,
                          cls: 'text-amber-700 dark:text-amber-300',
                        }
                      : variance === 0
                      ? {
                          label: 'تطبیق کامل (۰ ریال)',
                          icon: <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />,
                          cls: 'text-emerald-700 dark:text-emerald-300',
                        }
                      : variance > 0
                      ? {
                          label: `اضافه‌صندوق (${fmtSignedRial(variance)})`,
                          icon: <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />,
                          cls: 'text-rose-700 dark:text-rose-300',
                        }
                      : {
                          label: `کسری صندوق (${fmtSignedRial(variance)})`,
                          icon: <XCircle className="w-4 h-4 text-rose-600 dark:text-rose-400" />,
                          cls: 'text-rose-700 dark:text-rose-300',
                        };

                  return (
                    <div
                      key={box.cashSourceId}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/40 dark:bg-slate-950/40 overflow-hidden flex flex-col"
                    >
                      <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="text-sm font-black text-slate-900 dark:text-slate-100">
                            {box.cashTitle}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            شناسه صندوق: <span className="font-mono">{box.cashSourceId}</span>
                            {box.updatedAt && (
                              <>
                                {' '}· آخرین ثبت شمارش: {box.updatedByName || box.updatedBy} ({fmtDateTimeFa(box.updatedAt)})
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <ErpButton
                            size="sm"
                            variant="primary"
                            icon={<Edit3 className="w-3.5 h-3.5" />}
                            onClick={() => openEntryModal(box)}
                          >
                            ثبت شمارش و تحویل
                          </ErpButton>
                          {box.history.length > 0 && (
                            <ErpButton
                              size="sm"
                              variant="secondary"
                              icon={<History className="w-3.5 h-3.5" />}
                              onClick={() => setHistoryModalCash(box)}
                            >
                              سابقه ({fmtCount(box.history.length)})
                            </ErpButton>
                          )}
                        </div>
                      </div>

                      <div className="p-4 space-y-2 text-xs flex-1">
                        {/* Opening Balance */}
                        <div className="flex items-start justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70">
                          <div>
                            <div className="font-bold text-slate-700 dark:text-slate-200">موجودی اول روز</div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {box.openingSourceNote}
                              {!box.hasOpeningSetting && (
                                <button
                                  type="button"
                                  onClick={() => openOpeningBalanceModal(box.cashSourceId)}
                                  className="mr-1.5 underline font-bold text-amber-700 dark:text-amber-300 cursor-pointer"
                                >
                                  تنظیم موجودی اول دوره
                                </button>
                              )}
                            </div>
                          </div>
                          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {fmtRial(box.openingBalanceRial)}
                          </span>
                        </div>

                        {/* Cash Receipts */}
                        <div className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70">
                          <button
                            type="button"
                            onClick={() =>
                              setDocDrilldown({
                                title: `دریافت‌های نقدی ${box.cashTitle}`,
                                subtitle: `${fmtCount(box.cashReceiptsCount)} سند · جمع ${fmtRial(box.cashReceiptsRial)}`,
                                docs: box.cashReceiptDocs,
                              })
                            }
                            className="inline-flex items-center gap-1.5 font-bold text-emerald-700 dark:text-emerald-300 hover:underline cursor-pointer"
                          >
                            <ArrowDownLeft className="w-3.5 h-3.5" />
                            <span>+ دریافت نقدی روز ({fmtCount(box.cashReceiptsCount)} سند)</span>
                          </button>
                          <span className="font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-300 whitespace-nowrap">
                            +{fmtRial(box.cashReceiptsRial)}
                          </span>
                        </div>

                        {/* Cash Payments */}
                        <div className="flex items-start justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70">
                          <div>
                            <button
                              type="button"
                              onClick={() =>
                                setDocDrilldown({
                                  title: `پرداخت‌های نقدی ${box.cashTitle}`,
                                  subtitle: `${fmtCount(box.cashPaymentsCount)} سند · جمع ${fmtRial(box.cashPaymentsRial)}`,
                                  docs: box.cashPaymentDocs,
                                })
                              }
                              className="inline-flex items-center gap-1.5 font-bold text-rose-700 dark:text-rose-300 hover:underline cursor-pointer"
                            >
                              <ArrowUpRight className="w-3.5 h-3.5" />
                              <span>− پرداخت نقدی روز ({fmtCount(box.cashPaymentsCount)} سند)</span>
                            </button>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400">
                              {box.bankDepositIncludedInPaymentsNote}
                            </div>
                          </div>
                          <span className="font-mono font-bold tabular-nums text-rose-700 dark:text-rose-300 whitespace-nowrap">
                            −{fmtRial(box.cashPaymentsRial)}
                          </span>
                        </div>

                        {/* Handed Over */}
                        <div className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70">
                          <span className="font-bold text-slate-700 dark:text-slate-200">
                            − مبلغ تحویل‌شده به صندوق‌دار یا مدیر (ورودی دستی)
                          </span>
                          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            −{fmtRial(box.handedOverRial)}
                          </span>
                        </div>

                        {/* Computed Closing */}
                        <div className="flex items-center justify-between gap-2 py-2 px-3 rounded-lg bg-slate-100/90 dark:bg-slate-800/80">
                          <span className="font-black text-slate-900 dark:text-slate-100">
                            = مانده نقدی محاسباتی پایان روز
                          </span>
                          <span className="font-mono text-sm font-black tabular-nums text-slate-950 dark:text-white whitespace-nowrap">
                            {fmtRial(box.computedClosingRial)}
                          </span>
                        </div>

                        {/* Actual Physical Count */}
                        <div className="flex items-center justify-between gap-2 py-1.5 border-b border-slate-200/70 dark:border-slate-800/70">
                          <span className="font-bold text-slate-700 dark:text-slate-200">
                            شمارش واقعی پایان روز (ورودی دستی کاربر)
                          </span>
                          <span className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {box.actualCountRial !== null ? fmtRial(box.actualCountRial) : 'ثبت نشده'}
                          </span>
                        </div>

                        {/* Variance */}
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <span className="font-bold text-slate-700 dark:text-slate-200">
                            اختلاف شمارش واقعی با مانده محاسباتی
                          </span>
                          <span className={`inline-flex items-center gap-1.5 font-mono font-black tabular-nums ${varianceState.cls}`}>
                            {varianceState.icon}
                            <span>{varianceState.label}</span>
                          </span>
                        </div>

                        {box.notes && (
                          <div className="pt-2 text-[11px] text-slate-500 dark:text-slate-400">
                            توضیح ثبت‌شده: {box.notes}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 5. SIX-POINT DISCREPANCY CONTROL CHECKS */}
          <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-slate-600 dark:text-slate-300" />
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  کنترل‌ها و مغایرت‌های روز (۶ بررسی کنترلی)
                </h3>
              </div>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                فروش روز با دریافت روز به‌عنوان مغایرت خودکار مقایسه نمی‌شود
              </span>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-xs text-right">
                <thead className="bg-slate-50 dark:bg-slate-950/80 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 font-bold">عنوان کنترل</th>
                    <th className="py-2.5 px-3 font-bold">وضعیت</th>
                    <th className="py-2.5 px-3 font-bold">مبلغ اختلاف</th>
                    <th className="py-2.5 px-3 font-bold">خلاصه و علت احتمالی</th>
                    <th className="py-2.5 px-3 font-bold text-left">اسناد مرتبط</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {report.controlChecks.map((chk) => {
                    const meta = checkStatusMeta(chk.status);
                    return (
                      <tr key={chk.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-3 px-3 font-bold text-slate-900 dark:text-slate-100 align-top min-w-[210px]">
                          {chk.title}
                        </td>
                        <td className="py-3 px-3 align-top whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1.5 font-black ${meta.textClass}`}>
                            {meta.icon}
                            <span>{meta.label}</span>
                          </span>
                          {chk.discrepancyCount > 0 && (
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 mt-0.5">
                              {fmtCount(chk.discrepancyCount)} مورد
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 align-top whitespace-nowrap">
                          {chk.discrepancyAmountRial !== null
                            ? fmtSignedRial(chk.discrepancyAmountRial)
                            : '—'}
                        </td>
                        <td className="py-3 px-3 align-top space-y-1 max-w-md">
                          <div className="font-bold text-slate-800 dark:text-slate-200">{chk.summary}</div>
                          {chk.probableCause && (
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-5">
                              علت احتمالی: {chk.probableCause}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-3 align-top text-left whitespace-nowrap">
                          {chk.records.length > 0 ? (
                            <ErpButton
                              size="sm"
                              variant="secondary"
                              icon={<Eye className="w-3.5 h-3.5" />}
                              onClick={() => setCheckDrilldown(chk)}
                            >
                              بررسی ({fmtCount(chk.records.length)})
                            </ErpButton>
                          ) : (
                            <span className="text-[11px] text-slate-400 dark:text-slate-500">—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {/* MODAL 1: UNDERLYING DOCUMENTS DRILLDOWN */}
      <UnifiedModal
        open={Boolean(docDrilldown)}
        onClose={() => setDocDrilldown(null)}
        title={docDrilldown?.title || 'اسناد زیربنایی'}
        subtitle={docDrilldown?.subtitle}
        icon={<Receipt className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
        footer={
          <ErpButton variant="secondary" onClick={() => setDocDrilldown(null)}>
            بستن
          </ErpButton>
        }
      >
        {docDrilldown && docDrilldown.docs.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            هیچ سندی برای این بخش در تاریخ انتخاب‌شده یافت نشد.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex-1">
                <UnifiedSearchInput
                  value={docModalSearch}
                  onChange={setDocModalSearch}
                  placeholder="جستجو بر اساس مبلغ (ریال)، شماره سند، طرف‌حساب، تلفن، صندوق یا شرح..."
                />
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                نمایش {fmtCount(filteredModalDocs.length)} از {fmtCount(docDrilldown?.docs.length || 0)} سند
                {' · '}جمع: <strong className="font-bold text-slate-900 dark:text-slate-100">{fmtRial(filteredModalDocsSum)}</strong>
              </div>
            </div>

            {filteredModalDocs.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                سندی مطابق عبارت یا مبلغ جستجو‌شده یافت نشد.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[56vh]">
                <table className="w-full text-xs text-right">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 px-2.5 font-bold">نوع / شماره سند</th>
                      <th className="py-2 px-2.5 font-bold">طرف‌حساب</th>
                      <th className="py-2 px-2.5 font-bold">صندوق</th>
                      <th className="py-2 px-2.5 font-bold">وضعیت</th>
                      <th className="py-2 px-2.5 font-bold">مبلغ (ریال)</th>
                      <th className="py-2 px-2.5 font-bold">جزئیات</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredModalDocs.map((doc, idx) => (
                      <tr key={`${doc.stagingId}-${idx}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-2.5 align-top">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {SEPIDAR_ENTITY_LABELS_FA[doc.entityType] || doc.entityType}
                          </div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            شماره: {doc.docNumber || '—'} · ID: {doc.sourceId}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 align-top text-slate-800 dark:text-slate-200">
                          <div>{doc.partyName}</div>
                          {doc.partyPhone && (
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              {doc.partyPhone}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 align-top text-slate-600 dark:text-slate-300">
                          {doc.cashTitle || '—'}
                        </td>
                        <td className="py-2 px-2.5 align-top">
                          <div className="font-bold text-slate-700 dark:text-slate-200">
                            {doc.mappedMeaning
                              ? SEPIDAR_MAPPED_MEANING_LABELS_FA[doc.mappedMeaning]
                              : 'نگاشت‌نشده'}
                          </div>
                          {doc.rawStateCode && (
                            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                              کد خام: {doc.rawStateCode}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 align-top font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100 whitespace-nowrap">
                          <div>{fmtRial(doc.amountRial)}</div>
                          {typeof doc.remainingRial === 'number' && doc.remainingRial > 0 && (
                            <div className="text-[11px] text-amber-700 dark:text-amber-300">
                              مانده: {fmtRial(doc.remainingRial)}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2.5 align-top text-[11px] text-slate-500 dark:text-slate-400">
                          {doc.detailsText || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </UnifiedModal>

      {/* MODAL 2: CREDIT SALES DEBTORS DRILLDOWN */}
      <UnifiedModal
        open={debtorsModalOpen}
        onClose={() => setDebtorsModalOpen(false)}
        title="جزئیات بدهکاران و فروش اعتباری ایجادشده در روز"
        subtitle={
          report
            ? `تاریخ ${report.jalaliDate} · ${fmtCount(report.salesSummary.creditDebtors.length)} بدهکار · جمع فروش اعتباری: ${fmtRial(report.salesSummary.creditSalesRial)}`
            : undefined
        }
        icon={<Users className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
        footer={
          <ErpButton variant="secondary" onClick={() => setDebtorsModalOpen(false)}>
            بستن
          </ErpButton>
        }
      >
        {!report || report.salesSummary.creditDebtors.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
            هیچ فروش اعتباری (مانده‌دار) برای این تاریخ ثبت نشده است.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex-1">
                <UnifiedSearchInput
                  value={debtorModalSearch}
                  onChange={setDebtorModalSearch}
                  placeholder="جستجو بر اساس مبلغ اعتباری/فاکتور (ریال)، نام بدهکار، تلفن یا شماره فاکتور..."
                />
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                {fmtCount(filteredCreditDebtors.length)} از {fmtCount(report.salesSummary.creditDebtors.length)} بدهکار
                {' · '}مانده: <strong className="font-bold text-sky-900 dark:text-sky-200">{fmtRial(filteredCreditDebtorsSum)}</strong>
              </div>
            </div>

            {filteredCreditDebtors.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                بدهکاری مطابق عبارت یا مبلغ جستجو‌شده یافت نشد.
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[58vh] overflow-y-auto">
                {filteredCreditDebtors.map((debtor: SepidarDailyCreditDebtor) => {
                  const isOpen = expandedDebtorId === debtor.partySourceId;
                  return (
                    <div
                      key={debtor.partySourceId}
                      className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedDebtorId((prev) =>
                            prev === debtor.partySourceId ? null : debtor.partySourceId
                          )
                        }
                        className="w-full px-4 py-3 bg-slate-50/70 dark:bg-slate-900/70 hover:bg-slate-100/80 dark:hover:bg-slate-800/70 flex flex-wrap items-center justify-between gap-3 text-right cursor-pointer"
                      >
                        <div>
                          <div className="text-xs font-black text-slate-900 dark:text-slate-100">
                            {debtor.partyName}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                            شناسه طرف‌حساب: <span className="font-mono">{debtor.partySourceId}</span>
                            {debtor.partyPhone && <> · تلفن: <span className="font-mono">{debtor.partyPhone}</span></>}
                            {' '}· {fmtCount(debtor.invoiceCount)} فاکتور
                          </div>
                        </div>
                        <div className="flex items-center gap-4 text-xs">
                          <div className="text-left">
                            <div className="text-[10px] text-slate-500 dark:text-slate-400">جمع خالص فاکتورها</div>
                            <div className="font-mono font-bold tabular-nums text-slate-700 dark:text-slate-300">
                              {fmtRial(debtor.totalNetRial)}
                            </div>
                          </div>
                          <div className="text-left">
                            <div className="text-[10px] text-sky-700 dark:text-sky-300 font-bold">مبلغ اعتباری (مانده)</div>
                            <div className="font-mono font-black tabular-nums text-sky-900 dark:text-sky-100">
                              {fmtRial(debtor.creditRemainingRial)}
                            </div>
                          </div>
                        </div>
                      </button>

                      {isOpen && (
                        <div className="p-3 bg-white dark:bg-slate-950/60 border-t border-slate-200 dark:border-slate-800 overflow-x-auto">
                          <table className="w-full text-xs text-right">
                            <thead className="text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-100 dark:border-slate-800">
                              <tr>
                                <th className="py-1.5 px-2 font-bold">شماره فاکتور</th>
                                <th className="py-1.5 px-2 font-bold">صندوق</th>
                                <th className="py-1.5 px-2 font-bold">جمع خالص (ریال)</th>
                                <th className="py-1.5 px-2 font-bold">مانده اعتباری (ریال)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                              {debtor.invoices.map((inv) => (
                                <tr key={inv.stagingId}>
                                  <td className="py-1.5 px-2 font-mono font-bold text-slate-800 dark:text-slate-100">
                                    {inv.docNumber || `#${inv.sourceId}`}
                                  </td>
                                  <td className="py-1.5 px-2 text-slate-600 dark:text-slate-300">
                                    {inv.cashTitle || '—'}
                                  </td>
                                  <td className="py-1.5 px-2 font-mono tabular-nums text-slate-700 dark:text-slate-200">
                                    {fmtRial(inv.amountRial)}
                                  </td>
                                  <td className="py-1.5 px-2 font-mono font-bold tabular-nums text-sky-700 dark:text-sky-300">
                                    {fmtRial(inv.remainingRial ?? inv.amountRial)}
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </UnifiedModal>

      {/* MODAL 3: CONTROL CHECK RECORDS DRILLDOWN */}
      <UnifiedModal
        open={Boolean(checkDrilldown)}
        onClose={() => setCheckDrilldown(null)}
        title={checkDrilldown?.title || 'جزئیات کنترل و مغایرت'}
        subtitle={checkDrilldown?.summary}
        icon={<AlertTriangle className="w-5 h-5" />}
        maxWidthClass="max-w-4xl"
        footer={
          <ErpButton variant="secondary" onClick={() => setCheckDrilldown(null)}>
            بستن
          </ErpButton>
        }
      >
        {checkDrilldown && (
          <div className="space-y-3">
            {checkDrilldown.probableCause && (
              <div className="rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/60 dark:bg-amber-950/25 p-3 text-xs text-amber-900 dark:text-amber-200">
                <strong className="font-black">علت احتمالی:</strong> {checkDrilldown.probableCause}
              </div>
            )}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex-1">
                <UnifiedSearchInput
                  value={checkModalSearch}
                  onChange={setCheckModalSearch}
                  placeholder="جستجو بر اساس مبلغ (ریال)، میزان اختلاف، شماره سند، شناسه یا شرح مغایرت..."
                />
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-300 shrink-0">
                نمایش {fmtCount(filteredCheckRecords.length)} از {fmtCount(checkDrilldown.records.length)} مورد
              </div>
            </div>
            {filteredCheckRecords.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
                موردی مطابق عبارت یا مبلغ جستجو‌شده یافت نشد.
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[52vh]">
                <table className="w-full text-xs text-right">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="py-2 px-2.5 font-bold">سند / صندوق</th>
                      <th className="py-2 px-2.5 font-bold">مقدار مورد انتظار</th>
                      <th className="py-2 px-2.5 font-bold">مقدار ثبت‌شده</th>
                      <th className="py-2 px-2.5 font-bold">اختلاف</th>
                      <th className="py-2 px-2.5 font-bold">شرح مغایرت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {filteredCheckRecords.map((rec, i) => (
                      <tr key={`${rec.sourceId}-${i}`}>
                        <td className="py-2 px-2.5 align-top font-bold text-slate-900 dark:text-slate-100">
                          <div>{rec.label}</div>
                          <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                            ID: {rec.sourceId}
                            {rec.docNumber ? ` · شماره: ${rec.docNumber}` : ''}
                          </div>
                        </td>
                        <td className="py-2 px-2.5 align-top font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {rec.expectedRial !== undefined && rec.expectedRial !== null ? fmtRial(rec.expectedRial) : '—'}
                        </td>
                        <td className="py-2 px-2.5 align-top font-mono tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {rec.actualRial !== undefined && rec.actualRial !== null ? fmtRial(rec.actualRial) : '—'}
                        </td>
                        <td className="py-2 px-2.5 align-top font-mono font-bold tabular-nums text-rose-700 dark:text-rose-300 whitespace-nowrap">
                          {rec.diffRial !== undefined && rec.diffRial !== null ? fmtSignedRial(rec.diffRial) : '—'}
                        </td>
                        <td className="py-2 px-2.5 align-top text-slate-600 dark:text-slate-300 leading-5">
                          {rec.reason}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </UnifiedModal>

      {/* MODAL 4: DAILY CASH COUNT & HANDOVER ENTRY */}
      <UnifiedModal
        open={Boolean(entryModalCash)}
        onClose={() => setEntryModalCash(null)}
        title={`ثبت شمارش واقعی و تحویل روز — ${entryModalCash?.cashTitle || ''}`}
        subtitle={report ? `تاریخ ${report.jalaliDate} · تمامی مبالغ به ریال (ذخیره در جدول ایزوله صندوق)` : undefined}
        icon={<Edit3 className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        onSave={handleSaveDailyCashEntry}
        saveLabel={savingEntry ? 'در حال ذخیره...' : 'ثبت و بروزرسانی مانده'}
        saveDisabled={savingEntry}
      >
        {entryModalCash && (
          <div className="space-y-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 p-3 text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">موجودی اول روز:</span>
                <span className="font-mono font-bold text-slate-900 dark:text-slate-100">{fmtRial(entryModalCash.openingBalanceRial)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">+ دریافت نقدی روز:</span>
                <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">+{fmtRial(entryModalCash.cashReceiptsRial)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500 dark:text-slate-400">− پرداخت نقدی روز:</span>
                <span className="font-mono font-bold text-rose-700 dark:text-rose-300">−{fmtRial(entryModalCash.cashPaymentsRial)}</span>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                مبلغ تحویل‌شده به صندوق‌دار یا مدیر (ریال)
              </label>
              <input
                type="number"
                min={0}
                step={1000}
                dir="ltr"
                value={entryHandedOver}
                onChange={(e) => setEntryHandedOver(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                شمارش واقعی پایان روز (ریال — خالی بگذارید اگر هنوز شمارش نشده)
              </label>
              <input
                type="number"
                min={0}
                step={1000}
                dir="ltr"
                value={entryActualCount}
                onChange={(e) => setEntryActualCount(e.target.value)}
                placeholder="مثال: 15000000"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
                توضیحات (اختیاری)
              </label>
              <textarea
                rows={2}
                value={entryNotes}
                onChange={(e) => setEntryNotes(e.target.value)}
                placeholder="علت کسری/اضافه یا شرح تحویل وجه..."
                className="w-full p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              نام کاربر، زمان ثبت و سابقه ویرایش‌ها برای ممیزی داخلی نگهداری می‌شود و هیچ اثری بر خزانه عملیاتی ERP ندارد.
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* MODAL 5: DAILY CASH ENTRY EDIT HISTORY */}
      <UnifiedModal
        open={Boolean(historyModalCash)}
        onClose={() => setHistoryModalCash(null)}
        title={`سابقه ویرایش شمارش روزانه — ${historyModalCash?.cashTitle || ''}`}
        subtitle={report ? `تاریخ ${report.jalaliDate}` : undefined}
        icon={<History className="w-5 h-5" />}
        maxWidthClass="max-w-2xl"
        footer={
          <ErpButton variant="secondary" onClick={() => setHistoryModalCash(null)}>
            بستن
          </ErpButton>
        }
      >
        <div className="space-y-3">
          <UnifiedSearchInput
            value={historyModalSearch}
            onChange={setHistoryModalSearch}
            placeholder="جستجو بر اساس مبلغ تحویل‌شده، شمارش واقعی (ریال)، کاربر یا توضیحات..."
          />
          <div className="overflow-x-auto max-h-[52vh]">
            <table className="w-full text-xs text-right">
              <thead className="bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 px-2.5 font-bold">زمان ثبت</th>
                  <th className="py-2 px-2.5 font-bold">کاربر</th>
                  <th className="py-2 px-2.5 font-bold">تحویل‌شده (ریال)</th>
                  <th className="py-2 px-2.5 font-bold">شمارش واقعی (ریال)</th>
                  <th className="py-2 px-2.5 font-bold">توضیحات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredCashHistory.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-6 text-center text-slate-400">
                      موردی مطابق جستجو یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredCashHistory.map((h, idx) => (
                    <tr key={idx}>
                      <td className="py-2 px-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                        {fmtDateTimeFa(h.updatedAt)}
                      </td>
                      <td className="py-2 px-2.5 font-bold text-slate-900 dark:text-slate-100">
                        {h.updatedByName || h.updatedBy}
                      </td>
                      <td className="py-2 px-2.5 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {fmtRial(h.handedOverRial)}
                      </td>
                      <td className="py-2 px-2.5 font-mono tabular-nums text-slate-800 dark:text-slate-200">
                        {h.actualCountRial !== null ? fmtRial(h.actualCountRial) : 'ثبت نشده'}
                      </td>
                      <td className="py-2 px-2.5 text-slate-600 dark:text-slate-300">
                        {h.notes || '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </UnifiedModal>

      {/* MODAL 6: OPENING BALANCE SETTINGS */}
      <UnifiedModal
        open={openingModalOpen}
        onClose={() => setOpeningModalOpen(false)}
        title="تنظیم موجودی اول دوره صندوق"
        subtitle="موجودی اول دوره برای تاریخ شروع ثبت می‌شود و مانده اول روزهای بعد به‌صورت خودکار از روز قبل منتقل می‌گردد."
        icon={<Settings2 className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        onSave={handleSaveOpeningSetting}
        saveLabel={savingOpening ? 'در حال ذخیره...' : 'ذخیره تنظیمات'}
        saveDisabled={savingOpening}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
              انتخاب صندوق
            </label>
            {(report?.availableCashes || []).length > 0 ? (
              <select
                value={openingCashId}
                onChange={(e) => handleOpeningCashSelectionChange(e.target.value)}
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
              >
                {(report?.availableCashes || []).map((c) => (
                  <option key={c.cashSourceId} value={c.cashSourceId}>
                    {c.title} (شناسه: {c.cashSourceId})
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                dir="ltr"
                value={openingCashId}
                onChange={(e) => setOpeningCashId(e.target.value)}
                placeholder="default"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono text-slate-900 dark:text-slate-100"
              />
            )}
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
              موجودی اول دوره (ریال)
            </label>
            <input
              type="number"
              step={1000}
              dir="ltr"
              value={openingBalanceInput}
              onChange={(e) => setOpeningBalanceInput(e.target.value)}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono font-bold text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
              تاریخ شروع موجودی اول دوره (شمسی یا میلادی)
            </label>
            <input
              type="text"
              dir="ltr"
              value={openingDateInput}
              onChange={(e) => setOpeningDateInput(e.target.value)}
              placeholder="مثال: 1405/01/01 یا 2026-03-21"
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-slate-100"
            />
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-bold text-slate-700 dark:text-slate-200">
              توضیحات (اختیاری)
            </label>
            <input
              type="text"
              value={openingNotesInput}
              onChange={(e) => setOpeningNotesInput(e.target.value)}
              placeholder="مثال: موجودی شمارش‌شده ابتدای دوره"
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs text-slate-900 dark:text-slate-100"
            />
          </div>
        </div>
      </UnifiedModal>
    </div>
  );
};
