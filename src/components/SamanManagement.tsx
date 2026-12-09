/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent ERP Module: «مدیریت اطلاعات حسابداری Saman (.sda)»
 *
 * Strictly isolated from Sepidar POS (`SepidarPosManagement.tsx`).
 * Features:
 * 1. Windows Agent Connection, DPAPI Key Issuance/Rotation, Branch & Period Binding, Service Controls & Safe Staging Test
 * 2. Manual Matching Queue (Raw Materials 112 -> Item, Purchased Products 114 -> Product, Suppliers Gorooh 6 -> Supplier)
 * 3. Direct Purchase Reports (Raw Materials vs Purchased Finished Products, strictly in Rials)
 * 4. Side-by-Side Price Update Preview & Explicit User Confirmation (protects older dates, produced products & linkedItemId)
 * 5. Separate Expense Report (Gorooh=12, isolated from purchase price & COGS)
 * 6. Phase-2 ERP Transfer Readiness Preview
 * 7. Full Audit & Error Trail
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  Download,
  DownloadCloud,
  Eye,
  FileSpreadsheet,
  FileText,
  FolderTree,
  History,
  KeyRound,
  LayoutDashboard,
  Link2,
  Pause,
  Play,
  Plus,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  ShoppingCart,
  Trash2,
  TrendingUp,
  Users,
  XCircle,
} from 'lucide-react';
import type { AppDatabase, Period, User } from '../types';
import type { BranchStatusItem } from '../services/postgresSyncService';
import { isAdminUser } from '../shared/rbac';
import {
  ModuleHeader,
  ModulePrimaryTabs,
  KpiStrip,
  ErpButton,
  StatusText,
  UnifiedModal,
  type TabOption,
} from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import { toPersianDigits } from '../utils/persianUtils';
import { SearchableSelect, type SearchableSelectOption } from './SearchableSelect';
import { SamanDashboardTab } from './SamanDashboardTab';
import { SamanPriceTrendPanel } from './SamanPriceTrendPanel';
import { SamanAccountingReadinessPanel } from './SamanAccountingReadinessPanel';
import { SamanCoaReferencePanel } from './saman/SamanCoaReferencePanel';
import { SamanDocumentsReportPanel } from './saman/SamanDocumentsReportPanel';
import { SamanAccountTreePanel } from './saman/SamanAccountTreePanel';
import { SamanPersonnelReportPanel } from './saman/SamanPersonnelReportPanel';
import {
  approveSamanPricesApi,
  configureSamanAgentBindingApi,
  createSamanAgentApi,
  deleteSamanAgentApi,
  downloadSamanAgentZip,
  fetchSamanAuditLogs,
  fetchSamanDashboard,
  fetchSamanOverview,
  fetchSamanPriceHistory,
  fetchSamanPriceProposals,
  fetchSamanStagingRows,
  fetchSamanTransferPreview,
  rematchSamanStagingApi,
  rotateSamanAgentKeyApi,
  runSamanTestIngestApi,
  saveSamanEntityMappingApi,
  sendSamanAgentCommandApi,
  updateSamanAgentSettingsApi,
  updateSamanStagingStatusApi,
  type SamanOverviewResponse,
  type SamanTransferPreviewResponse,
} from '../services/samanService';
import {
  getSamanRtypeMeta,
  normalizeSamanAccountingCode,
  type SamanAgentRecord,
  type SamanAuditLogEntry,
  type SamanDashboardSummary,
  type SamanDateFormatHint,
  type SamanIngestBatchPayload,
  type SamanPriceHistoryRecord,
  type SamanPriceProposal,
  type SamanStagingRow,
  type SamanStagingStatus,
} from '../shared/samanAccounting';

type SamanSubTab =
  | 'dashboard'
  | 'overview'
  | 'documents'
  | 'account_tree'
  | 'personel'
  | 'matching'
  | 'purchases'
  | 'price_approval'
  | 'price_history'
  | 'expenses'
  | 'coa_reference'
  | 'transfer_prep'
  | 'logs';

interface SamanManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  currentUser: User | null;
  branches: BranchStatusItem[];
  activeBranchId: string;
  periods: Period[];
  activePeriodId: string;
  serverMode: 'local' | 'postgres';
  onRefreshFromServer?: () => Promise<void> | void;
}

const STATUS_META: Record<SamanStagingStatus, { label: string; className: string }> = {
  new: {
    label: 'جدید',
    className: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30',
  },
  updated: {
    label: 'ویرایش‌شده',
    className: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30',
  },
  duplicate: {
    label: 'تکراری',
    className: 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30',
  },
  needs_review: {
    label: 'نیازمند بررسی',
    className: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/35',
  },
  approved: {
    label: 'تأییدشده',
    className: 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 border-emerald-500/30',
  },
  transferred: {
    label: 'منتقل‌شده',
    className: 'bg-teal-500/15 text-teal-800 dark:text-teal-300 border-teal-500/30',
  },
  rejected: {
    label: 'ردشده',
    className: 'bg-rose-500/15 text-rose-800 dark:text-rose-300 border-rose-500/30',
  },
};

const JALALI_MONTH_NAMES = [
  'فروردین',
  'اردیبهشت',
  'خرداد',
  'تیر',
  'مرداد',
  'شهریور',
  'مهر',
  'آبان',
  'آذر',
  'دی',
  'بهمن',
  'اسفند',
];

function formatRial(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${toPersianDigits(Math.round(Math.abs(value)).toLocaleString('en-US'))} ریال`;
}

function downloadSamanCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const escapeCell = (val: string | number | null | undefined) => {
    const str = val === null || val === undefined ? '' : String(val);
    if (/[",\r\n]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
    return str;
  };
  const csvLines = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))];
  const blob = new Blob(['\uFEFF' + csvLines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  }
}

function renderRtypeBadge(rtypeRaw: string | null | undefined) {
  const meta = getSamanRtypeMeta(rtypeRaw);
  const cls =
    meta.tone === 'debit'
      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
      : meta.tone === 'credit'
        ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
        : 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30';
  return (
    <span
      title={meta.labelFa}
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold border ${cls}`}
    >
      {meta.shortLabelFa}
    </span>
  );
}

