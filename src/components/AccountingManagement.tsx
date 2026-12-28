/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise Double-Entry Accounting Core (حسابداری و دفترکل ERP)
 * - Dashboard & Audit Logs
 * - 4-Level Chart of Accounts & Subledgers
 * - Double-Entry Journal Vouchers (Maker/Checker + Immutable Reversal)
 * - Posted GL Financial Reports (Journal Book, GL, 6-Col Trial Balance, P&L, Balance Sheet, Cash Flow, AR/AP Aging)
 * - Phase 0 Data Mapping Matrix, Source Ownership Matrix & Versioned External Account Mappings
 * - Period Control, Cutover Date, Month Locks & Period Close/Reopen Workflow
 */

import React, { useCallback, useEffect, useState } from 'react';
import {
  BookOpen,
  LayoutDashboard,
  FileSpreadsheet,
  BarChart3,
  ShieldCheck,
  Lock,
  Unlock,
  RefreshCw,
  Sparkles,
  CheckCircle2,
  AlertTriangle,
  History,
  Save,
  GitMerge,
  Building2,
  GitCompare,
  Boxes,
  Percent,
  Settings,
  Hash,
  Users,
} from 'lucide-react';
import type { AppDatabase, User } from '../types';
import {
  HISTORY_TRANSFER_MODE_LABELS_FA,
  type AccAccount,
  type AccAuditLogEntry,
  type AccDataMappingMatrixRow,
  type AccExternalAccountMapping,
  type AccHistoryTransferMode,
  type AccJournalVoucher,
  type AccPeriodControl,
  type AccSourceOwnershipRule,
  type AccSubledger,
  type IntentionallyExcludedItem,
} from '../shared/accounting';
import {
  canApproveAccountingVouchers,
  canCloseAccountingPeriod,
} from '../shared/rbac';
import {
  closePeriodApi,
  fetchAccountingAuditLogs,
  fetchAccountingOverview,
  fetchAccounts,
  fetchDataMappingMatrix,
  fetchExternalAccountMappings,
  fetchJournalVouchers,
  fetchPeriodCloseChecklist,
  fetchSourceOwnershipRules,
  fetchSubledgers,
  reopenPeriodApi,
  savePeriodControlApi,
  seedDefaultCoa,
  type AccountingOverviewResponse,
} from '../services/accountingService';
import { formatWithCommas, toPersianDigits } from '../utils/persianUtils';
import ShamsiDatePicker from './ShamsiDatePicker';
import {
  ErpButton,
  KpiStrip,
  ModuleHeader,
  ModulePrimaryTabs,
  UnifiedModal,
} from './ui/UnifiedErpUi';
import { useErpFeedback } from './ui/ToastContext';
import { AccountingCoaSubledgerPanel } from './accounting/AccountingCoaSubledgerPanel';
import { AccountingVouchersPanel } from './accounting/AccountingVouchersPanel';
import { AccountingReportsPanel } from './accounting/AccountingReportsPanel';
import { AccountingGovernancePanel } from './accounting/AccountingGovernancePanel';
import { AccountingBridgesPanel } from './accounting/AccountingBridgesPanel';
import { AccountingAssetsTaxPanel } from './accounting/AccountingAssetsTaxPanel';
import { AccountingReconciliationPanel } from './accounting/AccountingReconciliationPanel';
import { InventoryWasteCogsPanel } from './accounting/InventoryWasteCogsPanel';
import { VatAndPayrollControlPanel } from './accounting/VatAndPayrollControlPanel';
import { FixedAssetsWorkspace } from './accounting/fixed-assets/FixedAssetsWorkspace';
import { DocumentNumberingSettingsPanel } from './erp/DocumentNumberingSettingsPanel';

type AccountingTabId =
  | 'dashboard'
  | 'coa'
  | 'vouchers'
  | 'reports'
  | 'fixed_assets'
  | 'payroll_settlement'
  | 'inventory_waste_cogs'
  | 'reconciliation'
  | 'settings';

