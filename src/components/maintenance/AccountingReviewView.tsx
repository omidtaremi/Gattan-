/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  FileCheck2,
  Image as ImageIcon,
  RotateCcw,
  ShieldAlert,
  Wallet,
} from 'lucide-react';
import type {
  AppDatabase,
  MaintenanceCostType,
  MaintenancePurchaseRequest,
  MaintenancePurchaseRequestStatus,
} from '../../types';
import {
  COST_TYPE_LABELS,
  PURCHASE_SOURCE_LABELS,
  PURCHASE_STATUS_LABELS,
  approveMaintenancePurchaseByManager,
  getPeriodMaintenanceSlice,
  getPurchaseRequestLines,
  reviewMaintenancePurchaseAccounting,
} from '../../utils/maintenanceEngine';
import { formatWithCommas, matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  EmptyPeriodState,
  ErpButton,
  KpiStrip,
  StatusText,
  UNIFIED_FILTER_LABEL_CLASS,
  UNIFIED_FILTER_SELECT_CLASS,
  UnifiedFilterBar,
  UnifiedModal,
  UnifiedToolbar,
  type StatusTone,
} from '../ui/UnifiedErpUi';
import { SearchableSelect } from '../SearchableSelect';
import { useErpFeedback } from '../ui/ToastContext';

interface AccountingReviewViewProps {
  db: AppDatabase;
  periodId: string;
  currentUser: any;
  isPeriodLocked: boolean;
  canApproveAccounting: boolean;
  canApproveManager: boolean;
  onUpdateDatabase: (updatedDb: AppDatabase) => void;
  onOpenWorkOrder?: (workOrderId: string) => void;
}

const STATUS_TONE: Record<MaintenancePurchaseRequestStatus, StatusTone> = {
  requested: 'neutral',
  pending_manager_approval: 'warning',
  purchased: 'info',
  pending_accounting: 'warning',
  accounting_approved: 'info',
  rejected: 'danger',
  settled: 'success',
  approved: 'info',
  ordered: 'info',
  received: 'success',
  cancelled: 'neutral',
};

