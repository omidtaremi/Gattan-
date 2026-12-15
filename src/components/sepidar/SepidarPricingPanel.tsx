/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Sepidar POS Product Sale Price Update & Persistent Price History Panel.
 * Reuses existing `sepidar_staging_records` (entity_type='item') <-> ERP Final Product links.
 * Updates ONLY `Product.salePrice` in the active fiscal period from `POS.Item.SalePrice`.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  CheckCircle2,
  GitCompare,
  History,
  Link2,
  Loader2,
  RefreshCw,
  Tag,
  TrendingUp,
} from 'lucide-react';
import {
  matchesSepidarSearchQuery,
  type SepidarProductPricingProposal,
  type SepidarProductPricingWorkspaceResponse,
} from '../../shared/sepidarPos';
import {
  applySepidarMasterDecisionApi,
  approveSepidarProductPricesApi,
  fetchSepidarErpCandidates,
  fetchSepidarPricingWorkspaceApi,
  type SepidarErpCandidates,
} from '../../services/sepidarPosService';
import { SearchableSelect } from '../SearchableSelect';
import { ErpButton, KpiStrip, UnifiedModal, UnifiedSearchInput } from '../ui/UnifiedErpUi';

interface SepidarPricingPanelProps {
  branchId: string;
  onNotify: (msg: string, type?: 'success' | 'error') => void;
  onGoToMasterReconcile: () => void;
  onPricesApplied?: () => Promise<void> | void;
}

type ProposalFilter = 'actionable' | 'all' | 'unmatched' | 'same_price' | 'zero_price';
type SubView = 'proposals' | 'history';

function fmtRial(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  return `${Math.round(v).toLocaleString('fa-IR')} ریال`;
}

