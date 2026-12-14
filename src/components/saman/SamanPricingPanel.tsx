/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * پنل یکپارچه «تطبیق کالا، بروزرسانی قیمت و تاریخچه قیمت‌های تأییدشده»
 * تغذیه‌شده مستقیماً از اسناد دائم سامان و نگاشت کل‌های خرید مستقیم (بدون Staging قدیم)
 * با حفظ کامل `saman_entity_mappings` و `saman_price_history` برای شناسنامه کالا.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  History,
  Link2,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Unlink,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { SearchableSelect, type SearchableSelectOption } from '../SearchableSelect';
import { SamanPriceTrendPanel } from '../SamanPriceTrendPanel';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  approveSamanLedgerPricesApi,
  deleteSamanEntityMappingApi,
  fetchSamanLedgerPriceWorkspace,
  fetchSamanPriceHistory,
  rematchSamanLedgerMappingsApi,
  saveSamanEntityMappingApi,
} from '../../services/samanService';
import type {
  SamanLedgerMatchCandidate,
  SamanLedgerPriceWorkspaceResponse,
  SamanPriceHistoryRecord,
} from '../../shared/samanAccounting';

interface SamanPricingPanelProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  onOpenMappingSettings: () => void;
  onRefreshFromServer?: () => Promise<void> | void;
}