export const AccountingReviewView: React.FC<AccountingReviewViewProps> = ({
  db,
  periodId,
  currentUser,
  isPeriodLocked,
  canApproveAccounting,
  canApproveManager,
  onUpdateDatabase,
  onOpenWorkOrder,
}) => {
  const toast = useErpFeedback();
  const slice = useMemo(() => getPeriodMaintenanceSlice(db, periodId), [db, periodId]);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('pending_all');
  const [sourceFilter, setSourceFilter] = useState<string>('');

  const [selectedReq, setSelectedReq] = useState<MaintenancePurchaseRequest | null>(null);
  const [costType, setCostType] = useState<MaintenanceCostType>('expense');
  const [departmentId, setDepartmentId] = useState<string>('');
  const [accountingNote, setAccountingNote] = useState<string>('');
  const [rejectionReason, setRejectionReason] = useState<string>('');
  const [showRejectBox, setShowRejectBox] = useState(false);

  const [previewImage, setPreviewImage] = useState<{ title: string; url: string } | null>(null);

  const reviewerName = currentUser?.fullName || currentUser?.name || currentUser?.username || 'حسابداری';

  const deptName = (id?: string) => slice.departments.find((d) => d.id === id)?.name || '—';
  const woById = (id?: string) => slice.workOrders.find((w) => w.id === id);

  const deptOptions = useMemo(
    () => [
      { value: '', label: 'نامشخص / بدون مرکز هزینه' },
      ...slice.departments.map((d) => ({ value: d.id, label: d.name })),
    ],
    [slice.departments]
  );

  // Relevant queue items (all CMMS purchase requests in this period, sorted newest first)
  const queueItems = useMemo(() => {
    return [...slice.purchaseRequests].sort((a, b) =>
      (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '')
    );
  }, [slice.purchaseRequests]);

  const filteredItems = useMemo(() => {
    return queueItems.filter((pr) => {
      if (statusFilter === 'pending_all') {
        if (
          pr.status !== 'pending_manager_approval' &&
          pr.status !== 'pending_accounting' &&
          pr.status !== 'accounting_approved'
        ) {
          return false;
        }
      } else if (statusFilter && pr.status !== statusFilter) {
        return false;
      }
      if (sourceFilter && pr.purchaseSource !== sourceFilter) return false;
      if (search.trim()) {
        const wo = woById(pr.workOrderId);
        const linesHay = (pr.items || []).map((l) => `${l.partName} ${l.partCode || ''}`).join(' ');
        const hay = `${pr.partName} ${linesHay} ${pr.vendorName || ''} ${pr.invoiceNo || ''} ${pr.requestedBy || ''} ${wo?.workOrderNumber || ''} ${wo?.title || ''}`;
        if (!matchPersianString(hay, search)) return false;
      }
      return true;
    });
  }, [queueItems, statusFilter, sourceFilter, search, slice.workOrders]);

  const kpiStats = useMemo(() => {
    const pendingManager = queueItems.filter((r) => r.status === 'pending_manager_approval');
    const pendingAcc = queueItems.filter((r) => r.status === 'pending_accounting');
    const approvedUnsettled = queueItems.filter((r) => r.status === 'accounting_approved');
    const settled = queueItems.filter((r) => r.status === 'settled');
    const amountOf = (arr: MaintenancePurchaseRequest[]) =>
      arr.reduce((sum, r) => sum + Number(r.actualAmount ?? (r.requestedQty * (r.estimatedUnitCost || 0))), 0);
    return {
      pendingManagerCount: pendingManager.length,
      pendingAccCount: pendingAcc.length,
      pendingAccAmount: amountOf(pendingAcc),
      approvedCount: approvedUnsettled.length,
      approvedAmount: amountOf(approvedUnsettled),
      settledCount: settled.length,
      settledAmount: amountOf(settled),
    };
  }, [queueItems]);

  const openReviewModal = (req: MaintenancePurchaseRequest) => {
    const linkedWo = woById(req.workOrderId);
    setSelectedReq(req);
    setCostType(req.costType || 'expense');
    setDepartmentId(req.departmentId || linkedWo?.departmentId || '');
    setAccountingNote(req.accountingNote || '');
    setRejectionReason(req.rejectionReason || '');
    setShowRejectBox(false);
  };

  const handleManagerApprove = (req: MaintenancePurchaseRequest) => {
    if (isPeriodLocked || !canApproveManager) return;
    try {
      const updatedDb = approveMaintenancePurchaseByManager(db, {
        periodId,
        purchaseRequestId: req.id,
        approvedBy: reviewerName,
        markPurchasedWithMovements: true,
      });
      onUpdateDatabase(updatedDb);
      toast.success(`خرید «${req.partName}» توسط مدیریت تأیید شد و گردش انبار ثبت گردید.`);
      setSelectedReq(null);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در تأیید مدیر.');
    }
  };

  const handleAccountingAction = (action: 'approve' | 'settle' | 'reject') => {
    if (!selectedReq || isPeriodLocked || !canApproveAccounting) return;
    try {
      const updatedDb = reviewMaintenancePurchaseAccounting(db, {
        periodId,
        purchaseRequestId: selectedReq.id,
        action,
        reviewerName,
        costType,
        departmentId: departmentId || undefined,
        accountingNote: accountingNote.trim() || undefined,
        rejectionReason: rejectionReason.trim() || undefined,
      });
      onUpdateDatabase(updatedDb);
      if (action === 'approve') {
        toast.success('بررسی مالی تأیید شد (سند حسابداری نهایی به صورت خودکار صادر نشد).');
      } else if (action === 'settle') {
        toast.success('تسویه مالی / شارژ مجدد تنخواه ثبت شد.');
      } else {
        toast.info('درخواست با ثبت دلیل جهت اصلاح به فنی‌کار بازگردانده شد.');
      }
      setSelectedReq(null);
    } catch (err: any) {
      toast.error(err?.message || 'خطا در ثبت بررسی حسابداری.');
    }
  };

  const displayAmount = (pr: MaintenancePurchaseRequest) =>
    Number(pr.actualAmount ?? Math.round((pr.requestedQty || 0) * (pr.estimatedUnitCost || 0)));

  return (
    <div className="space-y-4">
      {/* Info banner: No auto-posted accounting vouchers */}
      <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 text-xs text-slate-600 dark:text-slate-300 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileCheck2 className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
          <span>
            صف بررسی مالی و تسویه هزینه‌های مستقیم نت — هیچ سند حسابداری قطعی هنگام بستن دستور کار یا ثبت خرید به‌صورت خودکار صادر نمی‌شود.
          </span>
        </div>
        {!canApproveAccounting && (
          <StatusText tone="warning">حالت مشاهده (تأیید و تسویه مخصوص حسابداری/ادمین)</StatusText>
        )}
      </div>

      <KpiStrip
        items={[
          {
            label: 'در انتظار تأیید مدیر (عبور از سقف)',
            value: toPersianDigits(kpiStats.pendingManagerCount),
            sublabel: 'نیازمند مجوز قبل از خرید/ثبت',
            tone: kpiStats.pendingManagerCount > 0 ? 'warning' : 'default',
          },
          {
            label: 'در صف بررسی حسابداری',
            value: toPersianDigits(kpiStats.pendingAccCount),
            sublabel: `${formatWithCommas(kpiStats.pendingAccAmount)} ریال`,
            tone: kpiStats.pendingAccCount > 0 ? 'warning' : 'default',
          },
          {
            label: 'تأیید‌شده / در انتظار تسویه',
            value: toPersianDigits(kpiStats.approvedCount),
            sublabel: `${formatWithCommas(kpiStats.approvedAmount)} ریال`,
            tone: 'info',
          },
          {
            label: 'تسویه‌شده در دوره',
            value: toPersianDigits(kpiStats.settledCount),
            sublabel: `${formatWithCommas(kpiStats.settledAmount)} ریال`,
            tone: 'success',
          },
        ]}
      />

      <UnifiedToolbar
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="جستجوی قطعه، فروشگاه، شماره فاکتور، فنی‌کار یا دستور کار..."
        hasActiveFilters={Boolean(search || statusFilter !== 'pending_all' || sourceFilter)}
        onClearFilters={() => {
          setSearch('');
          setStatusFilter('pending_all');
          setSourceFilter('');
        }}
      />

      <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-2">
        <div>
          <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت بررسی مالی</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="pending_all">موارد نیازمند اقدام (مدیر / حسابداری / تسویه)</option>
            <option value="">همه درخواست‌ها</option>
            <option value="pending_manager_approval">{PURCHASE_STATUS_LABELS.pending_manager_approval}</option>
            <option value="pending_accounting">{PURCHASE_STATUS_LABELS.pending_accounting}</option>
            <option value="accounting_approved">{PURCHASE_STATUS_LABELS.accounting_approved}</option>
            <option value="settled">{PURCHASE_STATUS_LABELS.settled}</option>
            <option value="rejected">{PURCHASE_STATUS_LABELS.rejected}</option>
            <option value="purchased">{PURCHASE_STATUS_LABELS.purchased}</option>
            <option value="requested">{PURCHASE_STATUS_LABELS.requested}</option>
          </select>
        </div>
        <div>
          <label className={UNIFIED_FILTER_LABEL_CLASS}>منبع پرداخت</label>
          <select
            value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}
            className={UNIFIED_FILTER_SELECT_CLASS}
          >
            <option value="">همه منابع خرید</option>
            <option value="petty_cash">{PURCHASE_SOURCE_LABELS.petty_cash}</option>
            <option value="personal_reimbursement">{PURCHASE_SOURCE_LABELS.personal_reimbursement}</option>
            <option value="company_procurement">{PURCHASE_SOURCE_LABELS.company_procurement}</option>
          </select>
        </div>
      </UnifiedFilterBar>

      {filteredItems.length === 0 ? (
        <EmptyPeriodState
          icon={FileCheck2}
          title="موردی در این فیلد صف بررسی مالی وجود ندارد"
          description="با تغییر فیلتر وضعیت می‌توانید تمامی درخواست‌های خرید، تسویه‌شده‌ها یا برگشت‌خورده‌های این دوره مالی را مشاهده کنید."
        />
      ) : (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/70 text-slate-600 dark:text-slate-400">
                  <th className="py-3 px-3 font-bold">قطعه / دستور کار</th>
                  <th className="py-3 px-3 font-bold">منبع خرید / فروشگاه</th>
                  <th className="py-3 px-3 font-bold">فاکتور / مدارک</th>
                  <th className="py-3 px-3 font-bold">مبلغ واقعی (ریال)</th>
                  <th className="py-3 px-3 font-bold">نوع هزینه / مرکز</th>
                  <th className="py-3 px-3 font-bold">وضعیت</th>
                  <th className="py-3 px-3 font-bold text-left">بررسی</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                {filteredItems.map((pr) => {
                  const wo = woById(pr.workOrderId);
                  const lines = getPurchaseRequestLines(pr);
                  const isMultiLine = lines.length > 1;
                  return (
                    <tr
                      key={pr.id}
                      className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-900 dark:text-slate-100 flex flex-wrap items-center gap-1.5">
                          <span>{pr.partName}</span>
                          {isMultiLine ? (
                            <span className="px-1.5 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[10.5px] font-bold text-slate-700 dark:text-slate-300 tabular-nums">
                              {toPersianDigits(lines.length)} قلم
                            </span>
                          ) : (
                            <span className="text-[11px] font-normal text-slate-500 tabular-nums">
                              ({toPersianDigits(pr.requestedQty)} {pr.unit || ''})
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {pr.requestedBy || '—'}
                          {wo && onOpenWorkOrder ? (
                            <button
                              type="button"
                              onClick={() => onOpenWorkOrder(wo.id)}
                              className="mr-2 text-rose-600 dark:text-rose-400 hover:underline font-bold cursor-pointer"
                            >
                              {toPersianDigits(wo.workOrderNumber || wo.id)}
                            </button>
                          ) : null}
                          {pr.consumeImmediately && (
                            <span className="mr-1.5 text-cyan-700 dark:text-cyan-400 font-bold">
                              · مصرف فوری
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-bold text-slate-700 dark:text-slate-200">
                          {pr.purchaseSource ? PURCHASE_SOURCE_LABELS[pr.purchaseSource] : 'درخواست خرید'}
                        </div>
                        <div className="text-[11px] text-slate-500">{pr.vendorName || '—'}</div>
                      </td>
                      <td className="py-3 px-3 tabular-nums">
                        <div className="text-slate-700 dark:text-slate-300">
                          {pr.invoiceNo ? `ش: ${toPersianDigits(pr.invoiceNo)}` : '—'}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          {pr.invoiceImageUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewImage({ title: `تصویر فاکتور — ${pr.partName}`, url: pr.invoiceImageUrl! })
                              }
                              className="inline-flex items-center gap-1 text-[10.5px] font-bold text-cyan-700 dark:text-cyan-400 hover:underline cursor-pointer"
                            >
                              <ImageIcon className="w-3 h-3" /> فاکتور
                            </button>
                          )}
                          {pr.partPhotoUrl && (
                            <button
                              type="button"
                              onClick={() =>
                                setPreviewImage({ title: `تصویر قطعه/داغی — ${pr.partName}`, url: pr.partPhotoUrl! })
                              }
                              className="inline-flex items-center gap-1 text-[10.5px] font-bold text-slate-600 dark:text-slate-300 hover:underline cursor-pointer"
                            >
                              <ImageIcon className="w-3 h-3" /> قطعه
                            </button>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 tabular-nums font-black text-slate-900 dark:text-slate-100">
                        <div>{formatWithCommas(displayAmount(pr))}</div>
                        {Boolean(pr.adjustmentAmount) && (
                          <div className="text-[10px] font-normal text-slate-500">
                            {pr.adjustmentAmount! > 0
                              ? `+${formatWithCommas(pr.adjustmentAmount!)} اضافات`
                              : `${formatWithCommas(pr.adjustmentAmount!)} تخفیف`}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-[11px]">
                        <div className="font-bold text-slate-700 dark:text-slate-300">
                          {pr.costType ? COST_TYPE_LABELS[pr.costType] : 'تعیین‌نشده'}
                        </div>
                        <div className="text-slate-500">{deptName(pr.departmentId || wo?.departmentId)}</div>
                      </td>
                      <td className="py-3 px-3">
                        <StatusText tone={STATUS_TONE[pr.status] || 'neutral'}>
                          {PURCHASE_STATUS_LABELS[pr.status] || pr.status}
                        </StatusText>
                        {pr.rejectionReason && (
                          <div className="text-[10.5px] text-rose-600 dark:text-rose-400 mt-0.5 line-clamp-1">
                            علت: {pr.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-left">
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<Eye className="w-3.5 h-3.5" />}
                          onClick={() => openReviewModal(pr)}
                        >
                          بررسی
                        </ErpButton>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Review Modal */}
      {selectedReq && (() => {
        const linkedWo = woById(selectedReq.workOrderId);
        const modalLines = getPurchaseRequestLines(selectedReq);
        const subtotal = selectedReq.subtotalAmount ?? modalLines.reduce((s, l) => s + l.totalCost, 0);
        const adjustment = selectedReq.adjustmentAmount ?? (displayAmount(selectedReq) - subtotal);
        return (
          <UnifiedModal
            open={Boolean(selectedReq)}
            onClose={() => setSelectedReq(null)}
            title={`بررسی مالی و تسویه: ${selectedReq.partName}`}
            subtitle={`${selectedReq.purchaseSource ? PURCHASE_SOURCE_LABELS[selectedReq.purchaseSource] : 'درخواست خرید نت'} · مبلغ کل فاکتور: ${formatWithCommas(displayAmount(selectedReq))} ریال`}
            icon={FileCheck2}
            maxWidth="3xl"
            footer={
              <div className="flex flex-wrap items-center justify-between gap-2 w-full">
                <ErpButton variant="secondary" onClick={() => setSelectedReq(null)}>
                  بستن
                </ErpButton>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedReq.status === 'pending_manager_approval' && canApproveManager && !isPeriodLocked && (
                    <ErpButton
                      variant="primary"
                      icon={<ShieldAlert className="w-4 h-4" />}
                      onClick={() => handleManagerApprove(selectedReq)}
                    >
                      تأیید مدیریت و ثبت ورود/مصرف
                    </ErpButton>
                  )}

                  {canApproveAccounting &&
                    !isPeriodLocked &&
                    selectedReq.status !== 'pending_manager_approval' && (
                      <>
                        {!showRejectBox ? (
                          <ErpButton
                            variant="danger-subtle"
                            icon={<RotateCcw className="w-4 h-4" />}
                            onClick={() => setShowRejectBox(true)}
                          >
                            رد / برگشت برای اصلاح
                          </ErpButton>
                        ) : (
                          <ErpButton
                            variant="danger"
                            icon={<RotateCcw className="w-4 h-4" />}
                            onClick={() => handleAccountingAction('reject')}
                          >
                            ثبت برگشت با دلیل
                          </ErpButton>
                        )}
                        {selectedReq.status !== 'settled' && selectedReq.status !== 'accounting_approved' && (
                          <ErpButton
                            variant="secondary"
                            icon={<CheckCircle2 className="w-4 h-4" />}
                            onClick={() => handleAccountingAction('approve')}
                          >
                            تأیید حسابداری
                          </ErpButton>
                        )}
                        {selectedReq.status !== 'settled' && (
                          <ErpButton
                            variant="primary"
                            icon={<Wallet className="w-4 h-4" />}
                            onClick={() => handleAccountingAction('settle')}
                          >
                            تأیید و ثبت تسویه تنخواه
                          </ErpButton>
                        )}
                      </>
                    )}
                </div>
              </div>
            }
          >
            <div className="space-y-4 text-xs">
              {/* Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 tabular-nums">
                <div>
                  <span className="text-[10.5px] text-slate-500 block">
                    {modalLines.length > 1 ? 'تعداد اقلام فاکتور' : 'تعداد'}
                  </span>
                  <span className="font-black text-slate-900 dark:text-slate-100">
                    {modalLines.length > 1
                      ? `${toPersianDigits(modalLines.length)} قلم`
                      : `${toPersianDigits(selectedReq.requestedQty)} ${selectedReq.unit || ''}`}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-slate-500 block">مبلغ کل واقعی</span>
                  <span className="font-black text-rose-600 dark:text-rose-400">
                    {formatWithCommas(displayAmount(selectedReq))} ریال
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-slate-500 block">فروشگاه / فاکتور</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {selectedReq.vendorName || '—'} {selectedReq.invoiceNo ? `(#${toPersianDigits(selectedReq.invoiceNo)})` : ''}
                  </span>
                </div>
                <div>
                  <span className="text-[10.5px] text-slate-500 block">دستور کار مرتبط</span>
                  <span className="font-bold text-slate-800 dark:text-slate-200">
                    {linkedWo ? toPersianDigits(linkedWo.workOrderNumber || linkedWo.id) : 'ندارد'}
                  </span>
                </div>
              </div>

              {/* Invoice Line Items Breakdown */}
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950/70 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <span className="font-black text-slate-800 dark:text-slate-200">
                    اقلام فاکتور ({toPersianDigits(modalLines.length)} ردیف)
                  </span>
                  {adjustment !== 0 && (
                    <span className="text-[10.5px] text-slate-500 tabular-nums">
                      جمع ردیف‌ها: {formatWithCommas(subtotal)} ·{' '}
                      {adjustment > 0 ? `اضافات/حمل: +${formatWithCommas(adjustment)}` : `تخفیف: ${formatWithCommas(adjustment)}`} ریال
                    </span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] text-right">
                    <thead>
                      <tr className="bg-slate-50/50 dark:bg-slate-900 text-slate-500 border-b border-slate-100 dark:border-slate-800">
                        <th className="py-2 px-2.5 font-bold">#</th>
                        <th className="py-2 px-2.5 font-bold">قطعه یدکی</th>
                        <th className="py-2 px-2.5 font-bold">مقدار</th>
                        <th className="py-2 px-2.5 font-bold">نرخ واحد (ریال)</th>
                        <th className="py-2 px-2.5 font-bold">جمع ردیف (ریال)</th>
                        <th className="py-2 px-2.5 font-bold">مسیر مصرف</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800 tabular-nums">
                      {modalLines.map((ln, idx) => {
                        const lnWo = woById(ln.workOrderId || selectedReq.workOrderId);
                        return (
                          <tr key={ln.id}>
                            <td className="py-2 px-2.5 text-slate-400">{toPersianDigits(idx + 1)}</td>
                            <td className="py-2 px-2.5 font-bold text-slate-800 dark:text-slate-100">
                              {ln.partName}
                              {ln.partCode && <span className="text-[10px] font-normal text-slate-400 mr-1">({ln.partCode})</span>}
                            </td>
                            <td className="py-2 px-2.5">{toPersianDigits(ln.quantity)} {ln.unit || ''}</td>
                            <td className="py-2 px-2.5">{formatWithCommas(ln.unitCost)}</td>
                            <td className="py-2 px-2.5 font-bold">{formatWithCommas(ln.totalCost)}</td>
                            <td className="py-2 px-2.5">
                              {ln.consumeImmediately && lnWo ? (
                                <span className="text-cyan-700 dark:text-cyan-400 font-bold">
                                  مصرف فوری ({toPersianDigits(lnWo.workOrderNumber || lnWo.id)})
                                </span>
                              ) : (
                                <span className="text-slate-500">ورود به انبار نت</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {selectedReq.emergencyApprovalRequired && selectedReq.status === 'pending_manager_approval' && (
                <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-black">عبور مبلغ از سقف خرید اضطراری فنی‌کار</div>
                    <div className="text-[11px] opacity-90 mt-0.5 tabular-nums">
                      سقف مجاز در لحظه ثبت: {formatWithCommas(selectedReq.emergencyLimitAtRequest || 0)} ریال. پس از تأیید مدیر، گردش ورود/مصرف انبار نت ثبت خواهد شد.
                    </div>
                  </div>
                </div>
              )}

              {/* Evidence Photos */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="font-bold text-slate-700 dark:text-slate-200">تصویر فاکتور خرید</div>
                  {selectedReq.invoiceImageUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewImage({ title: `تصویر فاکتور — ${selectedReq.partName}`, url: selectedReq.invoiceImageUrl! })
                      }
                      className="block w-full cursor-pointer group"
                    >
                      <img
                        src={selectedReq.invoiceImageUrl}
                        alt="فاکتور"
                        className="h-36 w-full object-cover rounded-lg border border-slate-200 dark:border-slate-700 group-hover:opacity-90"
                      />
                    </button>
                  ) : (
                    <div className="h-24 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400">
                      تصویر فاکتور پیوست نشده است
                    </div>
                  )}
                </div>

                <div className="border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="font-bold text-slate-700 dark:text-slate-200">تصویر قطعه جدید / داغی</div>
                  {selectedReq.partPhotoUrl ? (
                    <button
                      type="button"
                      onClick={() =>
                        setPreviewImage({ title: `تصویر قطعه/داغی — ${selectedReq.partName}`, url: selectedReq.partPhotoUrl! })
                      }
                      className="block w-full cursor-pointer group"
                    >
                      <img
                        src={selectedReq.partPhotoUrl}
                        alt="قطعه"
                        className="h-36 w-full object-cover rounded-lg border border-slate-200 dark:border-slate-700 group-hover:opacity-90"
                      />
                    </button>
                  ) : (
                    <div className="h-24 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 flex items-center justify-center text-slate-400">
                      تصویر قطعه پیوست نشده است
                    </div>
                  )}
                </div>
              </div>

              {/* Accounting classification */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                <div>
                  <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                    طبقه‌بندی نوع هزینه
                  </label>
                  <select
                    disabled={!canApproveAccounting || isPeriodLocked}
                    value={costType}
                    onChange={(e) => setCostType(e.target.value as MaintenanceCostType)}
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-bold"
                  >
                    <option value="expense">{COST_TYPE_LABELS.expense}</option>
                    <option value="capital">{COST_TYPE_LABELS.capital}</option>
                  </select>
                </div>
                <div>
                  <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                    مرکز هزینه (دپارتمان)
                  </label>
                  <SearchableSelect
                    disabled={!canApproveAccounting || isPeriodLocked}
                    options={deptOptions}
                    value={departmentId}
                    onChange={setDepartmentId}
                    placeholder="انتخاب مرکز هزینه..."
                    searchPlaceholder="جستجوی دپارتمان..."
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-600 dark:text-slate-300 mb-1">
                  یادداشت بررسی مالی / شرح تسویه
                </label>
                <textarea
                  disabled={!canApproveAccounting || isPeriodLocked}
                  rows={2}
                  value={accountingNote}
                  onChange={(e) => setAccountingNote(e.target.value)}
                  placeholder="مثلاً در سند تنخواه شماره ... منظور یا شارژ مجدد انجام شد."
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>

              {(showRejectBox || selectedReq.rejectionReason) && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50/70 dark:bg-rose-950/30 space-y-1.5">
                  <label className="block font-bold text-rose-700 dark:text-rose-300">
                    دلیل رد / برگشت برای اصلاح توسط فنی‌کار *
                  </label>
                  <textarea
                    disabled={!canApproveAccounting || isPeriodLocked}
                    rows={2}
                    value={rejectionReason}
                    onChange={(e) => setRejectionReason(e.target.value)}
                    placeholder="علت نقص فاکتور، مغایرت مبلغ یا نیاز به پیوست داغی را بنویسید..."
                    className="w-full px-3 py-2 rounded-xl border border-rose-300 dark:border-rose-700 bg-white dark:bg-slate-950"
                  />
                </div>
              )}

              {selectedReq.isSettled && (
                <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 text-[11.5px] tabular-nums">
                  تسویه‌شده توسط <strong>{selectedReq.settledBy || '—'}</strong> در تاریخ{' '}
                  {selectedReq.settledAt ? toPersianDigits(selectedReq.settledAt.slice(0, 10)) : '—'}
                </div>
              )}
            </div>
          </UnifiedModal>
        );
      })()}

      {/* Enlarged image viewer modal */}
      <UnifiedModal
        open={Boolean(previewImage)}
        onClose={() => setPreviewImage(null)}
        title={previewImage?.title || 'پیش‌نمایش تصویر'}
        maxWidth="3xl"
      >
        {previewImage && (
          <img
            src={previewImage.url}
            alt={previewImage.title}
            className="w-full max-h-[70vh] object-contain rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950"
          />
        )}
      </UnifiedModal>
    </div>
  );
};
