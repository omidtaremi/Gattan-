/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent ERP Module: «مدیریت اطلاعات حسابداری Saman (.sda)»
 *
 * Strictly isolated from Sepidar POS (`SepidarPosManagement.tsx`).
 * Unified 7-tab architecture driven purely by permanent raw vouchers (`sanad`/`radif`/`kol`/`moin`/`tafsili`/`personel`)
 * and user-configurable mappings:
 * 1. اتصال و کنترل سرویس ویندوزی (v1.4.0 با پاکسازی خودکار جداول خام)
 * 2. اسناد حسابداری دائم (همه اسناد دائم + تفکیک بر اساس تنظیمات نگاشت ref)
 * 3. تنظیمات نگاشت (نگاشت دسته‌ای ref و نگاشت سرفصل‌های کل به گزارش‌ها)
 * 4. گزارش‌های مالی (خرید، فروش، هزینه، تأمین‌کنندگان، مشتریان، بانک، صندوق)
 * 5. قیمت‌گذاری و تطبیق کالا (تطبیق ERP + بروزرسانی قیمت شناسنامه کالا + نمودار و تاریخچه)
 * 6. سرفصل‌ها و پرسنل (درخت سرفصل‌های سامان + گزارش پرسنل)
 * 7. تاریخچه عملیات و خطاها
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  ClipboardList,
  Copy,
  Database,
  Download,
  DownloadCloud,
  FileSpreadsheet,
  FileText,
  FolderTree,
  KeyRound,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Scale,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { AppDatabase, Period, User } from '../types';
import type { BranchStatusItem } from '../services/postgresSyncService';
import { canManageSamanDisabledDocs, isAdminUser } from '../shared/rbac';
import {
  ModuleHeader,
  ModulePrimaryTabs,
  ErpButton,
  StatusText,
  UnifiedModal,
  type TabOption,
} from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import { toPersianDigits } from '../utils/persianUtils';
import { SamanDocumentsReportPanel } from './saman/SamanDocumentsReportPanel';
import { SamanMappingSettingsPanel } from './saman/SamanMappingSettingsPanel';
import { SamanUnifiedReportsPanel } from './saman/SamanUnifiedReportsPanel';
import { SamanPricingPanel } from './saman/SamanPricingPanel';
import { SamanAccountTreePanel } from './saman/SamanAccountTreePanel';
import { SamanPersonnelReportPanel } from './saman/SamanPersonnelReportPanel';
import { SamanPurchaseDraftsPanel } from './saman/SamanPurchaseDraftsPanel';
import { SamanPayrollComparePanel } from './saman/SamanPayrollComparePanel';
import {
  configureSamanAgentBindingApi,
  createSamanAgentApi,
  deleteSamanAgentApi,
  downloadSamanAgentZip,
  fetchSamanAuditLogs,
  fetchSamanOverview,
  rotateSamanAgentKeyApi,
  sendSamanAgentCommandApi,
  updateSamanAgentSettingsApi,
  type SamanOverviewResponse,
} from '../services/samanService';
import type {
  SamanAgentRecord,
  SamanAuditLogEntry,
  SamanDateFormatHint,
} from '../shared/samanAccounting';

type SamanSubTab =
  | 'service'
  | 'documents'
  | 'mappings'
  | 'reports'
  | 'compare_payroll'
  | 'pricing'
  | 'purchase_drafts'
  | 'reference'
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