function formatRial(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${toPersianDigits(Math.round(Math.abs(value)).toLocaleString('en-US'))}`;
}

export const SamanPricingPanel: React.FC<SamanPricingPanelProps> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  onOpenMappingSettings,
  onRefreshFromServer,
}) => {
  const feedback = useErpFeedback();
  const [subView, setSubView] = useState<'matching' | 'proposals' | 'history'>('proposals');
  const [includeAllPeriods, setIncludeAllPeriods] = useState(false);
  const [loading, setLoading] = useState(false);
  const [workspace, setWorkspace] = useState<SamanLedgerPriceWorkspaceResponse | null>(null);
  const [history, setHistory] = useState<SamanPriceHistoryRecord[]>([]);

  // Matching state
  const [matchFilter, setMatchFilter] = useState<'all' | 'unmatched' | 'matched' | 'mismatched' | 'suggested'>('unmatched');
  const [matchSearch, setMatchSearch] = useState('');
  const [draftSelection, setDraftSelection] = useState<Record<string, string>>({});
  const [savingCandidateKey, setSavingCandidateKey] = useState<string | null>(null);
  const [unlinkingCandidateKey, setUnlinkingCandidateKey] = useState<string | null>(null);
  const [rematching, setRematching] = useState(false);
  const [rematchModalOpen, setRematchModalOpen] = useState(false);
  const [purgeMismatchedOnRematch, setPurgeMismatchedOnRematch] = useState(true);

  // Proposals state
  const [showAlreadyApproved, setShowAlreadyApproved] = useState(false);
  const [proposalSearch, setProposalSearch] = useState('');
  const [selectedRowKeys, setSelectedRowKeys] = useState<Record<string, boolean>>({});
  const [allowOlderPriceOverwrite, setAllowOlderPriceOverwrite] = useState(false);
  const [confirmModalOpen, setConfirmModalOpen] = useState(false);
  const [approving, setApproving] = useState(false);

  // History state
  const [historySearch, setHistorySearch] = useState('');

  const periodItems = useMemo(
    () => (db.items || []).filter((i) => !i.periodId || i.periodId === activePeriodId),
    [db.items, activePeriodId]
  );
  const periodProducts = useMemo(
    () => (db.products || []).filter((p) => !p.periodId || p.periodId === activePeriodId),
    [db.products, activePeriodId]
  );

  const erpItemOptions = useMemo<SearchableSelectOption[]>(
    () =>
      periodItems.map((it) => {
        const samanCode = it.samanAccountingCode || it.accountId || '—';
        return {
          value: `item:${it.id}`,
          label: it.name,
          subLabel: `کالا · کد حسابداری سامان/معین: ${toPersianDigits(samanCode)} · کد داخلی: ${toPersianDigits(it.code || '—')}`,
          searchText: `${it.name} ${it.samanAccountingCode || ''} ${it.accountId || ''} ${it.code || ''}`,
        };
      }),
    [periodItems]
  );

  const erpProductAndItemOptions = useMemo<SearchableSelectOption[]>(
    () => [
      ...periodItems.map((it) => {
        const samanCode = it.samanAccountingCode || it.accountId || '—';
        return {
          value: `item:${it.id}`,
          label: `${it.name} (شناسنامه کالا)`,
          subLabel: `کد حسابداری سامان/معین: ${toPersianDigits(samanCode)} · کد داخلی: ${toPersianDigits(it.code || '—')}`,
          searchText: `${it.name} ${it.samanAccountingCode || ''} ${it.accountId || ''} ${it.code || ''}`,
        };
      }),
      ...periodProducts.map((pr) => ({
        value: `product:${pr.id}`,
        label: `${pr.name} (محصول فروش)`,
        subLabel: `کد صندوق سپیدار: ${toPersianDigits(pr.accountId || '—')}`,
        searchText: `${pr.name} ${pr.accountId || ''} ${pr.code || ''}`,
      })),
    ],
    [periodItems, periodProducts]
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ws, hist] = await Promise.all([
        fetchSamanLedgerPriceWorkspace(
          { periodId: activePeriodId, includeAllPeriods },
          activeBranchId
        ),
        fetchSamanPriceHistory(
          { periodId: includeAllPeriods ? undefined : activePeriodId, limit: 2000 },
          activeBranchId
        ),
      ]);
      setWorkspace(ws);
      setHistory(hist);

      const initialDraft: Record<string, string> = {};
      for (const c of ws.candidates || []) {
        if (c.mappedErpType && c.mappedErpId) {
          initialDraft[`${c.samanKind}:${c.samanTafsiliId}`] = `${c.mappedErpType}:${c.mappedErpId}`;
        }
      }
      setDraftSelection(initialDraft);

      const initialSel: Record<string, boolean> = {};
      for (const p of ws.proposals || []) {
        if (!p.alreadyApproved && p.canAutoApproveCleanly) {
          initialSel[p.rowKey] = true;
        }
      }
      setSelectedRowKeys(initialSel);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری بخش قیمت‌گذاری و تطبیق کالا.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, includeAllPeriods, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleExecuteRematch = async () => {
    setRematching(true);
    try {
      const res = await rematchSamanLedgerMappingsApi(
        {
          periodId: activePeriodId,
          includeAllPeriods,
          purgeMismatched: purgeMismatchedOnRematch,
        },
        activeBranchId
      );
      setRematchModalOpen(false);
      const parts: string[] = [
        `${toPersianDigits(String(res.matchedCandidates))} از ${toPersianDigits(String(res.totalCandidates))} کالا تطبیق یافت`,
      ];
      if ((res.purgedCount || 0) > 0) {
        parts.push(`${toPersianDigits(String(res.purgedCount))} نگاشت مغایر/قدیمی پاکسازی شد`);
      }
      if (res.newlyPersistedCount > 0) {
        parts.push(`${toPersianDigits(String(res.newlyPersistedCount))} تطبیق جدید ثبت شد`);
      }
      if ((res.suggestedCandidates || 0) > 0) {
        parts.push(`${toPersianDigits(String(res.suggestedCandidates))} پیشنهاد نام آماده تأیید دستی`);
      }
      feedback.success(`تطبیق مجدد انجام شد: ${parts.join(' · ')}.`);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای تطبیق مجدد کالاها.');
    } finally {
      setRematching(false);
    }
  };

  const handleSaveCandidateMapping = async (
    cand: SamanLedgerMatchCandidate,
    overrideTarget?: { type: 'item' | 'product'; id: string }
  ) => {
    const key = `${cand.samanKind}:${cand.samanTafsiliId}`;
    const rawVal = overrideTarget ? `${overrideTarget.type}:${overrideTarget.id}` : draftSelection[key];
    if (!rawVal) {
      feedback.warning('ابتدا کالای معادل در ERP را انتخاب کنید.');
      return;
    }
    const [targetType, targetId] = rawVal.split(':') as ['item' | 'product', string];
    const targetObj =
      targetType === 'product'
        ? periodProducts.find((p) => p.id === targetId)
        : periodItems.find((i) => i.id === targetId);
    if (!targetObj) {
      feedback.error('کالای انتخاب‌شده یافت نشد.');
      return;
    }

    setSavingCandidateKey(key);
    try {
      const targetAccountCode =
        targetType === 'item'
          ? (targetObj as any).samanAccountingCode || targetObj.accountId || ''
          : targetObj.accountId || '';
      await saveSamanEntityMappingApi(
        {
          samanKind: cand.samanKind === 'finished_product' ? 'purchased_product' : 'raw_material',
          samanTafsiliId: cand.samanTafsiliId,
          samanCode: cand.samanTafsiliCode,
          samanName: cand.samanTafsiliName,
          erpTargetType: targetType,
          erpTargetId: targetId,
          erpTargetName: targetObj.name,
          erpAccountCode: targetAccountCode,
        },
        activeBranchId
      );
      feedback.success(`تطبیق دستی «${cand.samanTafsiliName}» با «${targetObj.name}» با موفقیت ذخیره شد.`);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تطبیق کالا.');
    } finally {
      setSavingCandidateKey(null);
    }
  };

  const handleUnlinkCandidateMapping = async (cand: SamanLedgerMatchCandidate) => {
    const key = `${cand.samanKind}:${cand.samanTafsiliId}`;
    setUnlinkingCandidateKey(key);
    try {
      await deleteSamanEntityMappingApi(
        {
          mappingId: cand.mappingId,
          samanKind: cand.samanKind === 'finished_product' ? 'purchased_product' : 'raw_material',
          samanTafsiliId: cand.samanTafsiliId,
        },
        activeBranchId
      );
      setDraftSelection((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      feedback.success(`تطبیق ذخیره‌شده «${cand.samanTafsiliName}» حذف شد.`);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در حذف تطبیق کالا.');
    } finally {
      setUnlinkingCandidateKey(null);
    }
  };

  const filteredCandidates = useMemo(() => {
    const q = matchSearch.trim().toLowerCase();
    return (workspace?.candidates || []).filter((c) => {
      if (matchFilter === 'unmatched' && c.mappedErpId) return false;
      if (matchFilter === 'matched' && !c.mappedErpId) return false;
      if (matchFilter === 'mismatched' && !(c.mappedErpId && c.codeMismatch)) return false;
      if (matchFilter === 'suggested' && !(!c.mappedErpId && c.suggestedErpId)) return false;
      if (!q) return true;
      return (
        c.samanTafsiliName.toLowerCase().includes(q) ||
        c.samanTafsiliCode.toLowerCase().includes(q) ||
        (c.mappedErpName || '').toLowerCase().includes(q) ||
        (c.mappedErpCode || '').toLowerCase().includes(q) ||
        (c.suggestedErpName || '').toLowerCase().includes(q)
      );
    });
  }, [workspace, matchFilter, matchSearch]);

  const filteredProposals = useMemo(() => {
    const q = proposalSearch.trim().toLowerCase();
    return (workspace?.proposals || []).filter((p) => {
      if (!showAlreadyApproved && p.alreadyApproved) return false;
      if (!q) return true;
      return (
        p.erpTargetName.toLowerCase().includes(q) ||
        p.sanadCode.toLowerCase().includes(q) ||
        (p.sanadRef || '').toLowerCase().includes(q) ||
        (p.counterpartyTitle || '').toLowerCase().includes(q)
      );
    });
  }, [workspace, showAlreadyApproved, proposalSearch]);

  const selectedProposalList = useMemo(
    () => (workspace?.proposals || []).filter((p) => !p.alreadyApproved && selectedRowKeys[p.rowKey]),
    [workspace, selectedRowKeys]
  );

  const handleSelectAllClean = () => {
    const next: Record<string, boolean> = {};
    for (const p of filteredProposals) {
      if (!p.alreadyApproved && p.canAutoApproveCleanly) {
        next[p.rowKey] = true;
      }
    }
    setSelectedRowKeys(next);
  };

  const handleApproveSelected = async () => {
    if (selectedProposalList.length === 0) {
      feedback.warning('حداقل یک پیشنهاد قیمت انتخاب کنید.');
      return;
    }
    setApproving(true);
    try {
      const res = await approveSamanLedgerPricesApi(
        {
          periodId: activePeriodId,
          rowKeys: selectedProposalList.map((p) => p.rowKey),
          allowOlderPriceOverwrite,
        },
        activeBranchId
      );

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

      setConfirmModalOpen(false);
      feedback.success(
        `${toPersianDigits(String(res.approvedCount))} قیمت تأیید و در تاریخچه شناسنامه کالا ثبت شد (${toPersianDigits(
          String(res.erpPricesUpdated.length)
        )} قیمت جاری ERP بروزرسانی گردید${
          res.skipped.length > 0 ? ` · ${toPersianDigits(String(res.skipped.length))} مورد رد شد` : ''
        }).`
      );
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تأیید و بروزرسانی قیمت‌ها.');
    } finally {
      setApproving(false);
    }
  };

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return history;
    return history.filter((h) =>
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
  }, [history, historySearch]);

  const summary = workspace?.summary;

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'کالاهای خریداری‌شده در سامان',
            value: toPersianDigits(String(summary?.totalCandidates ?? 0)),
            sublabel: `${toPersianDigits(String(summary?.matchedCandidates ?? 0))} تطبیق‌شده · ${toPersianDigits(String(summary?.unmatchedCandidates ?? 0))} تطبیق‌نشده`,
            tone: 'info',
          },
          {
            label: 'پیشنهادهای قیمت آماده تأیید',
            value: toPersianDigits(String(summary?.pendingProposals ?? 0)),
            tone: (summary?.pendingProposals || 0) > 0 ? 'warning' : 'success',
          },
          {
            label: 'ردیف‌های قبلاً تأییدشده',
            value: toPersianDigits(String(summary?.alreadyApprovedCount ?? 0)),
            tone: 'success',
          },
          {
            label: 'کل سوابق تاریخچه قیمت (شناسنامه کالا)',
            value: toPersianDigits(String(history.length)),
            tone: 'default',
          },
        ]}
      />

      {/* Sub-view Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSubView('proposals')}
            className={`px-3 py-2 rounded-xl text-xs font-black border flex items-center gap-1.5 cursor-pointer ${
              subView === 'proposals'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            <TrendingUp className="w-3.5 h-3.5" />
            <span>تأیید و بروزرسانی قیمت</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${subView === 'proposals' ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900'}`}>
              {toPersianDigits(String(summary?.pendingProposals ?? 0))}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubView('matching')}
            className={`px-3 py-2 rounded-xl text-xs font-black border flex items-center gap-1.5 cursor-pointer ${
              subView === 'matching'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>تطبیق کالاها با ERP</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${subView === 'matching' ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900'}`}>
              {toPersianDigits(String(summary?.unmatchedCandidates ?? 0))}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSubView('history')}
            className={`px-3 py-2 rounded-xl text-xs font-black border flex items-center gap-1.5 cursor-pointer ${
              subView === 'history'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            <span>نمودار و تاریخچه قیمت‌ها</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${subView === 'history' ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900'}`}>
              {toPersianDigits(String(history.length))}
            </span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setIncludeAllPeriods(false)}
              className={`px-2.5 py-1.5 cursor-pointer ${
                !includeAllPeriods
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              دوره فعال
            </button>
            <button
              type="button"
              onClick={() => setIncludeAllPeriods(true)}
              className={`px-2.5 py-1.5 cursor-pointer ${
                includeAllPeriods
                  ? 'bg-emerald-600 text-white'
                  : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
              }`}
            >
              همه دوره‌ها
            </button>
          </div>
          <ErpButton
            variant="primary"
            size="sm"
            onClick={() => setRematchModalOpen(true)}
            disabled={rematching || loading}
          >
            <Link2 className={`w-3.5 h-3.5 ${rematching ? 'animate-spin' : ''}`} />
            {rematching ? 'در حال تطبیق مجدد...' : 'تطبیق مجدد'}
          </ErpButton>
          <ErpButton variant="secondary" size="sm" onClick={() => void loadData()} disabled={loading || rematching}>
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی
          </ErpButton>
        </div>
      </div>

      {/* Missing Purchase Kol Mapping Setup Banner (shown on matching/proposals) */}
      {workspace?.needsMappingSetup && subView !== 'history' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-amber-300 dark:border-amber-800/70 p-6 text-center space-y-3">
          <div className="w-11 h-11 rounded-2xl bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center mx-auto">
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
            سرفصل کل‌های «خرید مستقیم» هنوز تنظیم نشده‌اند
          </h3>
          <p className="text-xs text-slate-500 max-w-lg mx-auto leading-6">
            برای استخراج خودکار کالاهای خریداری‌شده از اسناد دائم و بروزرسانی قیمت شناسنامه کالا، ابتدا سرفصل کل «خرید مستقیم — مواد اولیه» یا «خرید مستقیم — محصول نهایی» را در بخش تنظیمات نگاشت انتخاب کنید.
          </p>
          <ErpButton variant="primary" size="sm" onClick={onOpenMappingSettings}>
            <SlidersHorizontal className="w-3.5 h-3.5" />
            تنظیم سرفصل کل‌های خرید
          </ErpButton>
        </div>
      )}

      {/* ==================== SUB-VIEW 1: MATCHING ==================== */}
      {subView === 'matching' && !workspace?.needsMappingSetup && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          {(summary?.mismatchedCandidates || 0) > 0 && (
            <div className="rounded-xl border border-amber-300/80 dark:border-amber-700/60 bg-amber-50/80 dark:bg-amber-950/30 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-amber-800 dark:text-amber-200 font-bold">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {toPersianDigits(String(summary?.mismatchedCandidates || 0))} کالای تطبیق‌شده دارای{' '}
                  <strong>مغایرت کد حسابداری</strong> (تفاوت کد سامان با کد حسابداری کالای ERP) است. با زدن «تطبیق مجدد» می‌توانید موارد مغایر قبلی را پاکسازی و بازتطبیق کنید.
                </span>
              </div>
              <ErpButton variant="secondary" size="sm" onClick={() => setMatchFilter('mismatched')}>
                نمایش مغایرت‌ها
              </ErpButton>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'unmatched', label: `تطبیق‌نشده (${toPersianDigits(String(summary?.unmatchedCandidates ?? 0))})` },
                  { id: 'suggested', label: `پیشنهاد نام (${toPersianDigits(String(summary?.suggestedCandidates ?? 0))})` },
                  { id: 'mismatched', label: `مغایرت کد (${toPersianDigits(String(summary?.mismatchedCandidates ?? 0))})` },
                  { id: 'matched', label: `تطبیق‌شده (${toPersianDigits(String(summary?.matchedCandidates ?? 0))})` },
                  { id: 'all', label: `همه (${toPersianDigits(String(summary?.totalCandidates ?? 0))})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setMatchFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                    matchFilter === f.id
                      ? f.id === 'mismatched'
                        ? 'bg-amber-600 text-white border-amber-600'
                        : 'bg-slate-900 dark:bg-emerald-500/20 text-white dark:text-emerald-200 border-slate-900 dark:border-emerald-500/40'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
              <div className="relative flex-1 sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={matchSearch}
                  onChange={(e) => setMatchSearch(e.target.value)}
                  placeholder="جستجو در نام یا کد حسابداری..."
                  className="w-full pr-9 pl-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <ErpButton
                variant="primary"
                size="sm"
                onClick={() => setRematchModalOpen(true)}
                disabled={rematching || loading}
              >
                <Link2 className={`w-3.5 h-3.5 ${rematching ? 'animate-spin' : ''}`} />
                تطبیق مجدد با ERP
              </ErpButton>
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-3 text-right font-black">کالای سامان (کد حسابداری سامان)</th>
                  <th className="py-2.5 px-3 text-right font-black">وضعیت و کد ERP</th>
                  <th className="py-2.5 px-3 text-center font-black">گردش / آخرین فی</th>
                  <th className="py-2.5 px-3 text-right font-black min-w-[290px]">معادل در شناسنامه کالای ERP</th>
                  <th className="py-2.5 px-3 text-center font-black">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredCandidates.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-10 text-center text-slate-400">
                      موردی با این فیلتر یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredCandidates.map((cand) => {
                    const key = `${cand.samanKind}:${cand.samanTafsiliId}`;
                    const options =
                      cand.samanKind === 'finished_product' ? erpProductAndItemOptions : erpItemOptions;
                    const erpCodeDisplay =
                      cand.mappedErpSamanCode || cand.mappedErpAccountId || cand.mappedErpCode || null;

                    const sourceBadge = (() => {
                      if (!cand.mappedErpId) {
                        return cand.suggestedErpId ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                            <Sparkles className="w-3 h-3" />
                            پیشنهاد نام (تأییدنشده)
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-500 border border-slate-200 dark:border-slate-700">
                            تطبیق‌نشده
                          </span>
                        );
                      }
                      if (cand.codeMismatch) {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                            <AlertTriangle className="w-3 h-3" />
                            {cand.matchSource === 'manual_mapping' ? 'مغایرت کد / استثنای دستی' : 'مغایرت کد حسابداری'}
                          </span>
                        );
                      }
                      if (cand.matchSource === 'external_account_mapping') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                            <CheckCircle2 className="w-3 h-3" />
                            نگاشت کدینگ سامان به ERP
                          </span>
                        );
                      }
                      if (cand.matchSource === 'manual_mapping') {
                        return (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                            <CheckCircle2 className="w-3 h-3" />
                            تأیید دستی (هم‌کد)
                          </span>
                        );
                      }
                      return (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                          <CheckCircle2 className="w-3 h-3" />
                          {cand.matchSource === 'auto_saman_code'
                            ? 'تطبیق دقیق کد سامان'
                            : 'هم‌کد با معین کالا'}
                        </span>
                      );
                    })();

                    return (
                      <tr
                        key={key}
                        className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${
                          cand.codeMismatch ? 'bg-amber-50/40 dark:bg-amber-950/15' : ''
                        }`}
                      >
                        <td className="py-2.5 px-3">
                          <div className="font-bold text-slate-900 dark:text-slate-100">
                            {cand.samanTafsiliName}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] font-mono text-slate-500">
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                              کد سامان: {toPersianDigits(cand.samanTafsiliCode)}
                            </span>
                            <span>کل {toPersianDigits(cand.kolCode || '—')}</span>
                            <span className="text-slate-400">·</span>
                            <span>{cand.samanKind === 'finished_product' ? 'محصول نهایی' : 'ماده اولیه'}</span>
                          </div>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <div className="space-y-1">
                            <div>{sourceBadge}</div>
                            {cand.mappedErpId && (
                              <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                {cand.mappedErpType === 'product' ? 'کد سپیدار محصول: ' : 'کد معین/سامان کالا: '}
                                <span
                                  className={
                                    cand.codeMismatch
                                      ? 'font-black text-amber-700 dark:text-amber-300'
                                      : 'font-bold text-slate-700 dark:text-slate-200'
                                  }
                                >
                                  {toPersianDigits(erpCodeDisplay || 'ندارد')}
                                </span>
                              </div>
                            )}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono tabular-nums whitespace-nowrap">
                          <div className="font-bold text-slate-800 dark:text-slate-200">
                            {formatRial(cand.lastUnitPriceRial)} ریال
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {toPersianDigits(String(cand.rowCount))} ردیف · {cand.lastDateJalali ? toPersianDigits(cand.lastDateJalali) : '—'}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 space-y-1.5">
                          <SearchableSelect
                            options={options}
                            value={draftSelection[key] || ''}
                            onChange={(val) => setDraftSelection((prev) => ({ ...prev, [key]: val }))}
                            placeholder="انتخاب کالای معادل در ERP..."
                          />
                          {!cand.mappedErpId && cand.suggestedErpId && cand.suggestedErpType && (
                            <div className="rounded-lg border border-indigo-200 dark:border-indigo-800/70 bg-indigo-50/70 dark:bg-indigo-950/30 px-2.5 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                              <div className="text-indigo-800 dark:text-indigo-200">
                                <span className="font-bold">پیشنهاد: {cand.suggestedErpName}</span>
                                <span className="text-[10px] text-indigo-600 dark:text-indigo-300 block">
                                  {cand.suggestedReason}
                                  {cand.suggestedErpCode
                                    ? ` · کد کالا: ${toPersianDigits(cand.suggestedErpCode)}`
                                    : ''}
                                </span>
                              </div>
                              <ErpButton
                                variant="primary"
                                size="sm"
                                disabled={savingCandidateKey === key}
                                onClick={() =>
                                  void handleSaveCandidateMapping(cand, {
                                    type: cand.suggestedErpType!,
                                    id: cand.suggestedErpId!,
                                  })
                                }
                              >
                                تأیید پیشنهاد
                              </ErpButton>
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <ErpButton
                              variant={cand.mappedErpId ? 'secondary' : 'primary'}
                              size="sm"
                              icon={<Save className="w-3 h-3" />}
                              disabled={!draftSelection[key] || savingCandidateKey === key}
                              onClick={() => void handleSaveCandidateMapping(cand)}
                            >
                              {cand.mappedErpId ? 'بروزرسانی' : 'ذخیره'}
                            </ErpButton>
                            {cand.mappingId && (
                              <ErpButton
                                variant="secondary"
                                size="sm"
                                title="حذف نگاشت ذخیره‌شده"
                                disabled={unlinkingCandidateKey === key}
                                onClick={() => void handleUnlinkCandidateMapping(cand)}
                              >
                                <Unlink className="w-3 h-3 text-rose-500" />
                              </ErpButton>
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

      {/* ==================== SUB-VIEW 2: PRICE PROPOSALS ==================== */}
      {subView === 'proposals' && !workspace?.needsMappingSetup && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-64">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={proposalSearch}
                  onChange={(e) => setProposalSearch(e.target.value)}
                  placeholder="جستجو کالا، سند، طرف مقابل..."
                  className="w-full pr-9 pl-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showAlreadyApproved}
                  onChange={(e) => setShowAlreadyApproved(e.target.checked)}
                  className="h-3.5 w-3.5 rounded"
                />
                <span>نمایش تأییدشده‌های قبلی</span>
              </label>
              <label className="flex items-center gap-1.5 text-[11px] font-bold text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={allowOlderPriceOverwrite}
                  onChange={(e) => setAllowOlderPriceOverwrite(e.target.checked)}
                  className="h-3.5 w-3.5 rounded"
                />
                <span>مجاز به بازنویسی قیمت قدیمی‌تر</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <ErpButton variant="secondary" size="sm" onClick={handleSelectAllClean}>
                انتخاب همه ردیف‌های سالم
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                disabled={selectedProposalList.length === 0}
                onClick={() => setConfirmModalOpen(true)}
              >
                تأیید و بروزرسانی ({toPersianDigits(String(selectedProposalList.length))})
              </ErpButton>
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2.5 px-2.5 text-center font-black">انتخاب</th>
                  <th className="py-2.5 px-3 text-right font-black">کالا در ERP</th>
                  <th className="py-2.5 px-3 text-right font-black">تاریخ / سند</th>
                  <th className="py-2.5 px-3 text-right font-black">طرف مقابل</th>
                  <th className="py-2.5 px-3 text-center font-black">مقدار</th>
                  <th className="py-2.5 px-3 text-left font-black">قیمت فعلی ERP</th>
                  <th className="py-2.5 px-3 text-left font-black">قیمت جدید سامان</th>
                  <th className="py-2.5 px-3 text-left font-black">تغییر</th>
                  <th className="py-2.5 px-3 text-right font-black">وضعیت / هشدار</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredProposals.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      پیشنهاد قیمت در انتظار تأیید یافت نشد. در صورت وجود کالاهای تطبیق‌نشده، ابتدا از بخش «تطبیق کالاها با ERP» آن‌ها را متصل کنید.
                    </td>
                  </tr>
                ) : (
                  filteredProposals.map((p) => (
                    <tr key={p.rowKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-2.5 text-center">
                        <input
                          type="checkbox"
                          disabled={p.alreadyApproved}
                          checked={Boolean(selectedRowKeys[p.rowKey])}
                          onChange={(e) =>
                            setSelectedRowKeys((prev) => ({ ...prev, [p.rowKey]: e.target.checked }))
                          }
                          className="h-4 w-4 rounded cursor-pointer disabled:opacity-40"
                        />
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-900 dark:text-slate-100">{p.erpTargetName}</div>
                        <div className="text-[10px] font-mono text-slate-500">
                          کد: {toPersianDigits(p.erpAccountId || '—')} · {p.erpTargetType === 'product' ? 'محصول' : 'ماده اولیه'}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono whitespace-nowrap">
                        <div>{p.jalaliDate ? toPersianDigits(p.jalaliDate) : '—'}</div>
                        <div className="text-[10px] text-slate-500">
                          سند {toPersianDigits(p.sanadCode)} {p.sanadRef ? `(${toPersianDigits(p.sanadRef)})` : ''}
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-bold text-slate-800 dark:text-slate-200">{p.counterpartyTitle || '—'}</div>
                        {p.counterpartyCode && (
                          <div className="text-[10px] font-mono text-slate-500">{toPersianDigits(p.counterpartyCode)}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center font-mono tabular-nums">
                        {toPersianDigits(String(p.quantity))}
                        {p.unitRaw ? <span className="text-[10px] text-slate-400 mr-1">({toPersianDigits(p.unitRaw)})</span> : null}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums text-slate-600 dark:text-slate-300">
                        {formatRial(p.currentErpPriceRial)}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-300">
                        {formatRial(p.proposedPriceRial)}
                      </td>
                      <td className="py-2.5 px-3 text-left font-mono tabular-nums whitespace-nowrap">
                        <span className={p.diffRial > 0 ? 'text-rose-600 font-bold' : p.diffRial < 0 ? 'text-emerald-600 font-bold' : 'text-slate-400'}>
                          {p.diffRial > 0 ? '+' : ''}
                          {formatRial(p.diffRial)}
                          {p.diffPercent !== null ? ` (${toPersianDigits(String(p.diffPercent))}%)` : ''}
                        </span>
                      </td>
                      <td className="py-2.5 px-3">
                        {p.alreadyApproved ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                            <CheckCircle2 className="w-3 h-3" />
                            قبلاً تأییدشده
                          </span>
                        ) : p.warnings.length > 0 ? (
                          <div className="space-y-0.5">
                            {p.warnings.map((w, i) => (
                              <div key={i} className="text-[10px] text-amber-700 dark:text-amber-300 flex items-start gap-1">
                                <AlertTriangle className="w-3 h-3 shrink-0 mt-0.5" />
                                <span>{w}</span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">
                            آماده بروزرسانی
                          </span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== SUB-VIEW 3: PRICE HISTORY & TREND ==================== */}
      {subView === 'history' && (
        <div className="space-y-4">
          <SamanPriceTrendPanel history={history} />

          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                فهرست تاریخچه قیمت‌های تأییدشده ({toPersianDigits(String(filteredHistory.length))})
              </h3>
              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={historySearch}
                  onChange={(e) => setHistorySearch(e.target.value)}
                  placeholder="جستجو کالا، سند، تأمین‌کننده، تاریخ..."
                  className="w-full pr-9 pl-3 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
              </div>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 text-right font-black">تاریخ خرید</th>
                    <th className="py-2.5 px-3 text-right font-black">کالا در ERP</th>
                    <th className="py-2.5 px-3 text-right font-black">سند / مرجع</th>
                    <th className="py-2.5 px-3 text-right font-black">طرف مقابل</th>
                    <th className="py-2.5 px-3 text-center font-black">مقدار</th>
                    <th className="py-2.5 px-3 text-left font-black">فی تأییدشده (ریال)</th>
                    <th className="py-2.5 px-3 text-left font-black">مبلغ کل (ریال)</th>
                    <th className="py-2.5 px-3 text-right font-black">تأییدکننده</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredHistory.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-slate-400">
                        هنوز سابقه قیمت تأییدشده‌ای ثبت نشده است.
                      </td>
                    </tr>
                  ) : (
                    filteredHistory.slice(0, 300).map((h) => (
                      <tr key={h.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-2 px-3 font-mono whitespace-nowrap">
                          {h.purchaseDateJalali ? toPersianDigits(h.purchaseDateJalali) : '—'}
                        </td>
                        <td className="py-2 px-3 font-bold text-slate-900 dark:text-slate-100">
                          {h.erpTargetName || h.erpTargetId}
                        </td>
                        <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">
                          {toPersianDigits(h.sanadCode)} {h.sanadRef ? `(${toPersianDigits(h.sanadRef)})` : ''}
                        </td>
                        <td className="py-2 px-3 text-slate-700 dark:text-slate-300">
                          {h.supplierName || '—'}
                        </td>
                        <td className="py-2 px-3 text-center font-mono tabular-nums">
                          {toPersianDigits(String(h.quantity))}
                        </td>
                        <td className="py-2 px-3 text-left font-mono tabular-nums font-black text-emerald-700 dark:text-emerald-300">
                          {formatRial(h.unitPriceRial)}
                        </td>
                        <td className="py-2 px-3 text-left font-mono tabular-nums">
                          {formatRial(h.amountRial)}
                        </td>
                        <td className="py-2 px-3 text-slate-500">
                          {h.approvedBy}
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

      {/* Confirm Approve Modal */}
      <UnifiedModal
        open={confirmModalOpen}
        onClose={() => !approving && setConfirmModalOpen(false)}
        title="تأیید نهایی و بروزرسانی قیمت در شناسنامه کالا"
        subtitle={`${toPersianDigits(String(selectedProposalList.length))} ردیف انتخاب‌شده`}
        icon={<CheckCircle2 className="w-5 h-5" />}
        onSave={handleApproveSelected}
        saveLabel={approving ? 'در حال ثبت...' : 'تأیید قطعی و بروزرسانی'}
        saveDisabled={approving}
      >
        <div className="space-y-3 text-xs">
          <p className="text-slate-600 dark:text-slate-300 leading-6">
            قیمت‌های انتخاب‌شده در جدول تاریخچه قیمت خرید (شناسنامه کالا) ثبت و قیمت جاری کالا/محصول مربوطه در ERP بروزرسانی می‌شود:
          </p>
          <div className="max-h-60 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl">
            {selectedProposalList.map((p) => (
              <div key={p.rowKey} className="p-2.5 flex items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-slate-900 dark:text-slate-100">{p.erpTargetName}</div>
                  <div className="text-[10px] text-slate-500 font-mono">
                    سند {toPersianDigits(p.sanadCode)} · {p.jalaliDate ? toPersianDigits(p.jalaliDate) : '—'}
                  </div>
                </div>
                <div className="text-left font-mono tabular-nums">
                  <div className="text-[10px] text-slate-400 line-through">{formatRial(p.currentErpPriceRial)}</div>
                  <div className="font-black text-emerald-600 dark:text-emerald-400">
                    {formatRial(p.proposedPriceRial)} ریال
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </UnifiedModal>

      {/* Confirm Rematch Modal */}
      <UnifiedModal
        open={rematchModalOpen}
        onClose={() => !rematching && setRematchModalOpen(false)}
        title="تطبیق مجدد کالاهای سامان با شناسنامه کالای ERP"
        subtitle="بر اساس کد حسابداری سامان و نگاشت کدینگ تأییدشده"
        icon={<Link2 className="w-5 h-5" />}
        onSave={() => void handleExecuteRematch()}
        saveLabel={rematching ? 'در حال اجرا...' : 'اجرای تطبیق مجدد'}
        saveDisabled={rematching}
      >
        <div className="space-y-3 text-xs text-slate-600 dark:text-slate-300 leading-6">
          <p>
            در تطبیق مجدد، کالاهای خریداری‌شده در سامان <strong>صرفاً با کد حسابداری سامان (کد معین کالا در ERP)</strong> و جدول{' '}
            <strong>نگاشت کدینگ سامان به ERP</strong> تطبیق داده می‌شوند (کد داخلی کالا، کد صندوق سپیدار محصولات و تشابه نام خودکار دخالت داده نمی‌شوند).
          </p>
          <label className="flex items-start gap-2.5 p-3 rounded-xl border border-amber-300/70 dark:border-amber-700/60 bg-amber-50/70 dark:bg-amber-950/25 cursor-pointer">
            <input
              type="checkbox"
              checked={purgeMismatchedOnRematch}
              onChange={(e) => setPurgeMismatchedOnRematch(e.target.checked)}
              className="mt-1 h-4 w-4 rounded cursor-pointer"
            />
            <div>
              <div className="font-black text-amber-900 dark:text-amber-200">
                پاکسازی نگاشت‌های قبلیِ دارای مغایرت کد و بازتطبیق مجدد
                {(summary?.mismatchedCandidates || 0) > 0
                  ? ` (${toPersianDigits(String(summary?.mismatchedCandidates || 0))} مورد مغایر)`
                  : ''}
              </div>
              <div className="text-[11px] text-amber-700 dark:text-amber-300 mt-0.5">
                نگاشت‌های اشتباه قدیمی که کد حسابداری متفاوتی داشته‌اند حذف و مجدداً بررسی می‌شوند؛ اما استثناهای دستی که از این پس به‌صورت صریح ذخیره کنید حفظ خواهند شد.
              </div>
            </div>
          </label>
        </div>
      </UnifiedModal>
    </div>
  );
};

export default SamanPricingPanel;