function fmtDateTimeFa(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export const SepidarPricingPanel: React.FC<SepidarPricingPanelProps> = ({
  branchId,
  onNotify,
  onGoToMasterReconcile,
  onPricesApplied,
}) => {
  const [loading, setLoading] = useState(true);
  const [workspace, setWorkspace] = useState<SepidarProductPricingWorkspaceResponse | null>(null);
  const [erpCandidates, setErpCandidates] = useState<SepidarErpCandidates | null>(null);
  const [subView, setSubView] = useState<SubView>('proposals');
  const [filter, setFilter] = useState<ProposalFilter>('actionable');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Confirm batch / single price approval modal
  const [confirmItems, setConfirmItems] = useState<SepidarProductPricingProposal[] | null>(null);
  const [approvalNotes, setApprovalNotes] = useState('');
  const [approving, setApproving] = useState(false);

  // Quick inline link modal for unmatched Sepidar items (reuses existing master link API)
  const [linkTarget, setLinkTarget] = useState<SepidarProductPricingProposal | null>(null);
  const [linkErpProductId, setLinkErpProductId] = useState('');
  const [linking, setLinking] = useState(false);

  const loadWorkspace = useCallback(async () => {
    setLoading(true);
    try {
      const [wsRes, candRes] = await Promise.all([
        fetchSepidarPricingWorkspaceApi(branchId),
        fetchSepidarErpCandidates(branchId).catch(() => null),
      ]);
      setWorkspace(wsRes.workspace);
      if (candRes?.candidates) {
        setErpCandidates(candRes.candidates);
      }
      setSelectedIds((prev) => {
        const validIds = new Set(wsRes.workspace.proposals.filter((p) => p.canApprove).map((p) => p.stagingId));
        const next = new Set<string>();
        prev.forEach((id) => {
          if (validIds.has(id)) next.add(id);
        });
        return next;
      });
    } catch (err: any) {
      onNotify(err?.message || 'خطا در بارگذاری کارتابل به‌روزرسانی قیمت محصولات', 'error');
    } finally {
      setLoading(false);
    }
  }, [branchId, onNotify]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const filteredProposals = useMemo(() => {
    const list = workspace?.proposals || [];
    return list.filter((p) => {
      if (filter === 'actionable' && !p.canApprove) return false;
      if (filter === 'unmatched' && p.linkStatus !== 'unmatched') return false;
      if (filter === 'same_price' && !(p.erpProductId && p.sepidarSalePriceRial > 0 && !p.hasPriceChange)) return false;
      if (filter === 'zero_price' && p.sepidarSalePriceRial > 0) return false;

      if (search.trim()) {
        return matchesSepidarSearchQuery(search, [
          p.sourceItemCode,
          p.sourceItemTitle,
          p.sourceBarcode,
          p.erpProductName,
          p.erpAccountId,
          p.sepidarSalePriceRial,
          p.erpSalePriceRial,
        ]);
      }
      return true;
    });
  }, [workspace, filter, search]);

  const filteredHistory = useMemo(() => {
    const list = workspace?.history || [];
    if (!search.trim()) return list;
    return list.filter((h) =>
      matchesSepidarSearchQuery(search, [
        h.sourceItemCode,
        h.sourceItemTitle,
        h.erpProductName,
        h.erpAccountId,
        h.approvedBy,
        h.notes,
        h.newSalePrice,
        h.previousSalePrice,
      ])
    );
  }, [workspace, search]);

  const visibleApprovable = useMemo(
    () => filteredProposals.filter((p) => p.canApprove && p.erpProductId),
    [filteredProposals]
  );

  const allVisibleSelected =
    visibleApprovable.length > 0 && visibleApprovable.every((p) => selectedIds.has(p.stagingId));

  const toggleSelectAllVisible = () => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visibleApprovable.forEach((p) => next.delete(p.stagingId));
      } else {
        visibleApprovable.forEach((p) => next.add(p.stagingId));
      }
      return next;
    });
  };

  const toggleRow = (stagingId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(stagingId)) next.delete(stagingId);
      else next.add(stagingId);
      return next;
    });
  };

  const selectedProposals = useMemo(() => {
    const list = workspace?.proposals || [];
    return list.filter((p) => selectedIds.has(p.stagingId) && p.canApprove && p.erpProductId);
  }, [workspace, selectedIds]);

  const handleConfirmApprove = async () => {
    if (!confirmItems || confirmItems.length === 0) return;
    setApproving(true);
    try {
      const payloadItems = confirmItems
        .filter((p) => p.erpProductId)
        .map((p) => ({
          stagingId: p.stagingId,
          erpProductId: p.erpProductId!,
        }));
      const res = await approveSepidarProductPricesApi({
        branchId,
        items: payloadItems,
        notes: approvalNotes.trim() || undefined,
      });
      onNotify(
        `قیمت فروش ${res.updatedCount.toLocaleString('fa-IR')} محصول نهایی در دوره فعال ERP با موفقیت به‌روزرسانی و در تاریخچه ثبت شد.`
      );
      setConfirmItems(null);
      setApprovalNotes('');
      setSelectedIds(new Set());
      await loadWorkspace();
      await onPricesApplied?.();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در به‌روزرسانی قیمت فروش محصولات', 'error');
    } finally {
      setApproving(false);
    }
  };

  const handleQuickLinkProduct = async () => {
    if (!linkTarget || !linkErpProductId) return;
    setLinking(true);
    try {
      await applySepidarMasterDecisionApi({
        branchId,
        stagingId: linkTarget.stagingId,
        action: 'link_existing',
        erpRecordId: linkErpProductId,
        erpEntityType: 'product',
      });
      onNotify(`کالای «${linkTarget.sourceItemTitle}» با موفقیت به محصول نهایی انتخاب‌شده متصل شد.`);
      setLinkTarget(null);
      setLinkErpProductId('');
      await loadWorkspace();
    } catch (err: any) {
      onNotify(err?.message || 'خطا در اتصال کالا به محصول نهایی ERP', 'error');
    } finally {
      setLinking(false);
    }
  };

  const productSelectOptions = useMemo(() => {
    return (erpCandidates?.products || []).map((prod) => ({
      value: prod.id,
      label: `${prod.name}${prod.accountId ? ` — کد: ${prod.accountId}` : ''}`,
      subLabel: prod.periodName || undefined,
    }));
  }, [erpCandidates]);

  const summary = workspace?.summary;

  return (
    <div className="space-y-4">
      {/* KPI Strip */}
      <KpiStrip
        className="lg:grid-cols-5"
        items={[
          {
            label: 'کل کالاهای سپیدار',
            value: (summary?.totalItems ?? 0).toLocaleString('fa-IR'),
            sublabel: workspace?.activePeriodName ? `دوره فعال: ${workspace.activePeriodName}` : undefined,
          },
          {
            label: 'آماده به‌روزرسانی قیمت',
            value: (summary?.pendingPriceUpdateCount ?? 0).toLocaleString('fa-IR'),
            tone: (summary?.pendingPriceUpdateCount ?? 0) > 0 ? 'warning' : 'success',
            sublabel: 'دارای اختلاف قیمت با ERP',
          },
          {
            label: 'متصل به محصول ERP',
            value: ((summary?.confirmedLinkedCount ?? 0) + (summary?.suggestedLinkedCount ?? 0)).toLocaleString('fa-IR'),
            tone: 'info',
            sublabel: `${(summary?.confirmedLinkedCount ?? 0).toLocaleString('fa-IR')} تأییدشده · ${(summary?.suggestedLinkedCount ?? 0).toLocaleString('fa-IR')} پیشنهادی`,
          },
          {
            label: 'هم‌قیمت با سپیدار',
            value: (summary?.samePriceCount ?? 0).toLocaleString('fa-IR'),
            tone: 'success',
          },
          {
            label: 'تطبیق‌نشده / نیازمند بررسی',
            value: (summary?.unmatchedCount ?? 0).toLocaleString('fa-IR'),
            tone: (summary?.unmatchedCount ?? 0) > 0 ? 'danger' : 'default',
          },
        ]}
      />

      {/* Informational Banner */}
      <div className="rounded-2xl border border-indigo-500/30 bg-indigo-50/70 dark:bg-indigo-950/25 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-2.5 text-xs text-indigo-950 dark:text-indigo-200 leading-relaxed">
          <Tag className="h-4 w-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-black">به‌روزرسانی کنترل‌شده قیمت فروش محصولات نهایی (منبع: POS.ItemSalePrice / DefaultPrice):</span>{' '}
            تطبیق کالاها به‌صورت مشترک از تب «تطبیق و نگاشت اطلاعات پایه» خوانده می‌شود و با تأیید شما{' '}
            <span className="font-black underline decoration-indigo-400/70">فقط فیلد «قیمت فروش» (salePrice)</span>{' '}
            محصول نهایی دوره فعال ERP به‌روزرسانی و در تاریخچه ثبت می‌گردد.
          </div>
        </div>
        <ErpButton
          variant="secondary"
          size="sm"
          icon={GitCompare}
          onClick={onGoToMasterReconcile}
        >
          تطبیق و نگاشت اطلاعات پایه
        </ErpButton>
      </div>

      {summary && summary.totalItems > 0 && summary.zeroSepidarPriceCount === summary.totalItems && (
        <div className="rounded-2xl border border-amber-400/40 bg-amber-50/80 dark:bg-amber-950/30 px-4 py-3 text-xs text-amber-900 dark:text-amber-200 leading-relaxed flex items-start gap-2.5">
          <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div>
            <span className="font-black">قیمت‌های جدول POS.ItemSalePrice هنوز از سرویس ویندوزی دریافت نشده است:</span>{' '}
            در تب «تنظیمات سرویس و خطاها ← اتصال و وضعیت سرویس ویندوزی»، عامل ویندوزی را به نسخه <span className="font-mono font-bold">v1.2.4</span> یا جدیدتر به‌روزرسانی کنید؛ پس از به‌روزرسانی، قیمت فروش تمام کالاها به‌صورت خودکار دریافت و اینجا نمایش داده می‌شود.
          </div>
        </div>
      )}

      {/* Sub-view Switcher + Toolbar */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-950 p-1 rounded-xl border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => setSubView('proposals')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer ${
                subView === 'proposals'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <TrendingUp className="h-3.5 w-3.5" />
              <span>پیشنهادهای به‌روزرسانی قیمت</span>
              {(summary?.pendingPriceUpdateCount ?? 0) > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-white/20 text-[10px] font-mono">
                  {(summary?.pendingPriceUpdateCount ?? 0).toLocaleString('fa-IR')}
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={() => setSubView('history')}
              className={`px-3 py-1.5 rounded-lg text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer ${
                subView === 'history'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800'
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>تاریخچه تغییرات قیمت</span>
              {(workspace?.history.length ?? 0) > 0 && (
                <span className="px-1.5 py-0.5 rounded-md bg-slate-500/20 text-[10px] font-mono">
                  {(workspace?.history.length ?? 0).toLocaleString('fa-IR')}
                </span>
              )}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <UnifiedSearchInput
              value={search}
              onChange={setSearch}
              placeholder="جستجو بر اساس نام، کد حسابداری، بارکد یا مبلغ..."
            />
            <ErpButton
              variant="secondary"
              size="sm"
              icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}
              disabled={loading}
              onClick={loadWorkspace}
            >
              بازخوانی
            </ErpButton>
            {subView === 'proposals' && (
              <ErpButton
                variant="primary"
                size="sm"
                icon={CheckCircle2}
                disabled={selectedProposals.length === 0 || approving}
                className="!bg-emerald-600 hover:!bg-emerald-500 active:!bg-emerald-700 !border-emerald-500/80 !shadow-emerald-600/20"
                onClick={() => {
                  setApprovalNotes('');
                  setConfirmItems(selectedProposals);
                }}
              >
                اعمال قیمت انتخاب‌شده ({selectedProposals.length.toLocaleString('fa-IR')})
              </ErpButton>
            )}
          </div>
        </div>

        {/* Filter bar for Proposals */}
        {subView === 'proposals' && (
          <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-slate-100 dark:border-slate-800/80">
            {(
              [
                {
                  id: 'actionable',
                  label: `آماده به‌روزرسانی (${(summary?.pendingPriceUpdateCount ?? 0).toLocaleString('fa-IR')})`,
                },
                {
                  id: 'all',
                  label: `همه کالاها (${(summary?.totalItems ?? 0).toLocaleString('fa-IR')})`,
                },
                {
                  id: 'unmatched',
                  label: `تطبیق‌نشده (${(summary?.unmatchedCount ?? 0).toLocaleString('fa-IR')})`,
                },
                {
                  id: 'same_price',
                  label: `بدون تغییر قیمت (${(summary?.samePriceCount ?? 0).toLocaleString('fa-IR')})`,
                },
                {
                  id: 'zero_price',
                  label: `بدون قیمت در سپیدار (${(summary?.zeroSepidarPriceCount ?? 0).toLocaleString('fa-IR')})`,
                },
              ] as Array<{ id: ProposalFilter; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFilter(opt.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                  filter === opt.id
                    ? 'bg-slate-900 dark:bg-indigo-600 text-white border-slate-900 dark:border-indigo-500'
                    : 'bg-slate-50 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Main Table */}
      {loading && !workspace ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 flex items-center justify-center gap-2 text-xs font-bold text-slate-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>در حال بارگذاری مقایسه قیمت کالاهای سپیدار و محصولات فروش ERP...</span>
        </div>
      ) : subView === 'proposals' ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {filteredProposals.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <CheckCircle2 className="h-8 w-8 text-emerald-500 mx-auto opacity-80" />
              <div className="text-sm font-black text-slate-700 dark:text-slate-200">
                {filter === 'actionable'
                  ? 'همه کالاهای متصل‌شده با قیمت فروش سپیدار همگام هستند.'
                  : 'موردی مطابق فیلتر انتخابی یافت نشد.'}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/90 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 text-center w-10">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        disabled={visibleApprovable.length === 0}
                        onChange={toggleSelectAllVisible}
                        className="h-4 w-4 rounded accent-indigo-600 cursor-pointer"
                        title="انتخاب همه ردیف‌های قابل اعمال"
                      />
                    </th>
                    <th className="py-2.5 px-3 font-extrabold">کالای سپیدار (POS.Item)</th>
                    <th className="py-2.5 px-3 font-extrabold">محصول نهایی ERP (دوره فعال)</th>
                    <th className="py-2.5 px-3 font-extrabold text-center">وضعیت تطبیق</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">قیمت فروش فعلی ERP</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">قیمت فروش سپیدار</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">اختلاف</th>
                    <th className="py-2.5 px-3 font-extrabold text-center">عملیات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredProposals.map((item) => {
                    const isSelected = selectedIds.has(item.stagingId);
                    const isIncrease = (item.diffRial ?? 0) > 0;
                    const isDecrease = (item.diffRial ?? 0) < 0;
                    return (
                      <tr
                        key={item.stagingId}
                        className={`transition-colors hover:bg-slate-50/80 dark:hover:bg-slate-800/40 ${
                          isSelected ? 'bg-indigo-50/60 dark:bg-indigo-950/25' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3 text-center">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={!item.canApprove}
                            onChange={() => toggleRow(item.stagingId)}
                            className="h-4 w-4 rounded accent-indigo-600 cursor-pointer disabled:opacity-30"
                          />
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-black text-slate-900 dark:text-slate-100">
                            {item.sourceItemTitle}
                          </div>
                          <div className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono flex flex-wrap gap-2 mt-0.5">
                            {item.sourceItemCode && <span>کد: {item.sourceItemCode}</span>}
                            {item.sourceBarcode && <span>بارکد: {item.sourceBarcode}</span>}
                            {item.sourceIsActive === false && (
                              <span className="text-rose-500 font-sans font-bold">غیرفعال در سپیدار</span>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3">
                          {item.erpProductId ? (
                            <div>
                              <div className="font-bold text-slate-800 dark:text-slate-200">
                                {item.erpProductName}
                              </div>
                              <div className="text-[10.5px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">
                                کد حسابداری: {item.erpAccountId || 'ندارد'}
                              </div>
                            </div>
                          ) : (
                            <span className="text-[11px] font-bold text-rose-500 dark:text-rose-400">
                              متصل به محصول نهایی نیست
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {item.linkStatus === 'confirmed' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold">
                              <CheckCircle2 className="h-3 w-3" />
                              تأییدشده
                            </span>
                          ) : item.linkStatus === 'suggested' ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10.5px] font-bold">
                              <GitCompare className="h-3 w-3" />
                              پیشنهادی (کد)
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-rose-500/15 text-rose-700 dark:text-rose-300 text-[10.5px] font-bold">
                              <AlertTriangle className="h-3 w-3" />
                              تطبیق‌نشده
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono font-bold text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {fmtRial(item.erpSalePriceRial)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono font-black text-slate-900 dark:text-white whitespace-nowrap">
                          {item.sepidarSalePriceRial > 0 ? (
                            fmtRial(item.sepidarSalePriceRial)
                          ) : (
                            <span className="text-slate-400 font-normal">۰ (ثبت‌نشده)</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono whitespace-nowrap">
                          {item.hasPriceChange && item.diffRial !== null ? (
                            <div
                              className={`inline-flex items-center gap-1 font-black ${
                                isIncrease
                                  ? 'text-emerald-600 dark:text-emerald-400'
                                  : isDecrease
                                  ? 'text-rose-600 dark:text-rose-400'
                                  : 'text-slate-500'
                              }`}
                            >
                              {isIncrease ? (
                                <ArrowUpRight className="h-3.5 w-3.5" />
                              ) : (
                                <ArrowDownRight className="h-3.5 w-3.5" />
                              )}
                              <span>
                                {isIncrease ? '+' : ''}
                                {Math.round(item.diffRial).toLocaleString('fa-IR')}
                              </span>
                              {item.diffPercent !== null && (
                                <span className="text-[10px] opacity-80">
                                  ({isIncrease ? '+' : ''}
                                  {item.diffPercent.toLocaleString('fa-IR')}٪)
                                </span>
                              )}
                            </div>
                          ) : item.erpProductId && item.sepidarSalePriceRial > 0 ? (
                            <span className="text-[10.5px] text-emerald-600 dark:text-emerald-400 font-sans font-bold">
                              هم‌قیمت
                            </span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          {item.canApprove ? (
                            <ErpButton
                              variant="primary"
                              size="sm"
                              disabled={approving}
                              className="!bg-emerald-600 hover:!bg-emerald-500 active:!bg-emerald-700 !border-emerald-500/80 !shadow-emerald-600/20"
                              onClick={() => {
                                setApprovalNotes('');
                                setConfirmItems([item]);
                              }}
                            >
                              اعمال قیمت
                            </ErpButton>
                          ) : item.linkStatus === 'unmatched' ? (
                            <ErpButton
                              variant="secondary"
                              size="sm"
                              icon={Link2}
                              onClick={() => {
                                setLinkTarget(item);
                                setLinkErpProductId('');
                              }}
                            >
                              اتصال به محصول
                            </ErpButton>
                          ) : (
                            <span className="text-[10.5px] text-slate-400">
                              {item.lastPriceApprovedAt
                                ? `آخرین تأیید: ${fmtDateTimeFa(item.lastPriceApprovedAt)}`
                                : '—'}
                            </span>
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
      ) : (
        /* Price History Table */
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {filteredHistory.length === 0 ? (
            <div className="p-10 text-center space-y-2">
              <History className="h-8 w-8 text-slate-400 mx-auto opacity-70" />
              <div className="text-sm font-black text-slate-700 dark:text-slate-200">
                هنوز هیچ تغییر قیمتی از سپیدار ثبت نشده است.
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950/90 text-[11px] text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 font-extrabold">تاریخ و ساعت</th>
                    <th className="py-2.5 px-3 font-extrabold">محصول نهایی ERP</th>
                    <th className="py-2.5 px-3 font-extrabold">کالای سپیدار</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">قیمت قبلی</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">قیمت جدید</th>
                    <th className="py-2.5 px-3 font-extrabold text-left">تغییر</th>
                    <th className="py-2.5 px-3 font-extrabold">تأییدکننده</th>
                    <th className="py-2.5 px-3 font-extrabold">توضیحات</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {filteredHistory.map((h) => {
                    const isInc = h.priceDiff > 0;
                    return (
                      <tr key={h.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {fmtDateTimeFa(h.approvedAt)}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {h.erpProductName}
                          </div>
                          {h.erpAccountId && (
                            <div className="text-[10px] font-mono text-slate-500">کد: {h.erpAccountId}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="text-slate-700 dark:text-slate-300">{h.sourceItemTitle}</div>
                          {h.sourceItemCode && (
                            <div className="text-[10px] font-mono text-slate-500">کد: {h.sourceItemCode}</div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono text-slate-500 whitespace-nowrap">
                          {fmtRial(h.previousSalePrice)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono font-black text-slate-900 dark:text-white whitespace-nowrap">
                          {fmtRial(h.newSalePrice)}
                        </td>
                        <td className="py-2.5 px-3 text-left font-mono whitespace-nowrap">
                          <span
                            className={`font-black ${
                              isInc
                                ? 'text-emerald-600 dark:text-emerald-400'
                                : 'text-rose-600 dark:text-rose-400'
                            }`}
                          >
                            {isInc ? '+' : ''}
                            {Math.round(h.priceDiff).toLocaleString('fa-IR')}
                            {h.priceDiffPercent !== null && (
                              <span className="text-[10px] mr-1 opacity-80">
                                ({isInc ? '+' : ''}
                                {h.priceDiffPercent.toLocaleString('fa-IR')}٪)
                              </span>
                            )}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-bold text-slate-700 dark:text-slate-300 whitespace-nowrap">
                          {h.approvedBy}
                        </td>
                        <td className="py-2.5 px-3 text-slate-500 dark:text-slate-400 max-w-[200px] truncate">
                          {h.notes || '—'}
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

      {/* Confirmation Modal for Price Approval */}
      {confirmItems && (
        <UnifiedModal
          open={Boolean(confirmItems)}
          onClose={() => !approving && setConfirmItems(null)}
          title={`تأیید به‌روزرسانی قیمت فروش (${confirmItems.length.toLocaleString('fa-IR')} محصول)`}
          maxWidth="3xl"
        >
          <div className="space-y-4">
            <div className="rounded-xl border border-amber-500/35 bg-amber-50/70 dark:bg-amber-950/30 p-3 text-xs text-amber-950 dark:text-amber-200 leading-relaxed">
              با تأیید این عملیات، <strong>فقط فیلد «قیمت فروش» (salePrice)</strong> برای{' '}
              <strong>{confirmItems.length.toLocaleString('fa-IR')} محصول نهایی</strong> در دوره فعال{' '}
              <strong>{workspace?.activePeriodName}</strong> به مقدار ثبت‌شده در سپیدار تغییر خواهد کرد و سوابق آن در تاریخچه ثبت می‌شود.
            </div>

            <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-right text-xs">
                <thead className="bg-slate-50 dark:bg-slate-950 text-[10.5px] text-slate-500 sticky top-0">
                  <tr>
                    <th className="py-2 px-3">محصول نهایی ERP</th>
                    <th className="py-2 px-3 text-left">قیمت فروش فعلی</th>
                    <th className="py-2 px-3 text-left">قیمت فروش جدید (سپیدار)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {confirmItems.map((c) => (
                    <tr key={c.stagingId}>
                      <td className="py-2 px-3 font-bold text-slate-800 dark:text-slate-100">
                        {c.erpProductName}
                        {c.erpAccountId && (
                          <span className="text-[10px] font-mono text-slate-400 mr-1.5">({c.erpAccountId})</span>
                        )}
                      </td>
                      <td className="py-2 px-3 text-left font-mono text-slate-500">
                        {fmtRial(c.erpSalePriceRial)}
                      </td>
                      <td className="py-2 px-3 text-left font-mono font-black text-emerald-600 dark:text-emerald-400">
                        {fmtRial(c.sepidarSalePriceRial)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 dark:text-slate-300 mb-1">
                توضیحات ثبت در تاریخچه (اختیاری):
              </label>
              <input
                type="text"
                value={approvalNotes}
                onChange={(e) => setApprovalNotes(e.target.value)}
                maxLength={500}
                placeholder="مثلاً: به‌روزرسانی نرخ فروش خردادماه مطابق صندوق سپیدار"
                className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-indigo-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton
                variant="secondary"
                disabled={approving}
                onClick={() => setConfirmItems(null)}
              >
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                icon={approving ? <Loader2 className="w-4 h-4 animate-spin" /> : CheckCircle2}
                disabled={approving}
                className="!bg-emerald-600 hover:!bg-emerald-500 active:!bg-emerald-700 !border-emerald-500/80 !shadow-emerald-600/20"
                onClick={handleConfirmApprove}
              >
                {approving ? 'در حال ثبت قیمت‌ها...' : 'تأیید و اعمال قیمت فروش'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* Quick Inline Link Modal (reuses existing master linking API) */}
      {linkTarget && (
        <UnifiedModal
          open={Boolean(linkTarget)}
          onClose={() => !linking && setLinkTarget(null)}
          title={`اتصال کالای سپیدار به محصول نهایی ERP`}
          maxWidth="lg"
        >
          <div className="space-y-4 min-h-[240px]">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 text-xs space-y-1">
              <div className="font-black text-slate-900 dark:text-white">{linkTarget.sourceItemTitle}</div>
              <div className="text-[11px] text-slate-500 font-mono">
                کد سپیدار: {linkTarget.sourceItemCode || 'ندارد'} · قیمت سپیدار: {fmtRial(linkTarget.sepidarSalePriceRial)}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                انتخاب محصول نهایی در دوره فعال ({workspace?.activePeriodName}):
              </label>
              <SearchableSelect
                options={productSelectOptions}
                value={linkErpProductId}
                onChange={setLinkErpProductId}
                placeholder="جستجو و انتخاب محصول نهایی..."
                usePortal
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton variant="secondary" disabled={linking} onClick={() => setLinkTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                icon={linking ? <Loader2 className="w-4 h-4 animate-spin" /> : Link2}
                disabled={!linkErpProductId || linking}
                onClick={handleQuickLinkProduct}
              >
                {linking ? 'در حال ثبت اتصال...' : 'ثبت اتصال'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