export const SamanManagement: React.FC<SamanManagementProps> = ({
  db,
  onUpdateDb,
  currentUser,
  branches,
  activeBranchId,
  periods,
  activePeriodId,
  serverMode,
  onRefreshFromServer,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<SamanSubTab>('dashboard');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Core data states
  const [overview, setOverview] = useState<SamanOverviewResponse | null>(null);
  const [dashboard, setDashboard] = useState<SamanDashboardSummary | null>(null);
  const [dashboardMonth, setDashboardMonth] = useState<number>(0);
  const [dashboardDateFrom, setDashboardDateFrom] = useState('');
  const [dashboardDateTo, setDashboardDateTo] = useState('');
  const [stagingRows, setStagingRows] = useState<SamanStagingRow[]>([]);
  const [proposals, setProposals] = useState<SamanPriceProposal[]>([]);
  const [priceHistory, setPriceHistory] = useState<SamanPriceHistoryRecord[]>([]);
  const [priceHistorySearch, setPriceHistorySearch] = useState('');
  const [transferPreview, setTransferPreview] = useState<SamanTransferPreviewResponse | null>(null);
  const [logs, setLogs] = useState<SamanAuditLogEntry[]>([]);
  const [detailRow, setDetailRow] = useState<SamanStagingRow | null>(null);
  const [negativeApproveTarget, setNegativeApproveTarget] = useState<SamanStagingRow | null>(null);

  // Agent creation & binding states
  const [newAgentLabel, setNewAgentLabel] = useState('سرور حسابداری Saman شعبه');
  const [newAgentPath, setNewAgentPath] = useState('C:\\Saman\\Data\\Gattan.sda');
  const [newAgentDateHint, setNewAgentDateHint] = useState<SamanDateFormatHint>('auto');
  const [issuedSecret, setIssuedSecret] = useState<{ installationId: string; rawApiKey: string; notice: string } | null>(null);

  const [editingAgentId, setEditingAgentId] = useState<string | null>(null);
  const [bindBranchId, setBindBranchId] = useState(activeBranchId);
  const [bindPeriodId, setBindPeriodId] = useState(activePeriodId);
  const [bindStartDate, setBindStartDate] = useState('');
  const [bindEndDate, setBindEndDate] = useState('');
  const [bindSdaPath, setBindSdaPath] = useState('');
  const [bindDateHint, setBindDateHint] = useState<SamanDateFormatHint>('auto');
  const [bindIntervalSec, setBindIntervalSec] = useState<number>(300);
  const [bindConfirmChecked, setBindConfirmChecked] = useState(false);
  const [agentBusyId, setAgentBusyId] = useState<string | null>(null);
  const [deleteAgentTarget, setDeleteAgentTarget] = useState<SamanAgentRecord | null>(null);
  const [dateRangeDrafts, setDateRangeDrafts] = useState<
    Record<string, { startDate: string; endDate: string; resetAndSync: boolean }>
  >({});
  const isAdmin = isAdminUser(currentUser);

  // Filters
  const [purchaseKindFilter, setPurchaseKindFilter] = useState<'purchases_all' | 'purchase_raw_material' | 'purchase_finished_product'>('purchases_all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [expenseMonthFilter, setExpenseMonthFilter] = useState<number>(0);

  // Manual mapping selections
  const [mappingSelections, setMappingSelections] = useState<Record<string, string>>({});
  const [rematching, setRematching] = useState(false);

  // Price approval selections
  const [selectedProposals, setSelectedProposals] = useState<
    Record<
      number,
      {
        selected: boolean;
        applyToCurrentPrice: boolean;
        allowOlderOverride: boolean;
        allowAmbiguousOverride: boolean;
      }
    >
  >({});
  const [confirmApproveModalOpen, setConfirmApproveModalOpen] = useState(false);

  // Safe test ingest panel
  const [testJsonText, setTestJsonText] = useState('');
  const [showTestPanel, setShowTestPanel] = useState(false);

  const activePeriod = useMemo(
    () => periods.find((p) => p.id === activePeriodId) || periods[0] || null,
    [periods, activePeriodId]
  );

  const periodItems = useMemo(
    () => (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );
  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );
  const periodSuppliers = useMemo(
    () => (db.suppliers || []).filter((s) => !s.periodId || s.periodId === activePeriodId),
    [db.suppliers, activePeriodId]
  );
  const periodCategories = useMemo(
    () => (db.productCategories || []).filter((c) => !c.periodId || c.periodId === activePeriodId),
    [db.productCategories, activePeriodId]
  );

  const itemSelectOptions = useMemo<SearchableSelectOption[]>(
    () =>
      periodItems.map((it) => ({
        value: it.id,
        label: it.name,
        subLabel: `کد حسابداری: ${toPersianDigits(it.accountId || '—')} · کد کالا: ${toPersianDigits(it.code || '—')}`,
        searchText: `${it.name} ${it.accountId || ''} ${it.code || ''} ${it.category || ''}`,
      })),
    [periodItems]
  );

  const supplierSelectOptions = useMemo<SearchableSelectOption[]>(
    () =>
      periodSuppliers.map((sp) => ({
        value: sp.id,
        label: sp.name,
        subLabel: sp.accountingCode ? `کد حسابداری: ${toPersianDigits(sp.accountingCode)}` : 'بدون کد حسابداری',
        searchText: `${sp.name} ${sp.accountingCode || ''} ${sp.phone || ''}`,
      })),
    [periodSuppliers]
  );

  const erpCatalogSnapshot = useMemo(
    () => ({
      items: periodItems,
      products: periodProducts,
      suppliers: periodSuppliers,
      productCategories: periodCategories,
    }),
    [periodItems, periodProducts, periodSuppliers, periodCategories]
  );

  const fallbackErpSnapshot = useMemo(
    () => (serverMode === 'local' ? erpCatalogSnapshot : undefined),
    [serverMode, erpCatalogSnapshot]
  );

  const loadCurrentTabData = async (targetTab: SamanSubTab = subTab, skipAutoRematch = false) => {
    setLoading(true);
    setLoadError(null);
    try {
      if (targetTab === 'matching' && !skipAutoRematch) {
        try {
          await rematchSamanStagingApi(activePeriodId, erpCatalogSnapshot, activeBranchId);
        } catch {
          // Non-fatal: still load staging rows even if auto-rematch fails
        }
      }

      const ov = await fetchSamanOverview(activePeriodId, activeBranchId);
      setOverview(ov);

      if (targetTab === 'dashboard') {
        const dash = await fetchSamanDashboard(
          {
            periodId: activePeriodId,
            jalaliMonth: dashboardMonth > 0 ? dashboardMonth : undefined,
            dateFrom: dashboardDateFrom || undefined,
            dateTo: dashboardDateTo || undefined,
          },
          activeBranchId
        );
        setDashboard(dash);
      } else if (targetTab === 'matching') {
        const rows = await fetchSamanStagingRows(
          { periodId: activePeriodId, entityType: 'purchases_all', onlyUnmatched: true, limit: 2000 },
          activeBranchId
        );
        setStagingRows(rows);
      } else if (targetTab === 'purchases') {
        const rows = await fetchSamanStagingRows(
          {
            periodId: activePeriodId,
            entityType: purchaseKindFilter,
            status: statusFilter,
            dateFrom,
            dateTo,
            search: searchQuery,
            limit: 2500,
          },
          activeBranchId
        );
        setStagingRows(rows);
      } else if (targetTab === 'expenses') {
        const rows = await fetchSamanStagingRows(
          {
            periodId: activePeriodId,
            entityType: 'expense',
            status: statusFilter,
            dateFrom,
            dateTo,
            jalaliMonth: expenseMonthFilter > 0 ? expenseMonthFilter : undefined,
            search: searchQuery,
            limit: 2500,
          },
          activeBranchId
        );
        setStagingRows(rows);
      } else if (targetTab === 'price_approval') {
        const list = await fetchSamanPriceProposals(activePeriodId, fallbackErpSnapshot, activeBranchId);
        setProposals(list);
        const initialSel: typeof selectedProposals = {};
        for (const p of list) {
          initialSel[p.stagingId] = {
            selected: p.canAutoApproveCleanly,
            applyToCurrentPrice: !p.isOlderThanCurrent && !p.isNegativeAmount && p.warnings.length === 0,
            allowOlderOverride: false,
            allowAmbiguousOverride: false,
          };
        }
        setSelectedProposals(initialSel);
      } else if (targetTab === 'price_history') {
        const hist = await fetchSamanPriceHistory(
          { periodId: activePeriodId, limit: 2000 },
          activeBranchId
        );
        setPriceHistory(hist);
      } else if (targetTab === 'transfer_prep') {
        const prev = await fetchSamanTransferPreview(activePeriodId, activeBranchId);
        setTransferPreview(prev);
      } else if (targetTab === 'logs') {
        const list = await fetchSamanAuditLogs(200, activeBranchId);
        setLogs(list);
      }
    } catch (err: any) {
      const msg = err?.message || 'خطا در بارگذاری اطلاعات ماژول Saman.';
      setLoadError(msg);
      feedback.toast(msg, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadCurrentTabData(subTab);
  }, [subTab, activeBranchId, activePeriodId]);

  // Trigger reload when purchase/expense/dashboard month filters change
  useEffect(() => {
    if (subTab === 'purchases' || subTab === 'expenses') {
      void loadCurrentTabData(subTab);
    }
  }, [purchaseKindFilter, statusFilter, expenseMonthFilter]);

  useEffect(() => {
    if (subTab === 'dashboard') {
      void loadCurrentTabData('dashboard');
    }
  }, [dashboardMonth]);

  const startEditingBinding = (agent: SamanAgentRecord) => {
    const targetPeriod = periods.find((p) => p.id === (agent.periodId || activePeriodId)) || activePeriod;
    setEditingAgentId(agent.installationId);
    setBindBranchId(agent.branchId || activeBranchId);
    setBindPeriodId(agent.periodId || activePeriodId);
    setBindStartDate(agent.periodStartDate || targetPeriod?.startDate || '');
    setBindEndDate(agent.periodEndDate || targetPeriod?.endDate || '');
    setBindSdaPath(agent.sdaFilePath || 'C:\\Saman\\Data\\Gattan.sda');
    setBindDateHint(agent.dateFormatHint || 'auto');
    setBindIntervalSec(agent.syncIntervalSec || 300);
    setBindConfirmChecked(agent.branchConfirmed);
  };

  const handleCreateAgent = async () => {
    if (!newAgentLabel.trim()) {
      feedback.warning('لطفاً عنوان نصب عامل ویندوزی Saman را وارد کنید.');
      return;
    }
    try {
      const res = await createSamanAgentApi(
        {
          label: newAgentLabel.trim(),
          sdaFilePath: newAgentPath.trim(),
          dateFormatHint: newAgentDateHint,
        },
        activeBranchId
      );
      setIssuedSecret({
        installationId: res.agent.installationId,
        rawApiKey: res.rawApiKey,
        notice: res.notice,
      });
      feedback.success('نصب جدید عامل Saman ایجاد شد. اکنون شعبه و دوره مالی آن را تأیید کنید.');
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ایجاد عامل Saman.');
    }
  };

  const handleRotateKey = async (installationId: string) => {
    try {
      const res = await rotateSamanAgentKeyApi(installationId, activeBranchId);
      setIssuedSecret({
        installationId: res.agent.installationId,
        rawApiKey: res.rawApiKey,
        notice: res.notice,
      });
      feedback.success('کلید API جدید صادر و کلید قبلی باطل شد.');
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در چرخش کلید API.');
    }
  };

  const handleSaveBinding = async () => {
    if (!editingAgentId) return;
    if (!bindConfirmChecked) {
      feedback.warning('برای فعال‌سازی دریافت داده، تیک «تأیید قطعی انطباق این فایل .sda با شعبه انتخاب‌شده» الزامی است.');
      return;
    }
    const br = branches.find((b) => b.id === bindBranchId);
    const pr = periods.find((p) => p.id === bindPeriodId);
    try {
      await configureSamanAgentBindingApi(
        editingAgentId,
        {
          branchId: bindBranchId,
          branchName: br?.name || bindBranchId,
          confirmBranch: bindConfirmChecked,
          periodId: bindPeriodId,
          periodName: pr?.name || bindPeriodId,
          periodStartDate: bindStartDate.trim() || null,
          periodEndDate: bindEndDate.trim() || null,
          sdaFilePath: bindSdaPath.trim(),
          dateFormatHint: bindDateHint,
          resetCheckpoints: true,
          triggerSyncNow: true,
        },
        activeBranchId
      );
      if (bindIntervalSec >= 30) {
        await updateSamanAgentSettingsApi(
          editingAgentId,
          { syncIntervalSec: bindIntervalSec },
          activeBranchId
        ).catch(() => {});
      }
      feedback.success('اتصال شعبه، بازه تاریخ انتقال و تنظیمات عامل Saman ذخیره و بازنشانی دریافت فعال شد.');
      setEditingAgentId(null);
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات شعبه و دوره.');
    }
  };

  const getAgentDateDraft = (ag: SamanAgentRecord) =>
    dateRangeDrafts[ag.installationId] || {
      startDate: ag.periodStartDate || '',
      endDate: ag.periodEndDate || '',
      resetAndSync: true,
    };

  const patchAgentDateDraft = (
    ag: SamanAgentRecord,
    patch: Partial<{ startDate: string; endDate: string; resetAndSync: boolean }>
  ) => {
    setDateRangeDrafts((prev) => {
      const cur = prev[ag.installationId] || {
        startDate: ag.periodStartDate || '',
        endDate: ag.periodEndDate || '',
        resetAndSync: true,
      };
      return { ...prev, [ag.installationId]: { ...cur, ...patch } };
    });
  };

  const handleSaveTransferDateRange = async (ag: SamanAgentRecord) => {
    const draft = getAgentDateDraft(ag);
    setAgentBusyId(ag.installationId);
    try {
      await updateSamanAgentSettingsApi(
        ag.installationId,
        {
          periodStartDate: draft.startDate.trim() || null,
          periodEndDate: draft.endDate.trim() || null,
          resetCheckpoints: draft.resetAndSync,
          triggerSyncNow: draft.resetAndSync,
        },
        activeBranchId
      );
      setDateRangeDrafts((prev) => {
        const next = { ...prev };
        delete next[ag.installationId];
        return next;
      });
      feedback.success(
        draft.resetAndSync
          ? 'بازه تاریخ انتقال اسناد ذخیره شد، Checkpoint بازنشانی گردید و فرمان دریافت مجدد در صف قرار گرفت.'
          : 'بازه تاریخ انتقال اسناد با موفقیت ذخیره شد.'
      );
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تاریخ شروع و پایان انتقال.');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleAgentCommand = async (
    installationId: string,
    command: 'sync_now' | 'test_connection' | 'pause' | 'resume'
  ) => {
    setAgentBusyId(installationId);
    try {
      await sendSamanAgentCommandApi(installationId, command, activeBranchId);
      feedback.success('فرمان برای عامل ویندوزی Saman ثبت شد.');
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت فرمان.');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleToggleSamanAutoUpdate = async (ag: SamanAgentRecord) => {
    setAgentBusyId(ag.installationId);
    try {
      const nextEnabled = !ag.autoUpdateEnabled;
      await updateSamanAgentSettingsApi(
        ag.installationId,
        { autoUpdateEnabled: nextEnabled },
        activeBranchId
      );
      feedback.toast(
        nextEnabled
          ? 'آپدیت خودکار سرویس Saman فعال شد (بررسی SHA-256 و بازگشت خودکار در صورت خطا).'
          : 'آپدیت خودکار سرویس Saman غیرفعال شد.',
        'success'
      );
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در تغییر وضعیت آپدیت خودکار.', 'error');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleTriggerSamanSelfUpdate = async (ag: SamanAgentRecord) => {
    setAgentBusyId(ag.installationId);
    try {
      await updateSamanAgentSettingsApi(
        ag.installationId,
        { requestSelfUpdate: true },
        activeBranchId
      );
      feedback.toast(
        'فرمان به‌روزرسانی سرویس Saman ثبت شد؛ در ضربان بعدی فایل‌ها با تأیید SHA-256 دریافت و سرویس ری‌استارت می‌شود.',
        'success'
      );
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ثبت فرمان به‌روزرسانی.', 'error');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleResetSamanCheckpoints = async (ag: SamanAgentRecord) => {
    setAgentBusyId(ag.installationId);
    try {
      await updateSamanAgentSettingsApi(
        ag.installationId,
        { resetCheckpoints: true },
        activeBranchId
      );
      await sendSamanAgentCommandApi(ag.installationId, 'sync_now', activeBranchId).catch(() => {});
      feedback.toast(
        'Checkpoint دریافت افزایشی بازنشانی شد و دستور دریافت مجدد اسناد در صف قرار گرفت.',
        'success'
      );
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در بازنشانی Checkpoint.', 'error');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleConfirmDeleteAgent = async () => {
    if (!deleteAgentTarget) return;
    setAgentBusyId(deleteAgentTarget.installationId);
    try {
      await deleteSamanAgentApi(deleteAgentTarget.installationId, activeBranchId);
      feedback.toast(`عامل ویندوزی «${deleteAgentTarget.label}» با موفقیت حذف شد.`, 'success');
      if (editingAgentId === deleteAgentTarget.installationId) {
        setEditingAgentId(null);
      }
      setDeleteAgentTarget(null);
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در حذف عامل ویندوزی Saman.', 'error');
    } finally {
      setAgentBusyId(null);
    }
  };

  const handleLoadSamplePayload = () => {
    const sampleItem = periodItems.find((i) => i.accountId) || periodItems[0];
    const sampleProd = periodProducts.find((p) => p.accountId) || periodProducts[0];
    const sampleSup = periodSuppliers[0];

    const itemCode = sampleItem?.accountId || sampleItem?.code || '112001';
    const prodCode = sampleProd?.accountId || sampleProd?.code || '114001';
    const supCode = sampleSup?.accountingCode || '600101';
    const dateStart = (activePeriod?.startDate || '1404/01/01').replace(/\//g, '');
    const numericDate = Number(dateStart) || 14040115;

    const sample: SamanIngestBatchPayload = {
      installationId: overview?.agents?.[0]?.installationId || 'saman-test',
      batchId: `test-${Date.now()}`,
      dateFormatHint: 'jalali_yyyymmdd',
      sanad: [
        { Code: 5001, number: 1201, temporary: 0, ref: '-خ44398', flags: 0 },
        { Code: 5002, number: 1202, temporary: 0, ref: '-ه9001', flags: 0 },
        { Code: 5003, number: 1203, temporary: 1, ref: '-خ44399', flags: 0 },
      ],
      radif: [
        {
          Serial: 90001,
          Code: 5001,
          Gorooh: 2,
          Kol: 112,
          Moin: 1,
          Id: 701,
          Sum: 14500000,
          Count: 50,
          Date: numericDate,
          Sharh: 'خرید مستقیم ماده اولیه نمونه از Saman',
          Unit: 1,
          Rtype: 0,
        },
        {
          Serial: 90002,
          Code: 5001,
          Gorooh: 2,
          Kol: 114,
          Moin: 1,
          Id: 702,
          Sum: 9600000,
          Count: 24,
          Date: numericDate,
          Sharh: 'خرید مستقیم محصول آماده فروش نمونه',
          Unit: 2,
          Rtype: 0,
        },
        {
          Serial: 90003,
          Code: 5001,
          Gorooh: 6,
          Kol: 601,
          Moin: 1,
          Id: 801,
          Sum: 24100000,
          Count: 0,
          Date: numericDate,
          Sharh: 'بستانکار تأمین‌کننده فاکتور -خ44398',
        },
        {
          Serial: 90004,
          Code: 5002,
          Gorooh: 12,
          Kol: 1201,
          Moin: 10,
          Id: 901,
          Sum: 4200000,
          Count: 0,
          Date: numericDate,
          Sharh: 'هزینه حمل و تعمیرات جاری (گروه ۱۲ - جدا از COGS)',
        },
        {
          Serial: 90005,
          Code: 5003,
          Gorooh: 2,
          Kol: 112,
          Moin: 1,
          Id: 701,
          Sum: 5000000,
          Count: 10,
          Date: numericDate,
          Sharh: 'سند موقت که نباید پردازش شود',
        },
      ],
      tafsili: [
        { id: 701, code: itemCode, name: sampleItem?.name || 'آرد نول نمونه' },
        { id: 702, code: prodCode, name: sampleProd?.name || 'نوشیدنی بطری آماده نمونه' },
        { id: 801, code: supCode, name: sampleSup?.name || 'پخش مواد غذایی نمونه' },
        { id: 901, code: '120101', name: 'هزینه حمل و نقل و نگهداری' },
      ],
      units: [
        { type: 1, Title: 'کیلوگرم', value: 1 },
        { type: 2, Title: 'عدد', value: 1 },
      ],
    };
    setTestJsonText(JSON.stringify(sample, null, 2));
  };

  const handleRunTestIngest = async (installationId: string) => {
    try {
      const parsed = JSON.parse(testJsonText) as SamanIngestBatchPayload;
      const res = await runSamanTestIngestApi(installationId, parsed, fallbackErpSnapshot, activeBranchId);
      const s = res.summary;
      feedback.success(
        `بسته آزمایشی در Staging ذخیره شد (جدید: ${toPersianDigits(String(s.insertedNew || 0))}، سند موقت حذف‌شده: ${toPersianDigits(String(s.temporaryExcluded || 0))}، نیازمند بررسی: ${toPersianDigits(String(s.needsReviewCount || 0))}). هیچ تغییری در ERP ایجاد نشد.`
      );
      await loadCurrentTabData('overview');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای دریافت آزمایشی (JSON را بررسی کنید).');
    }
  };

  // Deduplicated unmatched groups for the Matching Queue
  const unmatchedGroups = useMemo(() => {
    const rawMap = new Map<string, { tafsiliId: string; code: string; name: string; count: number }>();
    const prodMap = new Map<string, { tafsiliId: string; code: string; name: string; count: number }>();
    const supMap = new Map<string, { tafsiliId: string; code: string; name: string; count: number }>();

    for (const r of stagingRows) {
      if (r.entityType === 'purchase_raw_material' && !r.matchedErpEntityId && r.tafsiliId) {
        const cur = rawMap.get(r.tafsiliId);
        rawMap.set(r.tafsiliId, {
          tafsiliId: r.tafsiliId,
          code: r.tafsiliCode || '',
          name: r.tafsiliName || 'بدون عنوان',
          count: (cur?.count || 0) + 1,
        });
      }
      if (r.entityType === 'purchase_finished_product' && !r.matchedErpEntityId && r.tafsiliId) {
        const cur = prodMap.get(r.tafsiliId);
        prodMap.set(r.tafsiliId, {
          tafsiliId: r.tafsiliId,
          code: r.tafsiliCode || '',
          name: r.tafsiliName || 'بدون عنوان',
          count: (cur?.count || 0) + 1,
        });
      }
      if (r.supplierTafsiliId && !r.matchedErpSupplierId) {
        const cur = supMap.get(r.supplierTafsiliId);
        supMap.set(r.supplierTafsiliId, {
          tafsiliId: r.supplierTafsiliId,
          code: r.supplierCode || '',
          name: r.supplierName || 'تأمین‌کننده بدون عنوان',
          count: (cur?.count || 0) + 1,
        });
      }
    }

    return {
      rawMaterials: Array.from(rawMap.values()),
      purchasedProducts: Array.from(prodMap.values()),
      suppliers: Array.from(supMap.values()),
    };
  }, [stagingRows]);

  const handleConfirmManualMapping = async (
    samanKind: 'raw_material' | 'purchased_product' | 'supplier',
    tafsiliId: string,
    samanCode: string,
    samanName: string
  ) => {
    const key = `${samanKind}:${tafsiliId}`;
    const erpId = mappingSelections[key];
    if (!erpId) {
      feedback.warning('ابتدا معادل ERP را از لیست انتخاب کنید.');
      return;
    }

    let erpTargetType: 'item' | 'product' | 'supplier' = 'item';
    let erpTargetName = '';
    let erpAccountCode = '';
    if (samanKind === 'raw_material' || samanKind === 'purchased_product') {
      const it = periodItems.find((i) => i.id === erpId);
      if (!it) return;
      erpTargetType = 'item';
      erpTargetName = it.name;
      erpAccountCode = it.accountId || it.code || '';
    } else {
      const sp = periodSuppliers.find((s) => s.id === erpId);
      if (!sp) return;
      erpTargetType = 'supplier';
      erpTargetName = sp.name;
      erpAccountCode = sp.accountingCode || '';
    }

    try {
      const res = await saveSamanEntityMappingApi(
        {
          samanKind,
          samanTafsiliId: tafsiliId,
          samanCode,
          samanName,
          erpTargetType,
          erpTargetId: erpId,
          erpTargetName,
          erpAccountCode,
        },
        activeBranchId
      );
      feedback.success(
        `تطبیق با «${erpTargetName}» ثبت شد و روی ${toPersianDigits(String(res.updatedStagingCount))} ردیف staging اعمال گردید.`
      );
      await loadCurrentTabData('matching', true);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تطبیق.');
    }
  };

  const diagnoseUnmatchedItem = (samanCode: string, samanTafsiliId: string): string | null => {
    const normCode = normalizeSamanAccountingCode(samanCode);
    const numCode = /^\d+$/.test(normCode) ? normCode.replace(/^0+(?=\d)/, '') : normCode;
    if (!normCode && !samanTafsiliId) return 'کد حسابداری در فایل Saman خالی است.';

    const sameInActive = periodItems.filter((it) => {
      const a = normalizeSamanAccountingCode(it.accountId);
      const aNum = /^\d+$/.test(a) ? a.replace(/^0+(?=\d)/, '') : a;
      const c = normalizeSamanAccountingCode(it.code);
      const cNum = /^\d+$/.test(c) ? c.replace(/^0+(?=\d)/, '') : c;
      return Boolean(normCode) && (a === normCode || (numCode && aNum === numCode) || c === normCode || (numCode && cNum === numCode));
    });
    const activeMatches = sameInActive.filter((it) => it.isActive !== false);
    if (activeMatches.length > 1) {
      return `کد حسابداری تکراری در شناسنامه کالا (${toPersianDigits(String(activeMatches.length))} کالا: ${activeMatches.slice(0, 3).map((x) => x.name).join('، ')}) — لطفاً دستی انتخاب کنید.`;
    }
    const otherPeriodMatches = (db.items || []).filter((it) => {
      if (!it.periodId || it.periodId === activePeriodId) return false;
      const a = normalizeSamanAccountingCode(it.accountId);
      const aNum = /^\d+$/.test(a) ? a.replace(/^0+(?=\d)/, '') : a;
      return Boolean(normCode) && (a === normCode || (numCode && aNum === numCode));
    });
    if (sameInActive.length === 0 && otherPeriodMatches.length > 0) {
      return `این کد حسابداری فقط در دوره مالی دیگری ثبت شده و در دوره فعلی (${activePeriod?.name || activePeriodId}) موجود نیست.`;
    }
    return null;
  };

  const handleRematchStaging = async () => {
    setRematching(true);
    try {
      const res = await rematchSamanStagingApi(activePeriodId, erpCatalogSnapshot, activeBranchId);
      const ambNote =
        res.ambiguousItems && res.ambiguousItems.length > 0
          ? ` (${toPersianDigits(String(res.ambiguousItems.length))} کد تکراری در شناسنامه کالا نیازمند انتخاب دستی)`
          : '';
      feedback.success(
        `تطبیق مجدد انجام شد: ${toPersianDigits(String(res.totalChecked))} ردیف با ${toPersianDigits(String(res.erpItemsLoaded ?? periodItems.length))} کالا بررسی شد؛ ${toPersianDigits(String(res.matchedEntitiesCount))} کالا و ${toPersianDigits(String(res.matchedSuppliersCount))} تأمین‌کننده منطبق شدند.${ambNote}`
      );
      await loadCurrentTabData('matching', true);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای تطبیق مجدد.');
    } finally {
      setRematching(false);
    }
  };

  const handleApproveSelectedPrices = async () => {
    const itemsPayload = proposals
      .filter((p) => selectedProposals[p.stagingId]?.selected)
      .map((p) => {
        const cfg = selectedProposals[p.stagingId];
        return {
          stagingId: p.stagingId,
          applyToCurrentPrice: Boolean(cfg?.applyToCurrentPrice),
          allowOlderOverride: Boolean(cfg?.allowOlderOverride),
          allowAmbiguousOverride: Boolean(cfg?.allowAmbiguousOverride),
        };
      });

    if (itemsPayload.length === 0) {
      feedback.warning('حداقل یک ردیف برای تأیید انتخاب کنید.');
      return;
    }

    try {
      const res = await approveSamanPricesApi(
        {
          periodId: activePeriodId,
          items: itemsPayload,
          fallbackErp: fallbackErpSnapshot,
        },
        activeBranchId
      );

      // Reflect approved current-price updates immediately in local React db state
      if (res.erpPricesUpdated.length > 0) {
        const itemUpdates = new Map<string, number>();
        const prodUpdates = new Map<string, number>();
        for (const u of res.erpPricesUpdated) {
          if (u.erpTargetType === 'item') itemUpdates.set(u.erpTargetId, u.newPriceRial);
          else prodUpdates.set(u.erpTargetId, u.newPriceRial);
        }
        onUpdateDb({
          ...db,
          items: db.items.map((it) =>
            itemUpdates.has(it.id) ? { ...it, price: itemUpdates.get(it.id)! } : it
          ),
          products: db.products.map((pr) =>
            prodUpdates.has(pr.id) ? { ...pr, purchaseCost: prodUpdates.get(pr.id)! } : pr
          ),
        });
        if (onRefreshFromServer) {
          await onRefreshFromServer();
        }
      }

      setConfirmApproveModalOpen(false);
      feedback.success(
        `${toPersianDigits(String(res.approvedCount))} ردیف در تاریخچه قیمت خرید ثبت شد (${toPersianDigits(String(res.erpPricesUpdated.length))} قیمت جاری ERP به‌روزرسانی شد${res.skipped.length > 0 ? `، ${toPersianDigits(String(res.skipped.length))} مورد دارای هشدار رد شد` : ''}).`
      );
      await loadCurrentTabData('price_approval');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید قیمت‌ها.');
    }
  };

  const selectedProposalList = useMemo(
    () => proposals.filter((p) => selectedProposals[p.stagingId]?.selected),
    [proposals, selectedProposals]
  );

  const expensesTotalRial = useMemo(
    () =>
      stagingRows
        .filter((r) => r.entityType === 'expense' && !r.isTemporary && r.status !== 'rejected')
        .reduce((sum, r) => sum + Number(r.amountRial || 0), 0),
    [stagingRows]
  );

  const purchasesTotalRial = useMemo(
    () =>
      stagingRows
        .filter(
          (r) =>
            (r.entityType === 'purchase_raw_material' || r.entityType === 'purchase_finished_product') &&
            !r.isTemporary &&
            r.status !== 'rejected'
        )
        .reduce((sum, r) => sum + Number(r.amountRial || 0), 0),
    [stagingRows]
  );

  const filteredPriceHistory = useMemo(() => {
    const q = priceHistorySearch.trim().toLowerCase();
    if (!q) return priceHistory;
    return priceHistory.filter((h) =>
      [
        h.erpTargetName,
        h.erpAccountId,
        h.sanadRef,
        h.sanadCode,
        h.supplierName,
        h.supplierCode,
        h.purchaseDateJalali,
        h.approvedBy,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q))
    );
  }, [priceHistory, priceHistorySearch]);

  const handleApprovePurchaseRow = async (row: SamanStagingRow, confirmedNegative = false) => {
    if (row.amountRial !== null && row.amountRial < 0 && !confirmedNegative) {
      setNegativeApproveTarget(row);
      return;
    }
    try {
      await updateSamanStagingStatusApi(
        row.id,
        'approved',
        confirmedNegative ? 'تأیید صریح مبلغ منفی توسط کاربر' : 'تأیید دستی توسط کاربر',
        activeBranchId,
        confirmedNegative
      );
      feedback.success(
        confirmedNegative
          ? 'ردیف خرید با مبلغ منفی پس از تأیید صریح شما ثبت و تأیید شد.'
          : 'ردیف خرید با موفقیت تأیید شد.'
      );
      setNegativeApproveTarget(null);
      await loadCurrentTabData('purchases');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید ردیف.');
    }
  };

  const tabs: TabOption<SamanSubTab>[] = [
    { id: 'dashboard', label: 'داشبورد تحلیلی', icon: LayoutDashboard },
    { id: 'overview', label: 'وضعیت اتصال و کنترل سرویس', icon: Activity },
    { id: 'documents', label: 'گزارش اسناد حسابداری', icon: FileText },
    { id: 'account_tree', label: 'درخت سرفصل‌های سامان', icon: FolderTree },
    { id: 'personel', label: 'گزارش پرسنل سامان', icon: Users },
    {
      id: 'matching',
      label: 'صف تطبیق',
      icon: Link2,
      count: (overview?.counts.unmatchedEntities || 0) + (overview?.counts.unmatchedSuppliers || 0),
    },
    {
      id: 'purchases',
      label: 'گزارش خرید مستقیم',
      icon: ShoppingCart,
      count: (overview?.counts.purchasesRaw || 0) + (overview?.counts.purchasesFinished || 0),
    },
    { id: 'price_approval', label: 'تأیید و بروزرسانی قیمت', icon: TrendingUp },
    {
      id: 'price_history',
      label: 'تاریخچه قیمت‌های تأییدشده',
      icon: History,
      count: overview?.counts.priceHistoryCount || 0,
    },
    {
      id: 'expenses',
      label: 'گزارش هزینه‌ها (گروه ۱۲)',
      icon: Receipt,
      count: overview?.counts.expenses || 0,
    },
    { id: 'coa_reference', label: 'کدینگ مرجع سامان', icon: Database },
    { id: 'transfer_prep', label: 'آمادگی انتقال به دفترکل', icon: ArrowRightLeft },
    { id: 'logs', label: 'تاریخچه عملیات و خطاها', icon: ClipboardList },
  ];

  const counts = overview?.counts;

  return (
    <div className="space-y-5 pb-12 text-right font-sans" dir="rtl">
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<FileSpreadsheet className="w-5 h-5" />}
          title="مدیریت اطلاعات حسابداری Saman (.sda)"
          subtitle="اتصال مستقل فقط‌خواندنی فایل‌های .sda حسابداری Saman · جداسازی کامل از صندوق سپیدار · مبالغ به ریال"
          periodName={activePeriod?.name || activePeriodId}
          metaItems={[overview?.branchName || activeBranchId, 'مبدأ: saman']}
          actions={
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadCurrentTabData(subTab)}
              disabled={loading}
            >
              بروزرسانی
            </ErpButton>
          }
        />

        <ModulePrimaryTabs
          moduleId="saman_accounting"
          tabs={tabs}
          activeTab={subTab}
          onChange={(next) => setSubTab(next)}
        />
      </div>

      {loadError && (
        <div className="rounded-2xl border border-rose-200 dark:border-rose-900/60 bg-rose-50/90 dark:bg-rose-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <p className="text-xs font-bold text-rose-900 dark:text-rose-200 leading-6">
              {loadError}
            </p>
          </div>
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadCurrentTabData(subTab)}
            disabled={loading}
          >
            تلاش مجدد
          </ErpButton>
        </div>
      )}

      {/* KPI SUMMARY STRIP */}
      <KpiStrip
        items={[
          {
            label: 'خرید مواد اولیه (۱۱۲)',
            value: toPersianDigits(String(counts?.purchasesRaw || 0)),
            sublabel: 'ردیف در Staging',
            tone: 'info',
          },
          {
            label: 'خرید محصولات آماده (۱۱۴)',
            value: toPersianDigits(String(counts?.purchasesFinished || 0)),
            sublabel: 'ردیف در Staging',
            tone: 'default',
          },
          {
            label: 'هزینه‌های جداگانه (گروه ۱۲)',
            value: toPersianDigits(String(counts?.expenses || 0)),
            sublabel: 'مجزا از COGS',
            tone: 'warning',
          },
          {
            label: 'نیازمند بررسی / تطبیق‌نشده',
            value: toPersianDigits(
              String((counts?.needsReviewCount || 0) + (counts?.unmatchedEntities || 0))
            ),
            sublabel: `تاریخچه تأییدشده: ${toPersianDigits(String(counts?.priceHistoryCount || 0))}`,
            tone: (counts?.needsReviewCount || 0) > 0 ? 'danger' : 'success',
          },
        ]}
      />

      {/* ==================== TAB 0: ANALYTICAL DASHBOARD ==================== */}
      {subTab === 'dashboard' && (
        <SamanDashboardTab
          dashboard={dashboard}
          loading={loading}
          monthFilter={dashboardMonth}
          dateFrom={dashboardDateFrom}
          dateTo={dashboardDateTo}
          onChangeMonth={(m) => setDashboardMonth(m)}
          onChangeDateFrom={setDashboardDateFrom}
          onChangeDateTo={setDashboardDateTo}
          onApplyFilter={() => void loadCurrentTabData('dashboard')}
          onResetFilter={() => {
            setDashboardMonth(0);
            setDashboardDateFrom('');
            setDashboardDateTo('');
            setTimeout(() => void loadCurrentTabData('dashboard'), 0);
          }}
          onNavigateTab={(t) => setSubTab(t)}
        />
      )}

      {/* ==================== TAB 1: OVERVIEW, AGENT & BRANCH/PERIOD BINDING ==================== */}
      {subTab === 'overview' && (
        <div className="space-y-5">
          {/* Isolation & Safety Guarantee Banner */}
          <div className="rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-xs sm:text-sm font-black text-indigo-950 dark:text-indigo-100">
                  دریافت فقط‌خواندنی و ایزوله (بدون تغییر خودکار در ERP)
                </h3>
                <p className="text-[11px] text-indigo-800/90 dark:text-indigo-300 leading-5">
                  عامل ویندوزی Saman فایل <span className="font-mono font-bold">.sda</span> را فقط‌خواندنی باز کرده و فقط ستون‌های مجاز را با HTTPS خروجی به جداول مستقل Staging می‌فرستد. شامل ویزارد راه‌اندازی (<span className="font-mono">setup-wizard.bat</span>)، شروع/توقف سرویس و آپدیت از راه دور امن SHA-256 است.
                </p>
                {overview?.serverAgentRelease && (
                  <p className="text-[11px] font-mono text-indigo-900/80 dark:text-indigo-300/90">
                    نسخه بسته آماده روی سرور ERP:{' '}
                    <strong>
                      v{overview.serverAgentRelease.version} (#{overview.serverAgentRelease.buildHash})
                    </strong>{' '}
                    — تأیید SHA-256 و بازگشت خودکار در صورت خطا
                  </p>
                )}
              </div>
            </div>
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<Download className="w-4 h-4" />}
              onClick={async () => {
                try {
                  const res = await downloadSamanAgentZip(undefined, activeBranchId);
                  feedback.toast(`بسته ${res.filename} با موفقیت دانلود شد.`, 'success');
                } catch (err: any) {
                  feedback.toast(err?.message || 'خطا در دانلود بسته عامل ویندوزی Saman.', 'error');
                }
              }}
            >
              دانلود بسته عامل ویندوزی Saman (.zip)
            </ErpButton>
          </div>

          {/* One-Time API Key Banner */}
          {issuedSecret && (
            <div className="rounded-2xl border-2 border-emerald-400 dark:border-emerald-700 bg-emerald-50 dark:bg-emerald-950/50 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-900 dark:text-emerald-200 font-black text-xs sm:text-sm">
                  <KeyRound className="w-4 h-4" />
                  <span>کلید API اختصاصی نصب {issuedSecret.installationId} (نمایش یک‌باره)</span>
                </div>
                <button
                  type="button"
                  onClick={() => setIssuedSecret(null)}
                  className="text-xs font-bold text-emerald-700 dark:text-emerald-300 underline cursor-pointer"
                >
                  بستن
                </button>
              </div>
              <p className="text-[11px] text-emerald-800 dark:text-emerald-300">{issuedSecret.notice}</p>
              <div className="flex flex-wrap items-center gap-2">
                <code
                  className="flex-1 min-w-[240px] px-3 py-2 rounded-xl bg-white dark:bg-slate-950 border border-emerald-300 dark:border-emerald-800 text-xs font-mono text-left select-all text-slate-900 dark:text-emerald-300"
                  dir="ltr"
                >
                  {issuedSecret.rawApiKey}
                </code>
                <ErpButton
                  variant="primary"
                  size="sm"
                  icon={<Copy className="w-3.5 h-3.5" />}
                  onClick={() => {
                    navigator.clipboard?.writeText(issuedSecret.rawApiKey);
                    feedback.success('کلید API کپی شد. آن را از طریق set-api-key.bat در DPAPI ویندوز ثبت کنید.');
                  }}
                >
                  کپی کلید
                </ErpButton>
              </div>
            </div>
          )}

          {/* Create New Installation Card */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-rose-500" />
              تعریف نصب جدید عامل ویندوزی Saman
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">عنوان نصب / سیستم</label>
                <input
                  type="text"
                  value={newAgentLabel}
                  onChange={(e) => setNewAgentLabel(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                  placeholder="مثلاً: سیستم حسابداری شعبه مرکزی"
                />
              </div>
              <div className="md:col-span-2">
                <label className="block text-[11px] font-bold text-slate-500 mb-1">مسیر فایل اصلی .sda روی ویندوز</label>
                <input
                  type="text"
                  dir="ltr"
                  value={newAgentPath}
                  onChange={(e) => setNewAgentPath(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left"
                  placeholder="C:\Saman\Data\Gattan.sda"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">قالب عددی تاریخ radif.Date</label>
                <select
                  value={newAgentDateHint}
                  onChange={(e) => setNewAgentDateHint(e.target.value as SamanDateFormatHint)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                >
                  <option value="auto">تشخیص محافظه‌کارانه خودکار (توصیه‌شده)</option>
                  <option value="jalali_yyyymmdd">عدد شمسی YYYYMMDD (مثلاً 14040115)</option>
                  <option value="ole_serial">عدد تاریخ OLE/Access (مثلاً 45750)</option>
                  <option value="gregorian_yyyymmdd">عدد میلادی YYYYMMDD (مثلاً 20250404)</option>
                  <option value="jalali_slash">متن شمسی YYYY/MM/DD</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end">
              <ErpButton variant="primary" size="sm" icon={<Plus className="w-4 h-4" />} onClick={handleCreateAgent}>
                ایجاد نصب و صدور کلید API
              </ErpButton>
            </div>
          </div>

          {/* Registered Agents List */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Database className="w-4 h-4 text-indigo-500" />
                عوامل ویندوزی Saman متصل‌شده ({toPersianDigits(String(overview?.agents.length || 0))})
              </h3>
              <button
                type="button"
                onClick={() => setShowTestPanel((prev) => !prev)}
                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
              >
                {showTestPanel ? 'بستن پنل آزمایش Staging' : 'آزمایش دریافت آزمایشی به Staging'}
              </button>
            </div>

            {(!overview?.agents || overview.agents.length === 0) ? (
              <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl">
                هنوز عامل ویندوزی Saman ثبت نشده است. از فرم بالا نصب جدید ایجاد کرده و سپس شعبه و دوره مالی آن را تأیید کنید.
              </div>
            ) : (
              <div className="space-y-3">
                {overview.agents.map((ag) => (
                  <div
                    key={ag.installationId}
                    className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 space-y-3"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-black text-slate-900 dark:text-slate-100">{ag.label}</span>
                          <StatusText tone={ag.online ? 'success' : 'neutral'}>
                            {ag.online ? 'آنلاین' : 'آفلاین'}
                          </StatusText>
                          <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                            {ag.installationId}
                          </span>
                          {ag.branchConfirmed ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" /> شعبه تأییدشده: {ag.branchName || ag.branchId}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/35">
                              <AlertTriangle className="w-3 h-3" /> در انتظار تأیید شعبه (دریافت مسدود)
                            </span>
                          )}
                          {ag.isPaused && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                              متوقف‌شده (Paused)
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-600 dark:text-slate-400 flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            فایل .sda: <strong className="font-mono">{ag.sdaFilePath || 'تعیین نشده'}</strong>
                          </span>
                          <span>
                            دوره فعال: <strong>{ag.periodName || ag.periodId || 'انتخاب نشده'}</strong>
                          </span>
                          <span>
                            بازه انتقال اسناد:{' '}
                            <strong className="font-mono text-indigo-700 dark:text-indigo-300">
                              {ag.periodStartDate || ag.periodEndDate
                                ? `${toPersianDigits(ag.periodStartDate || 'ابتدا')} تا ${toPersianDigits(ag.periodEndDate || 'انتها')}`
                                : 'بدون محدودیت تاریخ (همه اسناد)'}
                            </strong>
                          </span>
                          <span>
                            درایور: <strong>{ag.driverInfo || 'در انتظار اولین ارتباط'}</strong>
                          </span>
                          <span>
                            بازه همگام‌سازی: <strong>هر {toPersianDigits(String(ag.syncIntervalSec || 300))} ثانیه</strong>
                          </span>
                        </div>
                        <div className="text-[10px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                          <span>
                            آخرین Heartbeat:{' '}
                            {ag.lastHeartbeatAt ? new Date(ag.lastHeartbeatAt).toLocaleString('fa-IR') : 'هنوز متصل نشده'}
                          </span>
                          <span>
                            آخرین دریافت موفق:{' '}
                            {ag.lastSyncSuccessAt ? new Date(ag.lastSyncSuccessAt).toLocaleString('fa-IR') : '—'}
                          </span>
                          <span>پیشوند کلید: {ag.apiKeyPrefix}***</span>
                          {ag.machineName && <span className="font-mono">Host: {ag.machineName}</span>}
                          {ag.agentVersion && (
                            <span className="font-mono">
                              v{ag.agentVersion}
                              {ag.agentBuildHash ? ` (#${ag.agentBuildHash})` : ''}
                            </span>
                          )}
                        </div>
                        {ag.lastSyncError && (
                          <div className="text-[11px] text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800/60 rounded-xl px-3 py-1.5 mt-1">
                            آخرین خطا: {ag.lastSyncError}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <ErpButton
                          variant="primary"
                          size="sm"
                          onClick={() => startEditingBinding(ag)}
                        >
                          تنظیم و تأیید شعبه / دوره
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<RefreshCw className="w-3.5 h-3.5" />}
                          onClick={() => void handleAgentCommand(ag.installationId, 'sync_now')}
                          disabled={!ag.branchConfirmed || agentBusyId === ag.installationId}
                        >
                          اجرای دستی دریافت
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          onClick={() => void handleAgentCommand(ag.installationId, 'test_connection')}
                          disabled={agentBusyId === ag.installationId}
                        >
                          آزمایش اتصال
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={ag.isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
                          onClick={() => void handleAgentCommand(ag.installationId, ag.isPaused ? 'resume' : 'pause')}
                          disabled={agentBusyId === ag.installationId}
                        >
                          {ag.isPaused ? 'شروع سرویس' : 'توقف سرویس'}
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                          onClick={() => void handleResetSamanCheckpoints(ag)}
                          disabled={!ag.branchConfirmed || agentBusyId === ag.installationId}
                        >
                          بازنشانی Checkpoint
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<KeyRound className="w-3.5 h-3.5" />}
                          onClick={() => void handleRotateKey(ag.installationId)}
                          disabled={agentBusyId === ag.installationId}
                        >
                          چرخش کلید
                        </ErpButton>
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<Download className="w-3.5 h-3.5" />}
                          onClick={async () => {
                            try {
                              const res = await downloadSamanAgentZip(
                                { installationId: ag.installationId, sdaFilePath: ag.sdaFilePath },
                                activeBranchId
                              );
                              feedback.toast(`بسته تنظیم‌شده (${res.filename}) با موفقیت دانلود شد.`, 'success');
                            } catch (err: any) {
                              feedback.toast(err?.message || 'خطا در دانلود بسته عامل ویندوزی Saman.', 'error');
                            }
                          }}
                        >
                          دانلود بسته تنظیم‌شده
                        </ErpButton>
                        {isAdmin && (
                          <ErpButton
                            variant="danger-subtle"
                            size="sm"
                            icon={<Trash2 className="w-3.5 h-3.5" />}
                            disabled={agentBusyId === ag.installationId}
                            onClick={() => setDeleteAgentTarget(ag)}
                          >
                            حذف عامل
                          </ErpButton>
                        )}
                      </div>
                    </div>

                    {/* Remote Secure Auto-Update Strip (Parity with Sepidar Windows Service) */}
                    {(() => {
                      const serverRel = overview?.serverAgentRelease;
                      const serverHash = serverRel?.buildHash || null;
                      const agentHash = ag.agentBuildHash || null;
                      const isUpToDate = Boolean(serverHash && agentHash && serverHash === agentHash);
                      const needsUpdate = Boolean(serverHash && (!agentHash || serverHash !== agentHash));
                      const lastHbMs = ag.lastHeartbeatAt ? new Date(ag.lastHeartbeatAt).getTime() : 0;
                      const lastUpdMs = ag.lastUpdatedAt ? new Date(ag.lastUpdatedAt).getTime() : 0;
                      const restartAlreadyCompleted =
                        ag.lastUpdateStatus === 'restarting' &&
                        ag.online &&
                        isUpToDate &&
                        (!lastUpdMs || lastHbMs - lastUpdMs >= 5000);
                      const effectiveUpdateStatus = restartAlreadyCompleted ? 'updated' : ag.lastUpdateStatus;
                      const effectiveUpdateMessage = restartAlreadyCompleted
                        ? 'راه‌اندازی مجدد سرویس تکمیل شد و آخرین نسخه فعال است.'
                        : ag.lastUpdateMessage;

                      const updateTone =
                        effectiveUpdateStatus === 'updated'
                          ? 'success'
                          : effectiveUpdateStatus === 'failed' || effectiveUpdateStatus === 'rolled_back'
                          ? 'danger'
                          : effectiveUpdateStatus === 'restarting' || effectiveUpdateStatus === 'downloading'
                          ? 'info'
                          : 'neutral';
                      const updateLabelFa =
                        effectiveUpdateStatus === 'updated'
                          ? 'به‌روزرسانی موفق'
                          : effectiveUpdateStatus === 'restarting'
                          ? 'در حال راه‌اندازی مجدد'
                          : effectiveUpdateStatus === 'downloading'
                          ? 'در حال دریافت بسته'
                          : effectiveUpdateStatus === 'rolled_back'
                          ? 'بازگشت خودکار (Rollback)'
                          : effectiveUpdateStatus === 'failed'
                          ? 'خطا در به‌روزرسانی'
                          : null;

                      return (
                        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 text-xs">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <DownloadCloud className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                              <span className="font-bold text-slate-800 dark:text-slate-200">
                                به‌روزرسانی از راه دور سرویس ویندوزی Saman:
                              </span>
                              {isUpToDate ? (
                                <StatusText tone="success">همگام با آخرین نسخه سرور</StatusText>
                              ) : needsUpdate ? (
                                <StatusText tone="warning">
                                  نسخه جدید روی سرور آماده است (v{serverRel?.version} · #{serverHash})
                                </StatusText>
                              ) : (
                                <StatusText tone="neutral">در انتظار گزارش نسخه عامل</StatusText>
                              )}
                              <StatusText tone={ag.autoUpdateEnabled ? 'success' : 'neutral'}>
                                {ag.autoUpdateEnabled ? 'آپدیت خودکار: فعال' : 'آپدیت خودکار: غیرفعال'}
                              </StatusText>
                              {ag.forceUpdateRequestedAt && (
                                <StatusText tone="info">فرمان به‌روزرسانی در صف ضربان بعدی</StatusText>
                              )}
                              {updateLabelFa && <StatusText tone={updateTone}>{updateLabelFa}</StatusText>}
                            </div>
                            {(effectiveUpdateMessage || ag.lastUpdatedAt) && (
                              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                                {effectiveUpdateMessage || 'آخرین وضعیت به‌روزرسانی ثبت شد.'}
                                {ag.lastUpdatedAt ? ` (${new Date(ag.lastUpdatedAt).toLocaleString('fa-IR')})` : ''}
                              </p>
                            )}
                          </div>

                          {isAdmin && (
                            <div className="flex flex-wrap items-center gap-2 shrink-0">
                              <ErpButton
                                size="sm"
                                variant="secondary"
                                disabled={agentBusyId === ag.installationId}
                                onClick={() => void handleToggleSamanAutoUpdate(ag)}
                              >
                                {ag.autoUpdateEnabled ? 'غیرفعال‌سازی آپدیت خودکار' : 'فعال‌سازی آپدیت خودکار'}
                              </ErpButton>
                              <ErpButton
                                size="sm"
                                variant={needsUpdate ? 'primary' : 'secondary'}
                                disabled={agentBusyId === ag.installationId || !serverRel}
                                icon={<DownloadCloud className="w-3.5 h-3.5" />}
                                onClick={() => void handleTriggerSamanSelfUpdate(ag)}
                              >
                                به‌روزرسانی سرویس سامان
                              </ErpButton>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Direct Editable Transfer Date Range Strip */}
                    {(() => {
                      const draft = getAgentDateDraft(ag);
                      const isDirty =
                        (draft.startDate.trim() || '') !== (ag.periodStartDate || '') ||
                        (draft.endDate.trim() || '') !== (ag.periodEndDate || '');
                      return (
                        <div className="p-3 rounded-xl border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/50 dark:bg-indigo-950/20 space-y-2.5 text-xs">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="font-bold text-slate-800 dark:text-slate-100">
                              تنظیم بازه تاریخ انتقال اسناد (شروع و پایان انتقال)
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {activePeriod && (activePeriod.startDate || activePeriod.endDate) && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    patchAgentDateDraft(ag, {
                                      startDate: activePeriod.startDate || '',
                                      endDate: activePeriod.endDate || '',
                                    })
                                  }
                                  className="px-2 py-1 rounded-lg text-[10px] font-bold border border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900/40 cursor-pointer"
                                >
                                  تطبیق با دوره فعال ({toPersianDigits(activePeriod.startDate || '—')} تا{' '}
                                  {toPersianDigits(activePeriod.endDate || '—')})
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => patchAgentDateDraft(ag, { startDate: '', endDate: '' })}
                                className="px-2 py-1 rounded-lg text-[10px] font-bold border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                              >
                                حذف محدودیت تاریخ
                              </button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-end">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                                تاریخ شروع انتقال (شمسی)
                              </label>
                              <input
                                type="text"
                                dir="ltr"
                                value={draft.startDate}
                                onChange={(e) => patchAgentDateDraft(ag, { startDate: e.target.value })}
                                placeholder="1405/01/01"
                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-400 mb-1">
                                تاریخ پایان انتقال (شمسی)
                              </label>
                              <input
                                type="text"
                                dir="ltr"
                                value={draft.endDate}
                                onChange={(e) => patchAgentDateDraft(ag, { endDate: e.target.value })}
                                placeholder="1405/12/29"
                                className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono text-left"
                              />
                            </div>
                            <label className="flex items-center gap-2 text-[11px] font-bold text-slate-700 dark:text-slate-300 cursor-pointer py-1.5">
                              <input
                                type="checkbox"
                                checked={draft.resetAndSync}
                                onChange={(e) => patchAgentDateDraft(ag, { resetAndSync: e.target.checked })}
                                className="h-4 w-4 rounded text-indigo-600"
                              />
                              <span>بازنشانی Checkpoint و دریافت مجدد</span>
                            </label>
                            <div className="flex justify-end">
                              <ErpButton
                                size="sm"
                                variant={isDirty ? 'primary' : 'secondary'}
                                disabled={agentBusyId === ag.installationId}
                                onClick={() => void handleSaveTransferDateRange(ag)}
                              >
                                ذخیره بازه انتقال
                              </ErpButton>
                            </div>
                          </div>
                        </div>
                      );
                    })()}

                    {/* Inline Branch & Period Binding Form */}
                    {editingAgentId === ag.installationId && (
                      <div className="mt-3 pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3 bg-white dark:bg-slate-900 p-4 rounded-xl">
                        <h4 className="text-xs font-black text-slate-800 dark:text-slate-100">
                          اتصال ثابت شعبه ERP و بازه دوره مالی برای {ag.installationId}
                        </h4>
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">شعبه ERP (ثابت سمت سرور)</label>
                            <select
                              value={bindBranchId}
                              onChange={(e) => setBindBranchId(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                            >
                              {branches.map((b) => (
                                <option key={b.id} value={b.id}>
                                  {b.name} ({b.id})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">دوره مالی ERP</label>
                            <select
                              value={bindPeriodId}
                              onChange={(e) => {
                                const pid = e.target.value;
                                setBindPeriodId(pid);
                                const found = periods.find((p) => p.id === pid);
                                if (found) {
                                  setBindStartDate(found.startDate || '');
                                  setBindEndDate(found.endDate || '');
                                }
                              }}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                            >
                              {periods.map((p) => (
                                <option key={p.id} value={p.id}>
                                  {p.name} ({p.id})
                                </option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">قالب عددی تاریخ radif.Date</label>
                            <select
                              value={bindDateHint}
                              onChange={(e) => setBindDateHint(e.target.value as SamanDateFormatHint)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                            >
                              <option value="auto">تشخیص محافظه‌کارانه خودکار</option>
                              <option value="jalali_yyyymmdd">شمسی عددی YYYYMMDD</option>
                              <option value="ole_serial">عدد تاریخ OLE / Access</option>
                              <option value="gregorian_yyyymmdd">میلادی عددی YYYYMMDD</option>
                              <option value="jalali_slash">متن شمسی YYYY/MM/DD</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">تاریخ شروع انتقال اسناد (شمسی)</label>
                            <input
                              type="text"
                              dir="ltr"
                              value={bindStartDate}
                              onChange={(e) => setBindStartDate(e.target.value)}
                              placeholder="1405/01/01"
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">تاریخ پایان انتقال اسناد (شمسی)</label>
                            <input
                              type="text"
                              dir="ltr"
                              value={bindEndDate}
                              onChange={(e) => setBindEndDate(e.target.value)}
                              placeholder="1405/12/29"
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">مسیر فایل .sda</label>
                            <input
                              type="text"
                              dir="ltr"
                              value={bindSdaPath}
                              onChange={(e) => setBindSdaPath(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-bold text-slate-500 mb-1">
                              بازه همگام‌سازی خودکار (ثانیه)
                            </label>
                            <input
                              type="number"
                              min={60}
                              max={86400}
                              dir="ltr"
                              value={bindIntervalSec}
                              onChange={(e) => setBindIntervalSec(Number(e.target.value) || 300)}
                              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left"
                            />
                          </div>
                        </div>

                        <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={bindConfirmChecked}
                            onChange={(e) => setBindConfirmChecked(e.target.checked)}
                            className="mt-0.5 h-4 w-4 rounded text-rose-600"
                          />
                          <span className="text-xs font-bold text-amber-950 dark:text-amber-200 leading-5">
                            تأیید می‌کنم این نصب Saman و فایل <span className="font-mono">{bindSdaPath || '.sda'}</span> دقیقاً متعلق به شعبه انتخاب‌شده است و سرور باید تمام اسناد این عامل را صرفاً برای همین Branch ID بپذیرد.
                          </span>
                        </label>

                        <div className="flex justify-end gap-2">
                          <ErpButton variant="secondary" size="sm" onClick={() => setEditingAgentId(null)}>
                            انصراف
                          </ErpButton>
                          <ErpButton variant="primary" size="sm" onClick={handleSaveBinding}>
                            ذخیره و تأیید اتصال شعبه
                          </ErpButton>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* Safe Test Ingest Panel (Staging Only) */}
            {showTestPanel && overview?.agents && overview.agents.length > 0 && (
              <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-black text-slate-800 dark:text-slate-100">
                      آزمایش امن ورود بسته Saman به Staging (بدون تغییر در ERP)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      برای بررسی تبدیل تاریخ، حذف اسناد موقت، تفکیک ۱۱۲/۱۱۴ و گروه ۱۲ می‌توانید خروجی JSON اسکریپت reader یا بسته نمونه را در Staging تست کنید.
                    </p>
                  </div>
                  <ErpButton variant="secondary" size="sm" onClick={handleLoadSamplePayload}>
                    بارگذاری بسته نمونه مطابق کدهای دوره فعلی
                  </ErpButton>
                </div>
                <textarea
                  dir="ltr"
                  rows={8}
                  value={testJsonText}
                  onChange={(e) => setTestJsonText(e.target.value)}
                  placeholder='{"sanad":[...],"radif":[...],"tafsili":[...],"units":[...]}'
                  className="w-full p-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-950 text-emerald-300 font-mono text-[11px]"
                />
                <div className="flex justify-end gap-2">
                  {overview.agents
                    .filter((a) => a.branchConfirmed)
                    .map((a) => (
                      <ErpButton
                        key={a.installationId}
                        variant="primary"
                        size="sm"
                        onClick={() => void handleRunTestIngest(a.installationId)}
                        disabled={!testJsonText.trim()}
                      >
                        ارسال به Staging برای «{a.label}»
                      </ErpButton>
                    ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 2: MANUAL MATCHING QUEUE ==================== */}
      {subTab === 'matching' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-amber-950 dark:text-amber-200 leading-6">
              <strong>قاعده تطبیق قطعی:</strong> تطبیق خودکار برای هر دو گروه خرید <strong>کل ۱۱۲ (مواد اولیه)</strong> و <strong>کل ۱۱۴ (محصولات خریداری‌شده)</strong> با <strong>شناسنامه کالا (مدیریت کالا و انبارگردانی)</strong> بر اساس کد حسابداری (<span className="font-mono">Item.accountId</span> / <span className="font-mono">Item.code</span>) و برای تأمین‌کنندگان گروه ۶ بر اساس <span className="font-mono">Supplier.accountingCode</span> انجام می‌شود. در صورت افزودن یا اصلاح کد در شناسنامه کالا، روی دکمه تطبیق مجدد کلیک کنید.
            </div>
            <ErpButton
              variant="primary"
              size="sm"
              className="shrink-0"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${rematching ? 'animate-spin' : ''}`} />}
              disabled={rematching}
              onClick={() => void handleRematchStaging()}
            >
              تطبیق مجدد خودکار با شناسنامه کالا
            </ErpButton>
          </div>

          {/* 1. Unmatched Raw Materials (112) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              مواد اولیه تطبیق‌نشده (گروه ۲ / کل ۱۱۲ ← شناسنامه کالا) ({toPersianDigits(String(unmatchedGroups.rawMaterials.length))})
            </h3>
            {unmatchedGroups.rawMaterials.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">ماده اولیه تطبیق‌نشده‌ای در Staging وجود ندارد.</div>
            ) : (
              <div className="space-y-2">
                {unmatchedGroups.rawMaterials.map((g) => {
                  const key = `raw_material:${g.tafsiliId}`;
                  const diag = diagnoseUnmatchedItem(g.code, g.tafsiliId);
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60"
                    >
                      <div className="text-xs space-y-0.5">
                        <div className="font-black text-slate-900 dark:text-slate-100">{g.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          تفصیلی ID: {toPersianDigits(g.tafsiliId)} · کد حسابداری Saman: {toPersianDigits(g.code || '—')} · {toPersianDigits(String(g.count))} ردیف
                        </div>
                        {diag && (
                          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                            {diag}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <SearchableSelect
                          options={itemSelectOptions}
                          value={mappingSelections[key] || ''}
                          onChange={(val) => setMappingSelections((prev) => ({ ...prev, [key]: val }))}
                          placeholder="جستجو و انتخاب کالا از شناسنامه کالا..."
                          searchPlaceholder="جستجوی فارسی نام، کد حسابداری یا کد کالا..."
                          className="w-[280px] sm:w-[320px]"
                        />
                        <ErpButton
                          variant="primary"
                          size="sm"
                          onClick={() => void handleConfirmManualMapping('raw_material', g.tafsiliId, g.code, g.name)}
                        >
                          تأیید تطبیق
                        </ErpButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 2. Unmatched Purchased Finished Products (114) -> شناسنامه کالا (Item) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              محصولات خریداری‌شده تطبیق‌نشده (گروه ۲ / کل ۱۱۴ ← شناسنامه کالا) ({toPersianDigits(String(unmatchedGroups.purchasedProducts.length))})
            </h3>
            {unmatchedGroups.purchasedProducts.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">محصول خریداری تطبیق‌نشده‌ای وجود ندارد.</div>
            ) : (
              <div className="space-y-2">
                {unmatchedGroups.purchasedProducts.map((g) => {
                  const key = `purchased_product:${g.tafsiliId}`;
                  const diag = diagnoseUnmatchedItem(g.code, g.tafsiliId);
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60"
                    >
                      <div className="text-xs space-y-0.5">
                        <div className="font-black text-slate-900 dark:text-slate-100">{g.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          تفصیلی ID: {toPersianDigits(g.tafsiliId)} · کد حسابداری Saman: {toPersianDigits(g.code || '—')} · {toPersianDigits(String(g.count))} ردیف
                        </div>
                        {diag && (
                          <div className="text-[11px] font-bold text-amber-700 dark:text-amber-400">
                            {diag}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        <SearchableSelect
                          options={itemSelectOptions}
                          value={mappingSelections[key] || ''}
                          onChange={(val) => setMappingSelections((prev) => ({ ...prev, [key]: val }))}
                          placeholder="جستجو و انتخاب کالا از شناسنامه کالا..."
                          searchPlaceholder="جستجوی فارسی نام، کد حسابداری یا کد کالا..."
                          className="w-[280px] sm:w-[320px]"
                        />
                        <ErpButton
                          variant="primary"
                          size="sm"
                          onClick={() => void handleConfirmManualMapping('purchased_product', g.tafsiliId, g.code, g.name)}
                        >
                          تأیید تطبیق
                        </ErpButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3. Unmatched Suppliers (Gorooh 6) */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
              تأمین‌کنندگان تطبیق‌نشده (گروه ۶ ← تأمین‌کنندگان ERP) ({toPersianDigits(String(unmatchedGroups.suppliers.length))})
            </h3>
            {unmatchedGroups.suppliers.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 text-center">تأمین‌کننده تطبیق‌نشده‌ای وجود ندارد.</div>
            ) : (
              <div className="space-y-2">
                {unmatchedGroups.suppliers.map((g) => {
                  const key = `supplier:${g.tafsiliId}`;
                  return (
                    <div
                      key={key}
                      className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60"
                    >
                      <div className="text-xs">
                        <div className="font-black text-slate-900 dark:text-slate-100">{g.name}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          تفصیلی ID: {toPersianDigits(g.tafsiliId)} · کد حسابداری Saman: {toPersianDigits(g.code || '—')} · {toPersianDigits(String(g.count))} ردیف
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <SearchableSelect
                          options={supplierSelectOptions}
                          value={mappingSelections[key] || ''}
                          onChange={(val) => setMappingSelections((prev) => ({ ...prev, [key]: val }))}
                          placeholder="جستجو و انتخاب تأمین‌کننده ERP..."
                          searchPlaceholder="جستجوی فارسی نام یا کد حسابداری تأمین‌کننده..."
                          className="w-[280px] sm:w-[320px]"
                        />
                        <ErpButton
                          variant="primary"
                          size="sm"
                          onClick={() => void handleConfirmManualMapping('supplier', g.tafsiliId, g.code, g.name)}
                        >
                          تأیید تطبیق
                        </ErpButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 3: DIRECT PURCHASE REPORT (112 & 114) ==================== */}
      {subTab === 'purchases' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['purchases_all', 'همه خریدهای مستقیم'],
                  ['purchase_raw_material', 'مواد اولیه (کل ۱۱۲)'],
                  ['purchase_finished_product', 'محصولات آماده (کل ۱۱۴)'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setPurchaseKindFilter(id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border cursor-pointer transition-colors ${
                    purchaseKindFilter === id
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-slate-50 dark:bg-slate-950 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="text-xs font-black text-emerald-700 dark:text-emerald-400">
                جمع مبلغ خریدهای معتبر جدول: {formatRial(purchasesTotalRial)}
              </div>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                disabled={stagingRows.length === 0}
                onClick={() =>
                  downloadSamanCsv(
                    `saman-purchases-${activePeriodId}.csv`,
                    [
                      'شماره سند',
                      'ردیف',
                      'تاریخ شمسی',
                      'نوع',
                      'کد تفصیلی کالا',
                      'نام کالا Saman',
                      'تطبیق ERP',
                      'کد تأمین‌کننده (۶)',
                      'نام تأمین‌کننده (۶)',
                      'کد نقد/بانک (۰)',
                      'نام نقد/بانک (۰)',
                      'کد بدهکاران (۱۳)',
                      'نام بدهکاران (۱۳)',
                      'مقدار',
                      'واحد',
                      'مبلغ کل (ریال)',
                      'ماهیت (Rtype)',
                      'فی خرید (ریال)',
                      'وضعیت',
                    ],
                    stagingRows.map((r) => [
                      r.sanadRef || r.sanadCode,
                      r.radifSerial,
                      r.jalaliDate || r.rawDate || '',
                      r.entityType === 'purchase_raw_material' ? 'ماده اولیه (112)' : 'محصول آماده (114)',
                      r.tafsiliCode || '',
                      r.tafsiliName || '',
                      r.matchedErpEntityName || '',
                      r.supplierCode || '',
                      r.supplierName || '',
                      r.cashBankCode || '',
                      r.cashBankName || '',
                      r.receivableCode || '',
                      r.receivableName || '',
                      r.quantity ?? '',
                      r.unitLabel || '',
                      r.amountRial ?? '',
                      getSamanRtypeMeta(r.rtypeRaw).shortLabelFa,
                      r.unitPriceRial ?? '',
                      STATUS_META[r.status]?.label || r.status,
                    ])
                  )
                }
              >
                خروجی اکسل (CSV)
              </ErpButton>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو در کالا، تأمین‌کننده (گروه ۶)، نقد و بانک (گروه ۰)، بدهکاران (گروه ۱۳)، شماره سند یا شرح..."
              className="lg:col-span-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            />
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            >
              <option value="all">همه وضعیت‌ها</option>
              <option value="new">جدید</option>
              <option value="updated">ویرایش‌شده</option>
              <option value="needs_review">نیازمند بررسی</option>
              <option value="approved">تأییدشده</option>
              <option value="rejected">ردشده</option>
            </select>
            <input
              type="text"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              placeholder="از تاریخ (1404/01/01)"
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                placeholder="تا تاریخ (1404/12/29)"
                className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
              />
              <ErpButton variant="secondary" size="sm" onClick={() => void loadCurrentTabData('purchases')}>
                اعمال
              </ErpButton>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px] text-right border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                <tr>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">سند / ردیف</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تاریخ</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">نوع / کالا یا محصول</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تأمین‌کننده (گروه ۶ - نام و کد حسابداری)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">نقد و بانک (گروه ۰ - نام و کد حسابداری)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">بدهکاران / دریافتنی (گروه ۱۳ - نام و کد حسابداری)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">مقدار / واحد</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">مبلغ کل / ماهیت</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">فی خرید (Sum/Count)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">وضعیت و بررسی</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {stagingRows.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="text-center py-8 text-slate-500">
                      ردیف خرید مستقیمی با فیلتر انتخاب‌شده یافت نشد.
                    </td>
                  </tr>
                ) : (
                  stagingRows.map((row) => {
                    const st = STATUS_META[row.status] || STATUS_META.new;
                    return (
                      <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {row.sanadRef || `سند ${row.sanadCode}`}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            Code: {toPersianDigits(row.sanadCode)} / Serial: {toPersianDigits(row.radifSerial)}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-mono">
                          <div className="font-bold">{row.jalaliDate ? toPersianDigits(row.jalaliDate) : 'نامشخص'}</div>
                          {row.dateConfidence !== 'verified' && (
                            <div className="text-[10px] text-amber-600 dark:text-amber-400">
                              خام: {row.rawDate || 'خالی'}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {row.tafsiliName || 'بدون عنوان'}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {row.entityType === 'purchase_raw_material' ? 'ماده اولیه (۱۱۲)' : 'محصول آماده (۱۱۴)'} · کد:{' '}
                            <span className="font-mono">{toPersianDigits(row.tafsiliCode || '—')}</span>
                          </div>
                          {row.matchedErpEntityName ? (
                            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold">
                              تطبیق ERP: {row.matchedErpEntityName}
                            </div>
                          ) : (
                            <div className="text-[10px] text-amber-700 dark:text-amber-400 font-bold">
                              تطبیق‌نشده در ERP
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {row.supplierName || 'ثبت‌نشده در گروه ۶'}
                          </div>
                          {row.supplierCode ? (
                            <div className="text-[10px] text-slate-600 dark:text-slate-400 font-mono">
                              کد حسابداری (گروه ۶): {toPersianDigits(row.supplierCode)}
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400">
                              ردیف هم‌سند (گروه ۶) یافت نشد
                            </div>
                          )}
                          {row.matchedErpSupplierName && (
                            <div className="text-[10px] text-emerald-700 dark:text-emerald-400 font-bold">
                              تأمین‌کننده ERP: {row.matchedErpSupplierName}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {row.cashBankName || '—'}
                          </div>
                          {row.cashBankCode ? (
                            <div className="text-[10px] text-sky-700 dark:text-sky-400 font-mono">
                              کد حسابداری (گروه ۰): {toPersianDigits(row.cashBankCode)}
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400">
                              بدون ردیف نقد/بانک هم‌سند
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {row.receivableName || '—'}
                          </div>
                          {row.receivableCode ? (
                            <div className="text-[10px] text-violet-700 dark:text-violet-400 font-mono">
                              کد حسابداری (گروه ۱۳): {toPersianDigits(row.receivableCode)}
                            </div>
                          ) : (
                            <div className="text-[10px] text-slate-400">
                              بدون ردیف بدهکاران هم‌سند
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <strong>{row.quantity !== null ? toPersianDigits(String(row.quantity)) : '—'}</strong>
                          {row.unitLabel && <span className="text-[10px] text-slate-500 mr-1">({row.unitLabel})</span>}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-bold tabular-nums">
                          <div className={row.amountRial !== null && row.amountRial < 0 ? 'text-rose-600 dark:text-rose-400 font-black' : ''}>
                            {formatRial(row.amountRial)}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-1">
                            {renderRtypeBadge(row.rtypeRaw)}
                            {row.amountRial !== null && row.amountRial < 0 && (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                                مبلغ منفی
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatRial(row.unitPriceRial)}
                        </td>
                        <td className="px-3 py-2">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold border ${st.className}`}
                          >
                            {st.label}
                          </span>
                          {row.reviewReasons.length > 0 && (
                            <ul className="mt-1 space-y-0.5 text-[10px] text-amber-700 dark:text-amber-400 list-disc pr-3">
                              {row.reviewReasons.map((rsn, i) => (
                                <li key={i}>{rsn}</li>
                              ))}
                            </ul>
                          )}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              title="مشاهده جزئیات کامل سند و طرف‌حساب‌ها"
                              onClick={() => setDetailRow(row)}
                              className="p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            {row.status !== 'approved' && row.status !== 'transferred' && (
                              <button
                                type="button"
                                onClick={() => void handleApprovePurchaseRow(row, false)}
                                className={`text-[10px] font-bold hover:underline cursor-pointer ${
                                  row.amountRial !== null && row.amountRial < 0
                                    ? 'text-amber-700 dark:text-amber-400'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                {row.amountRial !== null && row.amountRial < 0 ? 'تأیید مبلغ منفی' : 'تأیید'}
                              </button>
                            )}
                            {row.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await updateSamanStagingStatusApi(row.id, 'rejected', 'رد دستی توسط کاربر', activeBranchId);
                                  feedback.info('ردیف رد شد.');
                                  await loadCurrentTabData('purchases');
                                }}
                                className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                              >
                                رد کردن
                              </button>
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
        </div>
      )}

      {/* ==================== TAB 4: PRICE PREVIEW & EXPLICIT USER APPROVAL ==================== */}
      {subTab === 'price_approval' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                پیش‌نمایش و تأیید صریح به‌روزرسانی قیمت خرید (ریال)
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                مقایسه آخرین قیمت خرید مستقیم Saman (<span className="font-mono">Sum / Count</span>) با قیمت فعلی ERP. تا زمان تأیید نهایی شما هیچ قیمتی در ERP تغییر نمی‌کند.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <ErpButton
                variant="primary"
                size="sm"
                icon={<CheckCircle2 className="w-4 h-4" />}
                disabled={selectedProposalList.length === 0}
                onClick={() => setConfirmApproveModalOpen(true)}
              >
                پیش‌نمایش و تأیید نهایی ({toPersianDigits(String(selectedProposalList.length))} مورد)
              </ErpButton>
            </div>
          </div>

          {proposals.length === 0 ? (
            <div className="text-center py-8 text-xs text-slate-500 border border-dashed border-slate-300 dark:border-slate-700 rounded-2xl">
              پیشنهاد تغییر قیمتی برای دوره فعال موجود نیست. (اطمینان حاصل کنید ردیف‌های خرید در تب «صف تطبیق» به کالا/محصول ERP متصل شده باشند.)
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-[11px] text-right border-collapse">
                <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                  <tr>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800 text-center">
                      <input
                        type="checkbox"
                        title="انتخاب / لغو انتخاب همه ردیف‌ها"
                        checked={proposals.length > 0 && selectedProposalList.length === proposals.length}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setSelectedProposals((prev) => {
                            const next = { ...prev };
                            for (const p of proposals) {
                              const cur = next[p.stagingId] || {
                                selected: false,
                                applyToCurrentPrice: !p.isOlderThanCurrent && !p.isNegativeAmount && p.warnings.length === 0,
                                allowOlderOverride: false,
                                allowAmbiguousOverride: false,
                              };
                              next[p.stagingId] = { ...cur, selected: checked };
                            }
                            return next;
                          });
                        }}
                        className="h-4 w-4 rounded text-rose-600 cursor-pointer"
                      />
                    </th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">کالا / محصول ERP</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">قیمت فعلی ERP</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">قیمت پیشنهادی Saman</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">اختلاف (ریال / ٪)</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">سند / تاریخ / طرف‌حساب‌ها</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">نحوه اعمال</th>
                    <th className="px-2.5 py-2.5 border-b border-slate-200 dark:border-slate-800">هشدارها و کنترل‌ها</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                  {proposals.map((p) => {
                    const sel = selectedProposals[p.stagingId] || {
                      selected: false,
                      applyToCurrentPrice: false,
                      allowOlderOverride: false,
                      allowAmbiguousOverride: false,
                    };
                    const updateSel = (patch: Partial<typeof sel>) =>
                      setSelectedProposals((prev) => ({
                        ...prev,
                        [p.stagingId]: { ...sel, ...patch },
                      }));
                    return (
                      <tr
                        key={p.stagingId}
                        className={`hover:bg-slate-50 dark:hover:bg-slate-950/40 ${
                          p.isNegativeAmount ? 'bg-rose-50/40 dark:bg-rose-950/15' : ''
                        }`}
                      >
                        <td className="px-2.5 py-2 text-center">
                          <input
                            type="checkbox"
                            checked={sel.selected}
                            onChange={(e) => updateSel({ selected: e.target.checked })}
                            className="h-4 w-4 rounded text-rose-600 cursor-pointer"
                          />
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="font-black text-slate-900 dark:text-slate-100">{p.erpTargetName}</div>
                          <div className="text-[10px] text-slate-500">
                            {p.erpTargetType === 'item'
                              ? p.entityType === 'purchase_finished_product'
                                ? 'محصول خریداری — شناسنامه کالا (Item.price)'
                                : 'ماده اولیه — شناسنامه کالا (Item.price)'
                              : `محصول خریداری (Product.purchaseCost · ${p.erpSupplyType || 'resale'})`}{' '}
                            · کد: <span className="font-mono">{toPersianDigits(p.erpAccountId || '—')}</span>
                          </div>
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap font-bold tabular-nums">
                          {formatRial(p.currentErpPriceRial)}
                          {p.currentErpPriceDate && (
                            <div className="text-[10px] text-slate-500 font-mono">
                              آخرین تاریخ: {toPersianDigits(p.currentErpPriceDate)}
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                          {formatRial(p.proposedPriceRial)}
                          <div className="text-[10px] text-slate-500">
                            مقدار: {toPersianDigits(String(p.quantity))} {p.unitLabel ? `(${p.unitLabel})` : ''}
                          </div>
                          <div
                            className={`text-[10px] font-bold ${
                              p.isNegativeAmount ? 'text-rose-600 dark:text-rose-400' : 'text-slate-500'
                            }`}
                          >
                            مبلغ کل: {formatRial(p.amountRial)}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap tabular-nums">
                          <span
                            className={`font-black ${
                              p.diffRial > 0
                                ? 'text-rose-600 dark:text-rose-400'
                                : p.diffRial < 0
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : 'text-slate-500'
                            }`}
                          >
                            {p.diffRial > 0 ? '+' : ''}
                            {formatRial(p.diffRial)}
                          </span>
                          {p.diffPercent !== null && (
                            <div className="text-[10px] text-slate-500 font-mono">
                              ({p.diffPercent > 0 ? '+' : ''}
                              {toPersianDigits(String(p.diffPercent))}٪)
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold">{p.sanadRef || `سند ${p.sanadCode}`}</span>
                            {renderRtypeBadge(p.rtypeRaw)}
                          </div>
                          <div className="text-[10px] text-slate-500 font-mono">
                            تاریخ: {p.jalaliDate ? toPersianDigits(p.jalaliDate) : 'نامشخص'}
                          </div>
                          <div className="text-[10px] text-slate-700 dark:text-slate-300">
                            {p.supplierName || 'تأمین‌کننده نامشخص'}
                            {p.supplierCode ? (
                              <span className="font-mono text-slate-500 mr-1">
                                (کد گروه ۶: {toPersianDigits(p.supplierCode)})
                              </span>
                            ) : null}
                          </div>
                          {(p.cashBankName || p.cashBankCode) && (
                            <div className="text-[10px] text-sky-700 dark:text-sky-400">
                              نقد/بانک: {p.cashBankName || '—'}
                              {p.cashBankCode ? (
                                <span className="font-mono mr-1">
                                  (کد گروه ۰: {toPersianDigits(p.cashBankCode)})
                                </span>
                              ) : null}
                            </div>
                          )}
                          {(p.receivableName || p.receivableCode) && (
                            <div className="text-[10px] text-violet-700 dark:text-violet-400">
                              بدهکاران: {p.receivableName || '—'}
                              {p.receivableCode ? (
                                <span className="font-mono mr-1">
                                  (کد گروه ۱۳: {toPersianDigits(p.receivableCode)})
                                </span>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="px-2.5 py-2 space-y-1">
                          <label className="flex items-center gap-1.5 text-[10px] font-bold cursor-pointer">
                            <input
                              type="checkbox"
                              checked={sel.applyToCurrentPrice}
                              onChange={(e) => updateSel({ applyToCurrentPrice: e.target.checked })}
                              className="rounded text-rose-600"
                            />
                            <span>ثبت تاریخچه + بروزرسانی قیمت جاری</span>
                          </label>
                          {p.isOlderThanCurrent && sel.applyToCurrentPrice && (
                            <label className="flex items-center gap-1.5 text-[10px] text-amber-700 dark:text-amber-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sel.allowOlderOverride}
                                onChange={(e) => updateSel({ allowOlderOverride: e.target.checked })}
                                className="rounded text-amber-600"
                              />
                              <span>اجازه بازگشت به سند قدیمی‌تر</span>
                            </label>
                          )}
                          {(p.warnings.length > 0 || p.isNegativeAmount) && (
                            <label className="flex items-center gap-1.5 text-[10px] font-bold text-rose-700 dark:text-rose-400 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={sel.allowAmbiguousOverride}
                                onChange={(e) => updateSel({ allowAmbiguousOverride: e.target.checked })}
                                className="rounded text-rose-600"
                              />
                              <span>
                                {p.isNegativeAmount
                                  ? 'تأیید صریح مبلغ کل منفی جهت ثبت'
                                  : 'تأیید دستی با وجود هشدار'}
                              </span>
                            </label>
                          )}
                        </td>
                        <td className="px-2.5 py-2 max-w-[260px]">
                          {p.warnings.length === 0 && !p.isNegativeAmount ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/25">
                              <CheckCircle2 className="w-3 h-3" /> آماده تأیید
                            </span>
                          ) : (
                            <div className="space-y-1">
                              {p.isNegativeAmount && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                                  <AlertTriangle className="w-3 h-3" /> مبلغ کل منفی (نیازمند تأیید صریح)
                                </span>
                              )}
                              <ul className="space-y-1 text-[10px] text-amber-800 dark:text-amber-300 list-disc pr-3">
                                {p.warnings.map((w, idx) => (
                                  <li key={idx}>{w}</li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== TAB 4.5: APPROVED PRICE HISTORY ==================== */}
      {subTab === 'price_history' && (
        <div className="space-y-4">
          <SamanPriceTrendPanel history={priceHistory} />

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <History className="w-4 h-4 text-indigo-500" />
                تاریخچه قیمت‌های خرید تأییدشده Saman ({toPersianDigits(String(filteredPriceHistory.length))})
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                سوابق تغییرناپذیر قیمت‌های خرید تأییدشده در دوره فعال (قابل استفاده در محاسبه میانگین وزنی COGS ماهانه).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={priceHistorySearch}
                onChange={(e) => setPriceHistorySearch(e.target.value)}
                placeholder="جستجو در نام کالا، کد، سند، تأمین‌کننده یا تأییدکننده..."
                className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-[260px]"
              />
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                disabled={filteredPriceHistory.length === 0}
                onClick={() =>
                  downloadSamanCsv(
                    `saman-price-history-${activePeriodId}.csv`,
                    [
                      'تاریخ خرید',
                      'نوع',
                      'کالا / محصول ERP',
                      'کد حسابداری',
                      'سند مرجع',
                      'تأمین‌کننده',
                      'مقدار',
                      'واحد',
                      'مبلغ کل (ریال)',
                      'فی خرید تأییدشده (ریال)',
                      'اعمال در قیمت جاری',
                      'تأییدکننده',
                      'زمان ثبت',
                    ],
                    filteredPriceHistory.map((h) => [
                      h.purchaseDateJalali || '',
                      h.itemKind === 'raw_material' ? 'ماده اولیه (112)' : 'محصول خریداری (114)',
                      h.erpTargetName || '',
                      h.erpAccountId || '',
                      h.sanadRef || h.sanadCode,
                      h.supplierName || '',
                      h.quantity,
                      h.unitLabel || '',
                      h.amountRial,
                      h.unitPriceRial,
                      h.appliedToCurrentPrice ? 'بله' : 'فقط تاریخچه',
                      h.approvedBy,
                      new Date(h.approvedAt).toLocaleString('fa-IR'),
                    ])
                  )
                }
              >
                خروجی اکسل (CSV)
              </ErpButton>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px] text-right border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                <tr>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تاریخ خرید</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">کالا / محصول ERP</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">سند مرجع</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تأمین‌کننده (گروه ۶)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">مقدار / مبلغ کل</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">فی خرید تأییدشده</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">اعمال قیمت جاری</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تأییدکننده / زمان</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {filteredPriceHistory.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-8 text-slate-500">
                      هنوز قیمت خریدی در تاریخچه دوره فعال تأیید و ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  filteredPriceHistory.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-3 py-2 font-mono font-bold whitespace-nowrap">
                        {h.purchaseDateJalali ? toPersianDigits(h.purchaseDateJalali) : '—'}
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-bold text-slate-900 dark:text-slate-100">{h.erpTargetName || '—'}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {h.itemKind === 'raw_material' ? 'ماده اولیه (۱۱۲)' : 'محصول آماده (۱۱۴)'} · کد:{' '}
                          {toPersianDigits(h.erpAccountId || '—')}
                        </div>
                      </td>
                      <td className="px-3 py-2 font-mono whitespace-nowrap">
                        {h.sanadRef || `سند ${toPersianDigits(h.sanadCode)}`}
                        <div className="text-[10px] text-slate-500">ردیف: {toPersianDigits(h.radifSerial)}</div>
                      </td>
                      <td className="px-3 py-2">
                        <div className="font-bold">{h.supplierName || '—'}</div>
                        {h.supplierCode && (
                          <div className="text-[10px] text-slate-500 font-mono">
                            کد: {toPersianDigits(h.supplierCode)}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                        <div>
                          {toPersianDigits(String(h.quantity))} {h.unitLabel ? `(${h.unitLabel})` : ''}
                        </div>
                        <div className={`text-[10px] font-bold ${h.amountRial < 0 ? 'text-rose-600' : 'text-slate-500'}`}>
                          {formatRial(h.amountRial)}
                        </div>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap font-black text-emerald-700 dark:text-emerald-400 tabular-nums">
                        {formatRial(h.unitPriceRial)}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            h.appliedToCurrentPrice
                              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                              : 'bg-slate-500/15 text-slate-700 dark:text-slate-300 border-slate-500/30'
                          }`}
                        >
                          {h.appliedToCurrentPrice ? 'اعمال در قیمت جاری' : 'فقط تاریخچه'}
                        </span>
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <div className="font-bold">{h.approvedBy}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {new Date(h.approvedAt).toLocaleString('fa-IR')}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 5: SEPARATE EXPENSE REPORT (GOROOH = 12) ==================== */}
      {subTab === 'expenses' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="rounded-xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-950 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>گزارش جداگانه هزینه‌ها (گروه ۱۲):</strong> این مبالغ صرفاً جهت گزارش‌گیری مالی و کنترلی هستند و <strong>هرگز</strong> به قیمت خرید کالا یا بهای تمام‌شده (COGS) اضافه نمی‌شوند.
            </span>
            <div className="flex flex-wrap items-center gap-2.5">
              <strong className="text-sm text-rose-700 dark:text-rose-400">
                جمع هزینه‌های فیلترشده: {formatRial(expensesTotalRial)}
              </strong>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Download className="w-3.5 h-3.5" />}
                disabled={stagingRows.length === 0}
                onClick={() =>
                  downloadSamanCsv(
                    `saman-expenses-${activePeriodId}.csv`,
                    ['تاریخ', 'سند', 'ردیف', 'گروه/کل/معین', 'کد تفصیلی', 'عنوان هزینه', 'شرح سند', 'مبلغ (ریال)', 'ماهیت', 'وضعیت'],
                    stagingRows.map((r) => [
                      r.jalaliDate || r.rawDate || '',
                      r.sanadRef || r.sanadCode,
                      r.radifSerial,
                      `12/${r.kol ?? ''}/${r.moin ?? ''}`,
                      r.tafsiliCode || '',
                      r.tafsiliName || '',
                      r.sharh || '',
                      r.amountRial ?? '',
                      getSamanRtypeMeta(r.rtypeRaw).shortLabelFa,
                      STATUS_META[r.status]?.label || r.status,
                    ])
                  )
                }
              >
                خروجی اکسل (CSV)
              </ErpButton>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="جستجو در عنوان تفصیلی، شرح یا شماره سند..."
              className="lg:col-span-2 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            />
            <select
              value={expenseMonthFilter}
              onChange={(e) => setExpenseMonthFilter(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
            >
              <option value={0}>کل دوره فعال (همه ماه‌ها)</option>
              {JALALI_MONTH_NAMES.map((m, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  ماه {m}
                </option>
              ))}
            </select>
            <input
              type="text"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              placeholder="از تاریخ (1404/01/01)"
              className="px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                placeholder="تا تاریخ (1404/12/29)"
                className="flex-1 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono"
              />
              <ErpButton variant="secondary" size="sm" onClick={() => void loadCurrentTabData('expenses')}>
                فیلتر
              </ErpButton>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px] text-right border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                <tr>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تاریخ</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">سند / ردیف</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">حساب (گروه/کل/معین)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">تفصیلی هزینه</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">شرح سند</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">مبلغ هزینه (ریال)</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">وضعیت</th>
                  <th className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {stagingRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="text-center py-8 text-slate-500">
                      رکورد هزینه‌ای (گروه ۱۲) با فیلتر فعلی یافت نشد.
                    </td>
                  </tr>
                ) : (
                  stagingRows.map((row) => {
                    const st = STATUS_META[row.status] || STATUS_META.new;
                    return (
                      <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                        <td className="px-3 py-2 font-mono whitespace-nowrap">
                          {row.jalaliDate ? toPersianDigits(row.jalaliDate) : `خام: ${row.rawDate || '—'}`}
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap font-mono">
                          سند {toPersianDigits(row.sanadCode)} / {toPersianDigits(row.radifSerial)}
                          {row.sanadRef && <div className="text-[10px] text-slate-500">{row.sanadRef}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono whitespace-nowrap">
                          ۱۲ / {toPersianDigits(String(row.kol ?? '—'))} / {toPersianDigits(String(row.moin ?? '—'))}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-bold">{row.tafsiliName || '—'}</div>
                          {row.tafsiliCode && (
                            <div className="text-[10px] text-slate-500 font-mono">کد: {toPersianDigits(row.tafsiliCode)}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 max-w-[300px]">{row.sharh || '—'}</td>
                        <td className="px-3 py-2 font-black text-rose-700 dark:text-rose-400 whitespace-nowrap tabular-nums">
                          <div>{formatRial(row.amountRial)}</div>
                          <div className="mt-1">{renderRtypeBadge(row.rtypeRaw)}</div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold border ${st.className}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              title="مشاهده جزئیات کامل هزینه"
                              onClick={() => setDetailRow(row)}
                              className="p-1 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            {row.status !== 'approved' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await updateSamanStagingStatusApi(row.id, 'approved', 'تأیید دستی هزینه', activeBranchId);
                                  feedback.success('ردیف هزینه تأیید شد.');
                                  await loadCurrentTabData('expenses');
                                }}
                                className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                              >
                                تأیید
                              </button>
                            )}
                            {row.status !== 'rejected' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await updateSamanStagingStatusApi(row.id, 'rejected', 'رد دستی هزینه', activeBranchId);
                                  feedback.info('ردیف هزینه رد شد.');
                                  await loadCurrentTabData('expenses');
                                }}
                                className="text-[10px] font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                              >
                                رد کردن
                              </button>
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
        </div>
      )}

      {/* ==================== TAB 1b: ACCOUNTING DOCUMENTS REPORT ==================== */}
      {subTab === 'documents' && (
        <SamanDocumentsReportPanel
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
        />
      )}

      {/* ==================== TAB 1c: ACCOUNT TREE REPORT (KOL -> MOIN -> TAFSILI) ==================== */}
      {subTab === 'account_tree' && (
        <SamanAccountTreePanel activeBranchId={activeBranchId} />
      )}

      {/* ==================== TAB 1d: PERSONNEL REPORT (PERSONEL) ==================== */}
      {subTab === 'personel' && (
        <SamanPersonnelReportPanel activeBranchId={activeBranchId} />
      )}

      {/* ==================== TAB 5b: SAMAN INDEPENDENT REFERENCE COA ==================== */}
      {subTab === 'coa_reference' && (
        <SamanCoaReferencePanel
          activeBranchId={activeBranchId}
          canManage={isAdminUser(currentUser) || Boolean(currentUser?.permissions?.includes('accounting_core'))}
        />
      )}

      {/* ==================== TAB 6: PHASE 2 TRANSFER & GL READINESS PREPARATION ==================== */}
      {subTab === 'transfer_prep' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <ShoppingCart className="w-4 h-4 text-emerald-500" />
                آماده‌سازی انتقال خریدها به ERP
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[11px]">اسناد خرید تأییدشده</div>
                  <div className="text-lg font-black mt-1">
                    {toPersianDigits(String(transferPreview?.purchases.approvedDocumentsCount || 0))} سند
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[11px]">جمع کل خریدهای تأییدشده</div>
                  <div className="text-base font-black text-emerald-600 dark:text-emerald-400 mt-1">
                    {formatRial(transferPreview?.purchases.approvedTotalRial || 0)}
                  </div>
                </div>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-6">
                {transferPreview?.purchases.inventoryImpactNoticeFa ||
                  'ثبت فاکتور خرید در ERP مستقل از به‌روزرسانی قیمت انجام می‌شود و هیچ تغییری به‌صورت خودکار در موجودی انبار و خزانه ایجاد نمی‌کند.'}
              </p>
              {(transferPreview?.purchases.unmatchedRowsCount || 0) > 0 && (
                <div className="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 rounded-xl p-3">
                  تعداد {toPersianDigits(String(transferPreview?.purchases.unmatchedRowsCount || 0))} ردیف تأییدشده هنوز کالا یا تأمین‌کننده ERP متصل ندارند.
                </div>
              )}
            </div>

            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-3">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-500" />
                آماده‌سازی انتقال هزینه‌ها (گروه ۱۲)
              </h3>
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[11px]">اسناد هزینه در Staging</div>
                  <div className="text-lg font-black mt-1">
                    {toPersianDigits(String(transferPreview?.expenses.totalStagedRows || 0))} ردیف
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 text-[11px]">جمع هزینه‌های تأییدشده</div>
                  <div className="text-base font-black text-rose-600 dark:text-rose-400 mt-1">
                    {formatRial(transferPreview?.expenses.approvedTotalRial || 0)}
                  </div>
                </div>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-6">
                {transferPreview?.expenses.cogsIsolationNoticeFa ||
                  'هزینه‌های گروه ۱۲ صرفاً گزارش‌گیری و برای نگاشت به دفترکل آماده می‌شوند و هیچ هزینه‌ای خودکار به بهای تمام‌شده (COGS) اضافه نمی‌شود.'}
              </p>
            </div>
          </div>

          <SamanAccountingReadinessPanel
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            voucherLinesCount={overview?.counts?.voucherLines || 0}
          />
        </div>
      )}

      {/* ==================== TAB 7: AUDIT & ERROR LOGS ==================== */}
      {subTab === 'logs' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-3">
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            تاریخچه عملیات و خطاهای مبدأ Saman ({toPersianDigits(String(logs.length))})
          </h3>
          <div className="overflow-x-auto rounded-xl border border-slate-200 dark:border-slate-800">
            <table className="w-full text-[11px] text-right border-collapse">
              <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 font-bold">
                <tr>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">زمان</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">عملیات / مبدأ</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">کاربر / عامل</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">سند مرجع</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">وضعیت</th>
                  <th className="px-3 py-2 border-b border-slate-200 dark:border-slate-800">شرح رویداد</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="text-center py-8 text-slate-500">
                      هنوز رویدادی برای Saman ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  logs.map((lg) => (
                    <tr key={lg.id} className="hover:bg-slate-50 dark:hover:bg-slate-950/40">
                      <td className="px-3 py-2 whitespace-nowrap font-mono">
                        {new Date(lg.createdAt).toLocaleString('fa-IR')}
                      </td>
                      <td className="px-3 py-2 font-mono">{lg.action}</td>
                      <td className="px-3 py-2">{lg.actorFullName || lg.actorUsername}</td>
                      <td className="px-3 py-2 font-mono">{lg.sanadRef || lg.sanadCode || '—'}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            lg.status === 'error'
                              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30'
                              : lg.status === 'warning'
                                ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30'
                                : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {lg.status === 'error' ? 'خطا' : lg.status === 'warning' ? 'هشدار' : 'موفق'}
                        </span>
                      </td>
                      <td className="px-3 py-2">{lg.message}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== EXPLICIT PRICE CONFIRMATION MODAL ==================== */}
      {confirmApproveModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" dir="rtl">
          <div className="bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-500" />
                تأیید نهایی ثبت تاریخچه و به‌روزرسانی قیمت خرید ERP
              </h3>
              <button
                type="button"
                onClick={() => setConfirmApproveModalOpen(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-slate-600 dark:text-slate-300 leading-6">
              شما در حال تأیید <strong>{toPersianDigits(String(selectedProposalList.length))}</strong> ردیف قیمت خرید از حسابداری Saman هستید:
            </p>
            <div className="max-h-56 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl text-xs">
              {selectedProposalList.map((p) => {
                const cfg = selectedProposals[p.stagingId];
                return (
                  <div key={p.stagingId} className="p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-bold">{p.erpTargetName}</div>
                      <div className="text-[10px] text-slate-500">
                        {cfg?.applyToCurrentPrice ? 'ثبت در تاریخچه + تغییر قیمت جاری ERP' : 'فقط ثبت در تاریخچه قیمت خرید'}
                      </div>
                    </div>
                    <div className="text-left font-mono">
                      <div className="text-[10px] text-slate-400 line-through">{formatRial(p.currentErpPriceRial)}</div>
                      <div className="font-black text-emerald-600 dark:text-emerald-400">{formatRial(p.proposedPriceRial)}</div>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setConfirmApproveModalOpen(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" onClick={() => void handleApproveSelectedPrices()}>
                تأیید قطعی و اعمال
              </ErpButton>
            </div>
          </div>
        </div>
      )}

      {/* ==================== DELETE SAMAN WINDOWS AGENT CONFIRMATION MODAL ==================== */}
      <UnifiedModal
        open={Boolean(deleteAgentTarget)}
        onClose={() => setDeleteAgentTarget(null)}
        title="حذف عامل ویندوزی حسابداری Saman"
        subtitle={deleteAgentTarget ? `${deleteAgentTarget.label} (${deleteAgentTarget.installationId})` : ''}
        icon={<Trash2 className="w-5 h-5" />}
        onSave={handleConfirmDeleteAgent}
        saveLabel="تأیید و حذف عامل"
        saveDisabled={agentBusyId === deleteAgentTarget?.installationId}
      >
        <div className="space-y-3 text-xs leading-6 text-slate-700 dark:text-slate-300">
          <p className="font-bold text-rose-700 dark:text-rose-300">
            آیا از حذف کامل عامل ویندوزی «{deleteAgentTarget?.label}» مطمئن هستید؟
          </p>
          <ul className="list-disc pr-5 space-y-1 text-slate-600 dark:text-slate-400">
            <li>کلید API و دسترسی این نصب فوری باطل می‌شود و دیگر قادر به ارسال داده نخواهد بود.</li>
            <li>داده‌های Staging، تاریخچه قیمت و گزارش‌های ثبت‌شده قبلی در ERP حفظ می‌شوند و حذف نخواهند شد.</li>
            <li>روی سیستم ویندوز نیز در صورت نیاز فایل <span className="font-mono">uninstall-service.bat</span> را اجرا کنید.</li>
          </ul>
        </div>
      </UnifiedModal>

      {/* ==================== EXPLICIT NEGATIVE AMOUNT APPROVAL MODAL ==================== */}
      <UnifiedModal
        open={Boolean(negativeApproveTarget)}
        onClose={() => setNegativeApproveTarget(null)}
        title="تأیید صریح ردیف خرید با مبلغ کل منفی"
        subtitle={
          negativeApproveTarget
            ? `${negativeApproveTarget.tafsiliName || 'کالا'} · ${negativeApproveTarget.sanadRef || `سند ${negativeApproveTarget.sanadCode}`}`
            : ''
        }
        icon={<AlertTriangle className="w-5 h-5 text-amber-500" />}
        onSave={() => {
          if (negativeApproveTarget) void handleApprovePurchaseRow(negativeApproveTarget, true);
        }}
        saveLabel="تأیید صریح و ثبت وضعیت تأییدشده"
      >
        {negativeApproveTarget && (
          <div className="space-y-3 text-xs leading-6 text-slate-700 dark:text-slate-300">
            <div className="rounded-xl border border-rose-200 dark:border-rose-800/60 bg-rose-50 dark:bg-rose-950/40 p-3 space-y-1">
              <div className="font-black text-rose-800 dark:text-rose-200">
                مبلغ کل این ردیف خرید منفی است: {formatRial(negativeApproveTarget.amountRial)}
              </div>
              <div className="text-[11px] text-rose-700 dark:text-rose-300">
                ردیف‌های با مبلغ کل منفی بدون تأیید صریح کاربر ثبت نمی‌شوند. آیا از صحت این سند و تأیید آن اطمینان دارید؟
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2 text-[11px]">
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500">تاریخ سند</div>
                <div className="font-mono font-bold mt-0.5">
                  {negativeApproveTarget.jalaliDate ? toPersianDigits(negativeApproveTarget.jalaliDate) : '—'}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-slate-500">مقدار / فی محاسبه‌شده</div>
                <div className="font-bold mt-0.5">
                  {toPersianDigits(String(negativeApproveTarget.quantity ?? '—'))} · {formatRial(negativeApproveTarget.unitPriceRial)}
                </div>
              </div>
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* ==================== ROW DETAIL INSPECTION MODAL ==================== */}
      <UnifiedModal
        open={Boolean(detailRow)}
        onClose={() => setDetailRow(null)}
        title="جزئیات کامل ردیف حسابداری Saman"
        subtitle={
          detailRow
            ? `${detailRow.sanadRef || `سند ${detailRow.sanadCode}`} · ردیف ${toPersianDigits(detailRow.radifSerial)}`
            : ''
        }
        icon={<Eye className="w-5 h-5" />}
      >
        {detailRow && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">کالا / تفصیلی حسابداری Saman</div>
                <div className="font-black text-slate-900 dark:text-slate-100 mt-0.5">
                  {detailRow.tafsiliName || '—'}
                </div>
                <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                  گروه {toPersianDigits(String(detailRow.gorooh ?? '—'))} / کل {toPersianDigits(String(detailRow.kol ?? '—'))} / معین {toPersianDigits(String(detailRow.moin ?? '—'))} · کد تفصیلی: {toPersianDigits(detailRow.tafsiliCode || '—')}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">تطبیق ERP</div>
                <div className="font-black text-emerald-700 dark:text-emerald-400 mt-0.5">
                  {detailRow.matchedErpEntityName || 'تطبیق‌نشده'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  تاریخ: <span className="font-mono">{detailRow.jalaliDate ? toPersianDigits(detailRow.jalaliDate) : detailRow.rawDate || '—'}</span> · ماهیت: {getSamanRtypeMeta(detailRow.rtypeRaw).labelFa}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">مقدار / مبلغ کل / فی واحد</div>
                <div className="font-black mt-0.5 tabular-nums">
                  {formatRial(detailRow.amountRial)}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5">
                  مقدار: {detailRow.quantity !== null ? toPersianDigits(String(detailRow.quantity)) : '—'}{' '}
                  {detailRow.unitLabel ? `(${detailRow.unitLabel})` : ''} · فی: {formatRial(detailRow.unitPriceRial)}
                </div>
              </div>
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">طرف‌حساب‌های هم‌سند (radif.Code)</div>
                <div className="space-y-0.5 mt-0.5 text-[11px]">
                  <div>
                    <strong>تأمین‌کننده (۶):</strong> {detailRow.supplierName || '—'}{' '}
                    {detailRow.supplierCode ? <span className="font-mono text-slate-500">({toPersianDigits(detailRow.supplierCode)})</span> : null}
                  </div>
                  <div>
                    <strong>نقد و بانک (۰):</strong> {detailRow.cashBankName || '—'}{' '}
                    {detailRow.cashBankCode ? <span className="font-mono text-sky-600">({toPersianDigits(detailRow.cashBankCode)})</span> : null}
                  </div>
                  <div>
                    <strong>بدهکاران (۱۳):</strong> {detailRow.receivableName || '—'}{' '}
                    {detailRow.receivableCode ? <span className="font-mono text-violet-600">({toPersianDigits(detailRow.receivableCode)})</span> : null}
                  </div>
                </div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
              <div className="text-[10px] text-slate-500">شرح سند (Sharh)</div>
              <div className="mt-1 text-slate-800 dark:text-slate-200 leading-6">{detailRow.sharh || '—'}</div>
            </div>
            {detailRow.reviewReasons.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
                <div className="text-[11px] font-black text-amber-900 dark:text-amber-200 mb-1">یادداشت‌ها و هشدارهای بررسی</div>
                <ul className="list-disc pr-4 space-y-0.5 text-[11px] text-amber-800 dark:text-amber-300">
                  {detailRow.reviewReasons.map((rsn, idx) => (
                    <li key={idx}>{rsn}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};

export default SamanManagement;