type AccountingSettingsSubTabId =
  | 'period_close'
  | 'numbering'
  | 'tax_vat'
  | 'mapping'
  | 'bridges';

const PERSIAN_MONTHS = [
  'فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور',
  'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند',
];

interface Props {
  db: AppDatabase;
  onUpdateDb?: (updated: AppDatabase) => void;
  currentUser: User | null;
  activeBranchId: string;
  activePeriodId: string;
}

export default function AccountingManagement({
  db,
  onUpdateDb,
  currentUser,
  activeBranchId,
  activePeriodId,
}: Props) {
  const feedback = useErpFeedback();
  const [activeTab, setActiveTab] = useState<AccountingTabId>('dashboard');
  const [settingsSubTab, setSettingsSubTab] = useState<AccountingSettingsSubTabId>('period_close');
  const [loading, setLoading] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [overview, setOverview] = useState<AccountingOverviewResponse | null>(null);
  const [accounts, setAccounts] = useState<AccAccount[]>([]);
  const [subledgers, setSubledgers] = useState<AccSubledger[]>([]);
  const [vouchers, setVouchers] = useState<AccJournalVoucher[]>([]);
  const [mappingRows, setMappingRows] = useState<AccDataMappingMatrixRow[]>([]);
  const [excludedData, setExcludedData] = useState<IntentionallyExcludedItem[]>([]);
  const [ownershipRules, setOwnershipRules] = useState<AccSourceOwnershipRule[]>([]);
  const [externalMappings, setExternalMappings] = useState<AccExternalAccountMapping[]>([]);
  const [auditLogs, setAuditLogs] = useState<AccAuditLogEntry[]>([]);
  const [closeChecklist, setCloseChecklist] = useState<any>(null);

  // Period Control editable draft
  const [cutoverDate, setCutoverDate] = useState('');
  const [historyMode, setHistoryMode] = useState<AccHistoryTransferMode>('unset');
  const [lockedMonths, setLockedMonths] = useState<number[]>([]);
  const [strictMakerChecker, setStrictMakerChecker] = useState(true);
  const [periodNotes, setPeriodNotes] = useState('');
  const [savingControl, setSavingControl] = useState(false);

  // Reopen Modal
  const [showReopenModal, setShowReopenModal] = useState(false);
  const [reopenReason, setReopenReason] = useState('');

  const canApprove = canApproveAccountingVouchers(currentUser);
  const canClose = canCloseAccountingPeriod(currentUser);
  const activePeriodObj = db.periods.find((p) => p.id === activePeriodId);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [
        ovRes,
        accRes,
        subRes,
        vchRes,
        mapRes,
        ownRes,
        extRes,
        chkRes,
        logRes,
      ] = await Promise.all([
        fetchAccountingOverview(activePeriodId, activeBranchId),
        fetchAccounts(activeBranchId),
        fetchSubledgers(undefined, activeBranchId),
        fetchJournalVouchers(activePeriodId, undefined, activeBranchId),
        fetchDataMappingMatrix(activePeriodId, activeBranchId),
        fetchSourceOwnershipRules(activePeriodId, activeBranchId),
        fetchExternalAccountMappings(undefined, activeBranchId),
        fetchPeriodCloseChecklist(activePeriodId, activeBranchId),
        fetchAccountingAuditLogs(activePeriodId, activeBranchId, 100),
      ]);

      setOverview(ovRes);
      setAccounts(accRes.accounts || []);
      setSubledgers(subRes.subledgers || []);
      setVouchers(vchRes.vouchers || []);
      setMappingRows(mapRes.rows || []);
      setExcludedData(mapRes.excludedData || []);
      setOwnershipRules(ownRes.rules || []);
      setExternalMappings(extRes.mappings || []);
      setCloseChecklist(chkRes);
      setAuditLogs(logRes.logs || []);

      const pc: AccPeriodControl | undefined = ovRes.periodControl;
      if (pc) {
        setCutoverDate(pc.cutoverDate || '');
        setHistoryMode(pc.historyTransferMode || 'unset');
        setLockedMonths(Array.isArray(pc.lockedMonths) ? pc.lockedMonths : []);
        setStrictMakerChecker(pc.strictMakerChecker !== false);
        setPeriodNotes(pc.notes || '');
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری اطلاعات ماژول حسابداری');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSeedCoa = async () => {
    try {
      const res = await seedDefaultCoa(activeBranchId);
      feedback.success(`کدینگ استاندارد ایرانی با ${toPersianDigits(res.inserted)} حساب ایجاد شد.`);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ایجاد کدینگ استاندارد');
    }
  };

  const toggleMonthLock = (m: number) => {
    setLockedMonths((prev) =>
      prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m].sort((a, b) => a - b)
    );
  };

  const handleSavePeriodControl = async () => {
    setSavingControl(true);
    try {
      await savePeriodControlApi(
        activePeriodId,
        {
          cutoverDate: cutoverDate.trim() || null,
          historyTransferMode: historyMode,
          lockedMonths,
          strictMakerChecker,
          notes: periodNotes.trim() || null,
        },
        activeBranchId
      );
      feedback.success('تنظیمات کنترل دوره، تاریخ Cutover و قفل ماه‌ها ذخیره شد.');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات دوره');
    } finally {
      setSavingControl(false);
    }
  };

  const handleClosePeriod = async () => {
    try {
      await closePeriodApi(activePeriodId, activeBranchId);
      feedback.success('دوره مالی با موفقیت بسته و قفل شد.');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'بستن دوره ناموفق بود');
    }
  };

  const handleReopenPeriod = async () => {
    if (reopenReason.trim().length < 5) {
      feedback.warning('لطفاً علت بازگشایی دوره را حداقل در ۵ کاراکتر وارد کنید.');
      return;
    }
    try {
      await reopenPeriodApi(activePeriodId, reopenReason.trim(), activeBranchId);
      feedback.success('دوره مالی بازگشایی شد و علت در لاگ ممیزی ثبت گردید.');
      setShowReopenModal(false);
      setReopenReason('');
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بازگشایی دوره');
    }
  };

  const periodClosed = Boolean(overview?.periodControl?.isPeriodClosed);

  return (
    <div className="space-y-5 animate-fadeIn pb-12 text-right font-sans" dir="rtl">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <ModuleHeader
          icon={<BookOpen className="w-5 h-5" />}
          title="حسابداری دوبل و دفترکل جامع ERP"
          subtitle="کدینگ ۴ سطحی، اسناد حسابداری با کنترل تراز و Maker/Checker، گزارش‌های مالی رسمی و حاکمیت تطبیق منابع خارجی"
          periodName={activePeriodObj?.name || activePeriodId}
          recordCount={overview?.counts.vouchersPosted ?? 0}
          recordLabel="سند قطعی‌شده"
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {periodClosed && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/15 border border-rose-500/40 text-rose-600 dark:text-rose-300 text-xs font-black">
                  <Lock className="w-3.5 h-3.5" />
                  دوره بسته است
                </span>
              )}
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
                onClick={() => {
                  setRefreshNonce((n) => n + 1);
                  void loadAll();
                }}
              >
                بروزرسانی
              </ErpButton>
            </div>
          }
        />

        <div className="mt-4">
          <ModulePrimaryTabs
            activeId={activeTab}
            onChange={(id) => setActiveTab(id as AccountingTabId)}
            tabs={[
              { id: 'dashboard', label: 'داشبورد و ممیزی', icon: <LayoutDashboard className="w-4 h-4" /> },
              { id: 'coa', label: 'کدینگ و تفصیلی', icon: <BookOpen className="w-4 h-4" />, badge: toPersianDigits(accounts.length) },
              {
                id: 'vouchers',
                label: 'اسناد حسابداری',
                icon: <FileSpreadsheet className="w-4 h-4" />,
                badge: overview?.counts.vouchersPending ? toPersianDigits(overview.counts.vouchersPending) : undefined,
              },
              { id: 'reports', label: 'گزارش‌ها و دفاتر', icon: <BarChart3 className="w-4 h-4" /> },
              { id: 'fixed_assets', label: 'دارایی‌های ثابت', icon: <Building2 className="w-4 h-4" /> },
              { id: 'payroll_settlement', label: 'تسویه حقوق', icon: <Users className="w-4 h-4" /> },
              { id: 'inventory_waste_cogs', label: 'FIFO، ضایعات و بهای تمام‌شده', icon: <Boxes className="w-4 h-4" /> },
              { id: 'reconciliation', label: 'مغایرت‌گیری جامع', icon: <GitCompare className="w-4 h-4" /> },
              { id: 'settings', label: 'تنظیمات', icon: <Settings className="w-4 h-4" /> },
            ]}
          />
        </div>
      </div>

      {/* Main Content Container */}
      <div className="bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl sm:rounded-3xl shadow-xl p-4 sm:p-6 space-y-5">
        {/* First-run CoA bootstrap prompt */}
        {!loading && accounts.length === 0 && (
          <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="text-sm font-black text-amber-300 flex items-center gap-2">
                <Sparkles className="w-4 h-4" />
                کدینگ حسابداری این شعبه هنوز مقداردهی نشده است
              </div>
              <p className="text-xs text-slate-300">
                می‌توانید با یک کلیک کدینگ استاندارد ۴ سطحی حسابداری ایران (گروه، کل، معین) را ایجاد کرده و سپس حساب‌ها و تفصیلی‌های ERP را همگام‌سازی کنید.
              </p>
            </div>
            <ErpButton variant="primary" size="sm" icon={<Sparkles className="w-4 h-4" />} onClick={handleSeedCoa}>
              ایجاد کدینگ استاندارد ایرانی
            </ErpButton>
          </div>
        )}

        {/* TAB 1: DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-5">
            <KpiStrip
              items={[
                {
                  label: 'تراز دفترکل (بدهکار = بستانکار)',
                  value: overview?.trialBalance.isBalanced ? 'تراز کامل' : 'عدم تراز!',
                  sublabel: `${formatWithCommas(overview?.trialBalance.totalDebit || 0)} ریال`,
                  tone: overview?.trialBalance.isBalanced ? 'success' : 'danger',
                },
                {
                  label: 'اسناد حسابداری دوره',
                  value: toPersianDigits(overview?.counts.vouchersPosted || 0),
                  sublabel: `قطعی | ${toPersianDigits(overview?.counts.vouchersPending || 0)} در انتظار تایید | ${toPersianDigits(overview?.counts.vouchersDraft || 0)} پیش‌نویس`,
                  tone: (overview?.counts.vouchersPending || 0) > 0 ? 'warning' : 'default',
                },
                {
                  label: 'دفتر هزینه واقعی (فاز ۲)',
                  value: formatWithCommas(overview?.counts.expensesNetTotal || 0),
                  sublabel: `ریال خالص | مانده پرداخت‌نشده: ${formatWithCommas(overview?.counts.expensesRemainingTotal || 0)}`,
                  tone: 'default',
                },
                {
                  label: 'حاکمیت نگاشت و مرجعیت (فاز ۰)',
                  value: `${toPersianDigits(overview?.counts.ownershipApproved || 0)} / ${toPersianDigits(overview?.counts.ownershipTotal || 0)}`,
                  sublabel: `مرجع تاییدشده | ${toPersianDigits(overview?.counts.mappingApproved || 0)} نگاشت تاییدشده`,
                  tone: (overview?.counts.mappingPending || 0) > 0 ? 'warning' : 'success',
                },
              ]}
            />

            {/* Governance Safety Highlights */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
                <div className="text-xs font-black text-emerald-400 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4" />
                  استقلال کامل سامان و سپیدار
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  دریافت داده در ماژول‌های سامان و سپیدار صرفاً در Staging همان ماژول ذخیره می‌شود و هیچ تغییری در دفترکل، مانده خزانه یا موجودی ERP بدون تایید صریح ایجاد نمی‌کند.
                </p>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
                <div className="text-xs font-black text-sky-400 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4" />
                  تغییرناپذیری اسناد قطعی و کنترل Maker/Checker
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  اسناد قطعی هرگز حذف فیزیکی نمی‌شوند و اصلاح آن‌ها فقط از مسیر «سند برگشتی» با زنجیره ردیابی انجام می‌شود. تنظیم Maker/Checker:{' '}
                  <strong className="text-white">{strictMakerChecker ? 'فعال' : 'غیرفعال'}</strong>.
                </p>
              </div>
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-1.5">
                <div className="text-xs font-black text-amber-400 flex items-center gap-1.5">
                  <Lock className="w-4 h-4" />
                  وضعیت دوره و تاریخ Cutover
                </div>
                <p className="text-xs text-slate-400 leading-relaxed">
                  تاریخ شروع حسابداری ERP (Cutover):{' '}
                  <strong className="text-white">{cutoverDate ? toPersianDigits(cutoverDate) : 'تعیین نشده'}</strong>
                  <br />
                  روش انتقال تاریخچه:{' '}
                  <strong className="text-white">{HISTORY_TRANSFER_MODE_LABELS_FA[historyMode]}</strong>
                  <br />
                  ماه‌های قفل‌شده:{' '}
                  <strong className="text-white">
                    {lockedMonths.length > 0 ? lockedMonths.map((m) => PERSIAN_MONTHS[m - 1]).join('، ') : 'هیچ‌کدام'}
                  </strong>
                </p>
              </div>
            </div>

            {/* Audit Log Table */}
            <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <History className="w-4 h-4 text-sky-400" />
                  لاگ ممیزی عملیات حسابداری ({toPersianDigits(auditLogs.length)} رویداد اخیر)
                </h3>
              </div>
              <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="p-2.5">زمان</th>
                      <th className="p-2.5">کاربر</th>
                      <th className="p-2.5">موجودیت</th>
                      <th className="p-2.5">عملیات</th>
                      <th className="p-2.5">علت / توضیح</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {auditLogs.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-6 text-center text-slate-500">
                          هنوز رویداد ممیزی در این دوره ثبت نشده است.
                        </td>
                      </tr>
                    ) : (
                      auditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-900/50">
                          <td className="p-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap" dir="ltr">
                            {new Date(log.createdAt).toLocaleString('fa-IR')}
                          </td>
                          <td className="p-2.5 font-bold text-slate-200">{log.actorName}</td>
                          <td className="p-2.5 text-sky-300 font-mono">{log.entityType}</td>
                          <td className="p-2.5">
                            <span className="px-2 py-0.5 rounded-lg bg-slate-800 text-slate-200 font-bold">
                              {log.action}
                            </span>
                          </td>
                          <td className="p-2.5 text-slate-300">{log.reason || '—'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: COA & SUBLEDGERS */}
        {activeTab === 'coa' && (
          <AccountingCoaSubledgerPanel
            db={db}
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            accounts={accounts}
            subledgers={subledgers}
            externalMappings={externalMappings}
            onRefresh={loadAll}
          />
        )}

        {/* TAB 3: JOURNAL VOUCHERS */}
        {activeTab === 'vouchers' && (
          <AccountingVouchersPanel
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            accounts={accounts}
            subledgers={subledgers}
            vouchers={vouchers}
            canApprove={canApprove}
            onRefresh={loadAll}
          />
        )}

        {/* TAB 4: FINANCIAL REPORTS */}
        {activeTab === 'reports' && (
          <AccountingReportsPanel
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            accounts={accounts}
            subledgers={subledgers}
          />
        )}

        {/* TAB 5: DEDICATED FIXED ASSETS & DEPRECIATION (STD 11 / ARTICLE 149) */}
        {activeTab === 'fixed_assets' && (
          <FixedAssetsWorkspace
            db={db}
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            accounts={accounts}
            canApprove={canApprove}
            refreshKey={refreshNonce}
            onRefreshAccounting={loadAll}
          />
        )}

        {/* TAB 6: DEDICATED PAYROLL GL & SETTLEMENT */}
        {activeTab === 'payroll_settlement' && (
          <VatAndPayrollControlPanel
            db={db}
            accounts={accounts}
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            canApprove={canApprove}
            mode="payroll_only"
            refreshKey={refreshNonce}
            onChanged={loadAll}
          />
        )}

        {/* TAB 7: UNIFIED INVENTORY LEDGER, 5-WAY WASTE/SURPLUS, COGS */}
        {activeTab === 'inventory_waste_cogs' && (
          <InventoryWasteCogsPanel
            db={db}
            accounts={accounts}
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
            canApprove={canApprove}
            mode="accounting"
            refreshKey={refreshNonce}
            onChanged={loadAll}
          />
        )}

        {/* TAB 6: COMPREHENSIVE RECONCILIATION */}
        {activeTab === 'reconciliation' && (
          <AccountingReconciliationPanel
            db={db}
            activeBranchId={activeBranchId}
            activePeriodId={activePeriodId}
          />
        )}

        {/* TAB 7: UNIFIED SETTINGS (ALL USER-CONFIGURABLE ACCOUNTING SETTINGS IN ONE PLACE) */}
        {activeTab === 'settings' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-2xl bg-slate-950/70 border border-slate-800">
              {[
                { id: 'period_close' as const, label: 'کنترل دوره، Cutover و بستن حساب', icon: <Lock className="w-3.5 h-3.5" /> },
                { id: 'numbering' as const, label: 'شماره‌گذاری یکتا اسناد', icon: <Hash className="w-3.5 h-3.5" /> },
                { id: 'tax_vat' as const, label: 'مالیات و ارزش افزوده (VAT)', icon: <Percent className="w-3.5 h-3.5" /> },
                { id: 'mapping' as const, label: 'نگاشت حساب‌ها و مرجعیت منابع', icon: <ShieldCheck className="w-3.5 h-3.5" /> },
                { id: 'bridges' as const, label: 'پل‌های انتقال سند (سامان / سپیدار / ERP)', icon: <GitMerge className="w-3.5 h-3.5" /> },
              ].map((st) => (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setSettingsSubTab(st.id)}
                  className={`px-3 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors cursor-pointer ${
                    settingsSubTab === st.id
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
                  }`}
                >
                  {st.icon}
                  <span>{st.label}</span>
                </button>
              ))}
            </div>

            {settingsSubTab === 'numbering' && (
              <DocumentNumberingSettingsPanel
                db={db}
                onUpdateDb={onUpdateDb}
                activeBranchId={activeBranchId}
                activePeriodId={activePeriodId}
                canApprove={canApprove}
                onCoaChanged={loadAll}
              />
            )}

            {settingsSubTab === 'mapping' && (
              <AccountingGovernancePanel
                activeBranchId={activeBranchId}
                activePeriodId={activePeriodId}
                accounts={accounts}
                mappingRows={mappingRows}
                excludedData={excludedData}
                ownershipRules={ownershipRules}
                externalMappings={externalMappings}
                canApprove={canApprove}
                onRefresh={loadAll}
              />
            )}

            {settingsSubTab === 'bridges' && (
              <AccountingBridgesPanel
                db={db}
                activeBranchId={activeBranchId}
                activePeriodId={activePeriodId}
                accounts={accounts}
                canApprove={canApprove}
                refreshKey={refreshNonce}
                onRefreshAccounting={loadAll}
              />
            )}

            {settingsSubTab === 'tax_vat' && (
              <VatAndPayrollControlPanel
                db={db}
                accounts={accounts}
                activeBranchId={activeBranchId}
                activePeriodId={activePeriodId}
                canApprove={canApprove}
                mode="vat_only"
                refreshKey={refreshNonce}
                onChanged={loadAll}
                periodTaxContent={
                  <AccountingAssetsTaxPanel
                    activeBranchId={activeBranchId}
                    activePeriodId={activePeriodId}
                    accounts={accounts}
                    canApprove={canApprove}
                    refreshKey={refreshNonce}
                    onRefreshAccounting={loadAll}
                  />
                }
              />
            )}

            {settingsSubTab === 'period_close' && (
          <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
              {/* Settings Form */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 space-y-4">
                <h3 className="text-sm font-black text-white flex items-center gap-2">
                  <Lock className="w-4 h-4 text-amber-400" />
                  تنظیمات دوره، تاریخ Cutover و قفل ماهانه
                </h3>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1.5">
                      تاریخ شروع حسابداری در ERP (Cutover)
                    </label>
                    <ShamsiDatePicker value={cutoverDate} onChange={setCutoverDate} />
                    <p className="text-[11px] text-slate-500 mt-1">
                      اسناد عملیاتی پیش از این تاریخ فقط طبق روش انتقال تاریخچه قابل ثبت‌اند.
                    </p>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-300 mb-1.5">
                      روش انتقال مانده/تاریخچه (مانعةالجمع)
                    </label>
                    <select
                      value={historyMode}
                      onChange={(e) => setHistoryMode(e.target.value as AccHistoryTransferMode)}
                      disabled={periodClosed}
                      className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2.5 text-xs text-white"
                    >
                      <option value="unset">{HISTORY_TRANSFER_MODE_LABELS_FA.unset}</option>
                      <option value="opening_balance">{HISTORY_TRANSFER_MODE_LABELS_FA.opening_balance}</option>
                      <option value="full_vouchers">{HISTORY_TRANSFER_MODE_LABELS_FA.full_vouchers}</option>
                    </select>
                    <p className="text-[11px] text-slate-500 mt-1">
                      سند افتتاحیه و انتقال ریزاسناد قبل از Cutover هرگز هم‌زمان مجاز نیستند.
                    </p>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-2">
                    قفل ماهانه (ثبت/ویرایش سند در ماه قفل‌شده مسدود می‌شود)
                  </label>
                  <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                    {PERSIAN_MONTHS.map((label, idx) => {
                      const monthNo = idx + 1;
                      const isLocked = lockedMonths.includes(monthNo);
                      return (
                        <button
                          key={monthNo}
                          type="button"
                          disabled={periodClosed}
                          onClick={() => toggleMonthLock(monthNo)}
                          className={`px-2.5 py-2 rounded-xl border text-xs font-bold flex items-center justify-between transition ${
                            isLocked
                              ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                              : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-600'
                          }`}
                        >
                          <span>{label}</span>
                          {isLocked ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5 text-slate-500" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-200 bg-slate-900/70 border border-slate-800 rounded-xl p-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={strictMakerChecker}
                    disabled={periodClosed}
                    onChange={(e) => setStrictMakerChecker(e.target.checked)}
                    className="rounded accent-emerald-500"
                  />
                  <span>
                    <strong className="text-white">کنترل تفکیک ثبت‌کننده و تاییدکننده (Maker/Checker):</strong>{' '}
                    کاربر ثبت‌کننده سند نتواند همان سند را قطعی کند (مگر ادمین سیستم در شرایط اضطراری).
                  </span>
                </label>

                <div>
                  <label className="block text-xs font-bold text-slate-300 mb-1">یادداشت کنترل دوره</label>
                  <textarea
                    rows={2}
                    value={periodNotes}
                    disabled={periodClosed}
                    onChange={(e) => setPeriodNotes(e.target.value)}
                    placeholder="توضیحات حسابدار ارشد درباره تاریخ Cutover یا ضوابط بستن دوره..."
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                  />
                </div>

                {!periodClosed && (
                  <div className="flex justify-end">
                    <ErpButton
                      variant="primary"
                      size="sm"
                      icon={<Save className="w-4 h-4" />}
                      disabled={savingControl || !canApprove}
                      onClick={handleSavePeriodControl}
                    >
                      {savingControl ? 'در حال ذخیره...' : 'ذخیره تنظیمات کنترل دوره'}
                    </ErpButton>
                  </div>
                )}
              </div>

              {/* Period Close Checklist */}
              <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-black text-white flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                    چک‌لیست بستن دوره مالی
                  </h3>
                  <span
                    className={`px-2.5 py-1 rounded-lg text-xs font-black ${
                      periodClosed
                        ? 'bg-rose-500/20 text-rose-300'
                        : closeChecklist?.canClose
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-amber-500/20 text-amber-300'
                    }`}
                  >
                    {periodClosed ? 'دوره بسته شده' : closeChecklist?.canClose ? 'آماده بستن دوره' : 'دارای موانع'}
                  </span>
                </div>

                <div className="space-y-2">
                  {(closeChecklist?.checks || []).map((c: any) => (
                    <div
                      key={c.key}
                      className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                        c.passed
                          ? 'bg-emerald-500/5 border-emerald-500/25 text-emerald-200'
                          : c.severity === 'blocker'
                            ? 'bg-rose-500/10 border-rose-500/35 text-rose-200'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="font-black flex items-center gap-1.5">
                          {c.passed ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5" />
                          )}
                          <span>{c.title}</span>
                        </div>
                        <div className="text-[11px] opacity-85">{c.detail}</div>
                      </div>
                      <span className="shrink-0 px-2 py-0.5 rounded bg-slate-900/70 text-[10px] font-bold">
                        {c.passed ? 'تایید' : c.severity === 'blocker' ? 'مانع الزامی' : 'هشدار'}
                      </span>
                    </div>
                  ))}
                </div>

                <div className="pt-2 border-t border-slate-800 flex flex-wrap items-center justify-end gap-2">
                  {!periodClosed ? (
                    <ErpButton
                      variant="danger"
                      size="sm"
                      icon={<Lock className="w-4 h-4" />}
                      disabled={!canClose || !closeChecklist?.canClose}
                      onClick={handleClosePeriod}
                    >
                      بستن و قفل نهایی دوره مالی
                    </ErpButton>
                  ) : (
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      icon={<Unlock className="w-4 h-4" />}
                      disabled={!canClose}
                      onClick={() => setShowReopenModal(true)}
                    >
                      بازگشایی اضطراری دوره (با ثبت علت)
                    </ErpButton>
                  )}
                </div>
              </div>
            </div>
          </div>
            )}
          </div>
        )}
      </div>

      {/* Reopen Period Modal */}
      {showReopenModal && (
        <UnifiedModal
          open={showReopenModal}
          onClose={() => setShowReopenModal(false)}
          title="بازگشایی دوره مالی بسته‌شده"
          maxWidthClass="max-w-md"
        >
          <div className="space-y-4 text-right" dir="rtl">
            <p className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
              بازگشایی دوره مالی یک عملیات حساس است و نام کاربر، زمان و علت آن به‌صورت غیرقابل‌حذف در لاگ ممیزی ثبت خواهد شد.
            </p>
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1.5">علت بازگشایی دوره (الزامی)</label>
              <textarea
                rows={3}
                value={reopenReason}
                onChange={(e) => setReopenReason(e.target.value)}
                placeholder="مثال: ثبت سند تعدیل مالیاتی طبق گزارش حسابرس..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowReopenModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleReopenPeriod}>
                تایید بازگشایی
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
}