export const SamanManagement: React.FC<SamanManagementProps> = ({
  db,
  onUpdateDb,
  currentUser,
  branches,
  activeBranchId,
  periods,
  activePeriodId,
  onRefreshFromServer,
}) => {
  const feedback = useErpFeedback();
  const [subTab, setSubTab] = useState<SamanSubTab>('documents');
  const [referenceView, setReferenceView] = useState<'account_tree' | 'personel'>('account_tree');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [overview, setOverview] = useState<SamanOverviewResponse | null>(null);
  const [logs, setLogs] = useState<SamanAuditLogEntry[]>([]);

  // Agent creation & binding states
  const [newAgentLabel, setNewAgentLabel] = useState('سرور حسابداری Saman شعبه');
  const [newAgentPath, setNewAgentPath] = useState('C:\\Saman\\Data\\Gattan.sda');
  const [newAgentDateHint, setNewAgentDateHint] = useState<SamanDateFormatHint>('auto');
  const [issuedSecret, setIssuedSecret] = useState<{
    installationId: string;
    rawApiKey: string;
    notice: string;
  } | null>(null);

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
  const [intervalDrafts, setIntervalDrafts] = useState<Record<string, number>>({});

  const isAdmin = isAdminUser(currentUser);

  const activePeriod = useMemo(
    () => periods.find((p) => p.id === activePeriodId) || periods[0] || null,
    [periods, activePeriodId]
  );

  const loadShellData = useCallback(
    async (targetTab: SamanSubTab = subTab) => {
      setLoading(true);
      setLoadError(null);
      try {
        const ov = await fetchSamanOverview(activePeriodId, activeBranchId);
        setOverview(ov);
        if (targetTab === 'logs') {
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
    },
    [activeBranchId, activePeriodId, subTab, feedback]
  );

  useEffect(() => {
    void loadShellData(subTab);
  }, [subTab, activeBranchId, activePeriodId, loadShellData]);

  const startEditingBinding = (agent: SamanAgentRecord) => {
    const targetPeriod =
      periods.find((p) => p.id === (agent.periodId || activePeriodId)) || activePeriod;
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
      await loadShellData('service');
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
      await loadShellData('service');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در چرخش کلید API.');
    }
  };

  const handleSaveBinding = async () => {
    if (!editingAgentId) return;
    if (!bindConfirmChecked) {
      feedback.warning(
        'برای فعال‌سازی دریافت داده، تیک «تأیید قطعی انطباق این فایل .sda با شعبه انتخاب‌شده» الزامی است.'
      );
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
      feedback.success(
        'اتصال شعبه و بازه انتقال ذخیره شد؛ جداول خام پاکسازی و دستور ارسال مجدد کامل ثبت گردید.'
      );
      setEditingAgentId(null);
      await loadShellData('service');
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

  const getAgentIntervalDraft = (ag: SamanAgentRecord) =>
    intervalDrafts[ag.installationId] ?? (ag.syncIntervalSec || 300);

  const handleSaveSamanInterval = async (ag: SamanAgentRecord) => {
    const rawVal = Math.round(Number(getAgentIntervalDraft(ag)));
    if (!Number.isFinite(rawVal) || rawVal < 30 || rawVal > 86400) {
      feedback.warning('بازه همگام‌سازی باید بین ۳۰ تا ۸۶۴۰۰ ثانیه (۲۴ ساعت) باشد.');
      return;
    }
    setAgentBusyId(ag.installationId);
    try {
      await updateSamanAgentSettingsApi(ag.installationId, { syncIntervalSec: rawVal }, activeBranchId);
      setIntervalDrafts((prev) => {
        const next = { ...prev };
        delete next[ag.installationId];
        return next;
      });
      feedback.success(`بازه همگام‌سازی سرویس سامان به هر ${toPersianDigits(String(rawVal))} ثانیه ذخیره شد.`);
      await loadShellData('service');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره بازه همگام‌سازی سرویس سامان.');
    } finally {
      setAgentBusyId(null);
    }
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
        'بازه انتقال ذخیره شد، جداول خام پاکسازی گردید و فرمان ارسال مجدد کامل در صف سرویس ویندوزی قرار گرفت (نگاشت‌ها و تاریخچه قیمت حفظ شدند).'
      );
      await loadShellData('service');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره بازه تاریخ انتقال.');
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
      await loadShellData('service');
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
          ? 'آپدیت خودکار سرویس Saman فعال شد.'
          : 'آپدیت خودکار سرویس Saman غیرفعال شد.',
        'success'
      );
      await loadShellData('service');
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
        'فرمان به‌روزرسانی سرویس Saman ثبت شد؛ پس از آپدیت، جداول خام پاکسازی و داده‌ها مجدداً ارسال می‌شوند.',
        'success'
      );
      await loadShellData('service');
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
        { resetCheckpoints: true, triggerSyncNow: true },
        activeBranchId
      );
      feedback.toast(
        'جداول خام پاکسازی و Checkpoint بازنشانی شد؛ فرمان ارسال مجدد کامل ثبت گردید (نگاشت‌ها و تاریخچه قیمت محفوظ است).',
        'success'
      );
      await loadShellData('service');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در بازنشانی و پاکسازی جداول خام.', 'error');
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
      await loadShellData('service');
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در حذف عامل ویندوزی Saman.', 'error');
    } finally {
      setAgentBusyId(null);
    }
  };

  const tabs: TabOption<SamanSubTab>[] = [
    { id: 'documents', label: 'اسناد حسابداری دائم', icon: FileText },
    { id: 'reports', label: 'گزارش‌های مالی', icon: BarChart3 },
    { id: 'compare_payroll', label: 'مقایسه حقوق ERP و سامان', icon: Scale },
    { id: 'pricing', label: 'قیمت‌گذاری و تطبیق کالا', icon: TrendingUp },
    { id: 'purchase_drafts', label: 'انتقال پیش‌نویس خرید به ERP', icon: DownloadCloud },
    { id: 'mappings', label: 'تنظیمات نگاشت', icon: SlidersHorizontal },
    { id: 'reference', label: 'سرفصل‌ها و پرسنل', icon: FolderTree },
    { id: 'service', label: 'اتصال و کنترل سرویس', icon: Activity },
    { id: 'logs', label: 'تاریخچه عملیات', icon: ClipboardList },
  ];

  return (
    <div className="space-y-5 pb-12 text-right font-sans" dir="rtl">
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<FileSpreadsheet className="w-5 h-5" />}
          title="مدیریت اطلاعات حسابداری Saman (.sda)"
          subtitle="گزارش‌گیری یکپارچه از اسناد دائم سامان · جداسازی کامل از صندوق سپیدار · مبالغ به ریال"
          periodName={activePeriod?.name || activePeriodId}
          metaItems={[overview?.branchName || activeBranchId, 'مبدأ: saman']}
          actions={
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
              onClick={() => void loadShellData(subTab)}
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
            onClick={() => void loadShellData(subTab)}
            disabled={loading}
          >
            تلاش مجدد
          </ErpButton>
        </div>
      )}

      {/* ==================== TAB 1: PERMANENT ACCOUNTING DOCUMENTS ==================== */}
      {subTab === 'documents' && (
        <SamanDocumentsReportPanel
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          canManageDisabled={canManageSamanDisabledDocs(currentUser)}
          onOpenMappingSettings={() => setSubTab('mappings')}
        />
      )}

      {/* ==================== TAB 2: 7 UNIFIED FINANCIAL REPORTS ==================== */}
      {subTab === 'reports' && (
        <SamanUnifiedReportsPanel
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          onOpenMappingSettings={() => setSubTab('mappings')}
        />
      )}

      {/* ==================== TAB 2B: ERP VS SAMAN PAYROLL COMPARISON ==================== */}
      {subTab === 'compare_payroll' && (
        <SamanPayrollComparePanel
          db={db}
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          onOpenMappingSettings={() => setSubTab('mappings')}
        />
      )}

      {/* ==================== TAB 3: PRICING, MATCHING & HISTORY ==================== */}
      {subTab === 'pricing' && (
        <SamanPricingPanel
          db={db}
          onUpdateDb={onUpdateDb}
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          onOpenMappingSettings={() => setSubTab('mappings')}
          onRefreshFromServer={onRefreshFromServer}
        />
      )}

      {/* ==================== TAB 3B: SCOPED PURCHASE DRAFT TRANSFER TO ERP ==================== */}
      {subTab === 'purchase_drafts' && (
        <SamanPurchaseDraftsPanel
          db={db}
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
          agents={overview?.agents || []}
          onImportedSuccess={async () => {
            await loadShellData('purchase_drafts');
            if (onRefreshFromServer) {
              await onRefreshFromServer();
            }
          }}
        />
      )}

      {/* ==================== TAB 4: MAPPING SETTINGS (REF + KOL) ==================== */}
      {subTab === 'mappings' && (
        <SamanMappingSettingsPanel
          activeBranchId={activeBranchId}
          activePeriodId={activePeriodId}
        />
      )}

      {/* ==================== TAB 5: REFERENCE DATA (ACCOUNT TREE + PERSONNEL) ==================== */}
      {subTab === 'reference' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setReferenceView('account_tree')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black border flex items-center gap-2 cursor-pointer ${
                referenceView === 'account_tree'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              }`}
            >
              <FolderTree className="w-4 h-4" />
              <span>درخت سرفصل‌های سامان (کل ← معین ← تفصیلی)</span>
            </button>
            <button
              type="button"
              onClick={() => setReferenceView('personel')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black border flex items-center gap-2 cursor-pointer ${
                referenceView === 'personel'
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
              }`}
            >
              <Users className="w-4 h-4" />
              <span>گزارش پرسنل سامان</span>
            </button>
          </div>

          {referenceView === 'account_tree' ? (
            <SamanAccountTreePanel activeBranchId={activeBranchId} />
          ) : (
            <SamanPersonnelReportPanel activeBranchId={activeBranchId} />
          )}
        </div>
      )}

      {/* ==================== TAB 6: SERVICE CONNECTION & WINDOWS AGENT ==================== */}
      {subTab === 'service' && (
        <div className="space-y-5">
          {/* Isolation & Auto-Wipe Banner */}
          <div className="rounded-2xl border border-indigo-200 dark:border-indigo-900/60 bg-indigo-50/70 dark:bg-indigo-950/30 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3">
              <ShieldCheck className="w-5 h-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-xs sm:text-sm font-black text-indigo-950 dark:text-indigo-100">
                  همگام‌سازی فقط‌خواندنی ۶ جدول اصلی سامان (با پاکسازی خودکار هنگام بروزرسانی یا تغییر بازه)
                </h3>
                <p className="text-[11px] text-indigo-800/90 dark:text-indigo-300 leading-5">
                  سرویس ویندوزی Saman نسخه جدید صرفاً ۶ جدول خام (<span className="font-mono font-bold">kol, moin, tafsili, personel, sanad, radif</span>) را بر اساس تاریخ شروع ارسال می‌کند. با هر بار بروزرسانی سرویس، ذخیره بازه انتقال یا بازنشانی، جداول خام همین شعبه/دوره پاکسازی و مجدداً دریافت می‌شوند و تنظیمات نگاشت، تطبیق کالا و تاریخچه قیمت‌ها کاملاً محفوظ می‌مانند.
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
              دانلود بسته عامل ویندوزی (.zip)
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
                  <option value="jalali_yyyymmdd">عدد شمسی YYYYMMDD (مثلاً 14050115)</option>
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
            <h3 className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-indigo-500" />
              عوامل ویندوزی Saman متصل‌شده ({toPersianDigits(String(overview?.agents.length || 0))})
            </h3>

            {!overview?.agents || overview.agents.length === 0 ? (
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
                        <ErpButton variant="primary" size="sm" onClick={() => startEditingBinding(ag)}>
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
                          پاکسازی خام و دریافت مجدد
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

                    {/* Remote Secure Auto-Update Strip */}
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
                                  نسخه جدید آماده است (v{serverRel?.version} · #{serverHash})
                                </StatusText>
                              ) : (
                                <StatusText tone="neutral">در انتظار گزارش نسخه عامل</StatusText>
                              )}
                              <StatusText tone={ag.autoUpdateEnabled ? 'success' : 'neutral'}>
                                {ag.autoUpdateEnabled ? 'آپدیت خودکار: فعال' : 'آپدیت خودکار: غیرفعال'}
                              </StatusText>
                              {ag.forceUpdateRequestedAt && (
                                <StatusText tone="info">فرمان به‌روزرسانی در صف</StatusText>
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
                              تنظیم بازه تاریخ انتقال اسناد (ذخیره بازه باعث پاکسازی جداول خام و ارسال مجدد می‌شود)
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
                              <span>پاکسازی جداول خام و دریافت مجدد</span>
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

                    {/* Direct Editable Sync Interval Strip (without wiping raw tables) */}
                    {(() => {
                      const currentSec = ag.syncIntervalSec || 300;
                      const draftSec = getAgentIntervalDraft(ag);
                      const isIntervalDirty = Number(draftSec) !== Number(currentSec);
                      const presets = [
                        { sec: 60, label: '۱ دقیقه' },
                        { sec: 300, label: '۵ دقیقه' },
                        { sec: 900, label: '۱۵ دقیقه' },
                        { sec: 1800, label: '۳۰ دقیقه' },
                        { sec: 3600, label: '۱ ساعت' },
                      ];
                      return (
                        <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/70 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 text-xs">
                          <div className="space-y-1">
                            <div className="font-bold text-slate-800 dark:text-slate-100">
                              بازه همگام‌سازی خودکار سرویس سامان (بدون پاکسازی جداول خام)
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                              {presets.map((p) => (
                                <button
                                  key={p.sec}
                                  type="button"
                                  onClick={() =>
                                    setIntervalDrafts((prev) => ({ ...prev, [ag.installationId]: p.sec }))
                                  }
                                  className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border cursor-pointer transition-colors ${
                                    Number(draftSec) === p.sec
                                      ? 'bg-emerald-600 text-white border-emerald-600'
                                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-700'
                                  }`}
                                >
                                  {p.label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300">
                              <span>ثانیه:</span>
                              <input
                                type="number"
                                min={30}
                                max={86400}
                                dir="ltr"
                                value={draftSec}
                                onChange={(e) =>
                                  setIntervalDrafts((prev) => ({
                                    ...prev,
                                    [ag.installationId]: Number(e.target.value) || 0,
                                  }))
                                }
                                className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono text-left text-slate-900 dark:text-slate-100"
                              />
                            </label>
                            <ErpButton
                              size="sm"
                              variant={isIntervalDirty ? 'primary' : 'secondary'}
                              disabled={agentBusyId === ag.installationId}
                              onClick={() => void handleSaveSamanInterval(ag)}
                            >
                              ذخیره بازه همگام‌سازی
                            </ErpButton>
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
                              min={30}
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
                          <ErpButton variant="primary" size="sm" onClick={() => void handleSaveBinding()}>
                            ذخیره اتصال و ارسال مجدد
                          </ErpButton>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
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

      {/* ==================== DELETE SAMAN WINDOWS AGENT CONFIRMATION MODAL ==================== */}
      <UnifiedModal
        open={Boolean(deleteAgentTarget)}
        onClose={() => setDeleteAgentTarget(null)}
        title="حذف عامل ویندوزی حسابداری Saman"
        subtitle={
          deleteAgentTarget ? `${deleteAgentTarget.label} (${deleteAgentTarget.installationId})` : ''
        }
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
            <li>تنظیمات نگاشت، تطبیق کالا و تاریخچه قیمت ثبت‌شده قبلی در ERP حفظ می‌شوند و حذف نخواهند شد.</li>
            <li>روی سیستم ویندوز نیز در صورت نیاز فایل <span className="font-mono">uninstall-service.bat</span> را اجرا کنید.</li>
          </ul>
        </div>
      </UnifiedModal>
    </div>
  );
};

export default SamanManagement;
