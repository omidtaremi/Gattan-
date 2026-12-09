/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * گزارش درختی سرفصل‌های حسابداری سامان (فقط حساب‌های دارای کد تفصیلی):
 * کل (kol) ← معین (moin) ← تفصیلی (tafsili)
 * همراه با نگاشت هر «کل سامان» به «گروه حساب ERP» و انتقال تأییدشده به کدینگ ERP.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Download,
  FolderTree,
  RefreshCw,
  Save,
  Search,
} from 'lucide-react';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSamanAccountTree,
  fetchSamanKolGroupMappings,
  saveSamanKolGroupMappingApi,
  transferSamanKolToErpCoaApi,
} from '../../services/samanService';
import { fetchAccounts } from '../../services/accountingService';
import type { AccAccount } from '../../shared/accounting';
import type {
  SamanAccountTreeKolNode,
  SamanAccountTreeReportResponse,
  SamanKolGroupMapping,
  SamanKolTransferPreview,
} from '../../shared/samanAccounting';

interface SamanAccountTreePanelProps {
  activeBranchId: string;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number | null | undefined>>) {
  const esc = (v: string | number | null | undefined) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))];
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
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

export const SamanAccountTreePanel: React.FC<SamanAccountTreePanelProps> = ({ activeBranchId }) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<SamanAccountTreeReportResponse | null>(null);
  const [erpGroups, setErpGroups] = useState<AccAccount[]>([]);
  const [mappings, setMappings] = useState<SamanKolGroupMapping[]>([]);
  const [draftGroupByKol, setDraftGroupByKol] = useState<Record<string, string>>({});
  const [savingKol, setSavingKol] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [openKols, setOpenKols] = useState<Record<string, boolean>>({});
  const [openMoins, setOpenMoins] = useState<Record<string, boolean>>({});

  // Preview & Confirm Transfer Modal
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferPreview, setTransferPreview] = useState<SamanKolTransferPreview | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [treeRes, accRes, mapRes] = await Promise.all([
        fetchSamanAccountTree(activeBranchId),
        fetchAccounts(activeBranchId).catch(() => [] as AccAccount[]),
        fetchSamanKolGroupMappings(activeBranchId).catch(() => [] as SamanKolGroupMapping[]),
      ]);
      setData(treeRes);
      const accountsList = Array.isArray(accRes) ? accRes : accRes.accounts || [];
      setErpGroups(accountsList.filter((a) => a.level === 1 && a.isActive));
      setMappings(mapRes);
      const nextDraft: Record<string, string> = {};
      for (const m of mapRes) {
        nextDraft[m.samanKolCode] = m.erpGroupAccountId;
      }
      setDraftGroupByKol(nextDraft);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت گزارش درختی سرفصل‌های سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const mappingByKol = useMemo(() => {
    const map = new Map<string, SamanKolGroupMapping>();
    for (const m of mappings) map.set(m.samanKolCode, m);
    return map;
  }, [mappings]);

  const filteredKols = useMemo<SamanAccountTreeKolNode[]>(() => {
    const all = data?.kols || [];
    const q = search.trim().toLowerCase();
    if (!q) return all;

    const result: SamanAccountTreeKolNode[] = [];
    for (const kol of all) {
      const kolMatch =
        kol.kolCode.toLowerCase().includes(q) || kol.title.toLowerCase().includes(q);
      if (kolMatch) {
        result.push(kol);
        continue;
      }
      const matchedMoins = [];
      for (const moin of kol.moins) {
        const moinMatch =
          moin.moinCode.toLowerCase().includes(q) || moin.title.toLowerCase().includes(q);
        if (moinMatch) {
          matchedMoins.push(moin);
          continue;
        }
        const matchedTafs = moin.tafsilis.filter(
          (t) =>
            t.tafsiliId.toLowerCase().includes(q) ||
            (t.tafsiliCode || '').toLowerCase().includes(q) ||
            t.title.toLowerCase().includes(q)
        );
        if (matchedTafs.length > 0) {
          matchedMoins.push({ ...moin, tafsilis: matchedTafs });
        }
      }
      if (matchedMoins.length > 0) {
        result.push({
          ...kol,
          moins: matchedMoins,
          tafsiliCount: matchedMoins.reduce((acc, m) => acc + m.tafsilis.length, 0),
        });
      }
    }
    return result;
  }, [data, search]);

  const expandAll = () => {
    const kMap: Record<string, boolean> = {};
    const mMap: Record<string, boolean> = {};
    for (const k of filteredKols) {
      kMap[k.kolCode] = true;
      for (const m of k.moins) {
        mMap[`${k.kolCode}:${m.moinCode}`] = true;
      }
    }
    setOpenKols(kMap);
    setOpenMoins(mMap);
  };

  const collapseAll = () => {
    setOpenKols({});
    setOpenMoins({});
  };

  const handleSaveMapping = async (kol: SamanAccountTreeKolNode) => {
    const groupId = draftGroupByKol[kol.kolCode] || '';
    if (!groupId) {
      feedback.warning('ابتدا یک گروه حساب ERP انتخاب کنید.');
      return;
    }
    setSavingKol(kol.kolCode);
    try {
      const saved = await saveSamanKolGroupMappingApi(
        {
          samanKolCode: kol.kolCode,
          samanKolTitle: kol.title,
          erpGroupAccountId: groupId,
        },
        activeBranchId
      );
      setMappings((prev) => {
        const rest = prev.filter((m) => m.samanKolCode !== saved.samanKolCode);
        return [...rest, saved];
      });
      feedback.success(`نگاشت کل ${toPersianDigits(kol.kolCode)} به گروه «${saved.erpGroupTitle || ''}» ذخیره شد.`);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره نگاشت.');
    } finally {
      setSavingKol(null);
    }
  };

  const handlePreviewTransfer = async (kol: SamanAccountTreeKolNode) => {
    const selectedGroupId = draftGroupByKol[kol.kolCode] || '';
    const existingMap = mappingByKol.get(kol.kolCode);
    setTransferBusy(true);
    try {
      // Save unsaved draft mapping first if user picked a group in the dropdown
      if (selectedGroupId && (!existingMap || existingMap.erpGroupAccountId !== selectedGroupId)) {
        const saved = await saveSamanKolGroupMappingApi(
          {
            samanKolCode: kol.kolCode,
            samanKolTitle: kol.title,
            erpGroupAccountId: selectedGroupId,
          },
          activeBranchId
        );
        setMappings((prev) => [...prev.filter((m) => m.samanKolCode !== saved.samanKolCode), saved]);
      }
      const res = await transferSamanKolToErpCoaApi(
        { samanKolCode: kol.kolCode, dryRun: true, confirm: false },
        activeBranchId
      );
      setTransferPreview(res.preview);
      setTransferModalOpen(true);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در آماده‌سازی پیش‌نمایش انتقال.');
    } finally {
      setTransferBusy(false);
    }
  };

  const handleConfirmTransfer = async () => {
    if (!transferPreview) return;
    setTransferBusy(true);
    try {
      const res = await transferSamanKolToErpCoaApi(
        { samanKolCode: transferPreview.samanKolCode, dryRun: false, confirm: true },
        activeBranchId
      );
      feedback.success(
        `انتقال کل ${toPersianDigits(res.preview.samanKolCode)} انجام شد: ${toPersianDigits(
          String(res.preview.counts.newAccounts)
        )} حساب و ${toPersianDigits(String(res.preview.counts.newSubledgers))} تفصیلی جدید به کدینگ ERP اضافه شد.`
      );
      setTransferModalOpen(false);
      setTransferPreview(null);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در انتقال به کدینگ ERP.');
    } finally {
      setTransferBusy(false);
    }
  };

  const handleExportCsv = () => {
    if (filteredKols.length === 0) {
      feedback.warning('داده‌ای برای خروجی وجود ندارد.');
      return;
    }
    const rows: Array<Array<string | number | null | undefined>> = [];
    for (const k of filteredKols) {
      const mInfo = mappingByKol.get(k.kolCode);
      for (const m of k.moins) {
        for (const t of m.tafsilis) {
          rows.push([
            t.goroohCode || m.goroohCode || k.goroohCode || '',
            k.kolCode,
            k.title,
            mInfo ? `${mInfo.erpGroupCode || ''} - ${mInfo.erpGroupTitle || ''}` : '',
            m.moinCode,
            m.title,
            t.tafsiliId,
            t.tafsiliCode || '',
            t.title,
          ]);
        }
      }
    }
    downloadCsv(
      `saman-account-tree-${activeBranchId}.csv`,
      ['گروه سامان', 'کد کل', 'عنوان کل', 'گروه مقصد ERP', 'کد معین', 'عنوان معین', 'شناسه تفصیلی', 'کد تفصیلی', 'عنوان تفصیلی'],
      rows
    );
  };

  const isSearching = search.trim().length > 0;
  const mappedCount = mappings.length;
  const transferredCount = mappings.filter((m) => m.transferStatus === 'transferred').length;

  return (
    <div className="space-y-4">
      <KpiStrip
        items={[
          {
            label: 'حساب‌های کل دارای تفصیلی',
            value: toPersianDigits(String(data?.counts.kolCount ?? 0)),
            tone: 'info',
          },
          {
            label: 'حساب‌های معین دارای تفصیلی',
            value: toPersianDigits(String(data?.counts.moinCount ?? 0)),
            tone: 'success',
          },
          {
            label: 'حساب‌های تفصیلی معتبر',
            value: toPersianDigits(String(data?.counts.tafsiliCount ?? 0)),
            tone: 'default',
          },
          {
            label: 'نگاشت / منتقل‌شده به ERP',
            value: `${toPersianDigits(String(mappedCount))} / ${toPersianDigits(String(transferredCount))}`,
            sublabel: erpGroups.length === 0 ? 'ابتدا گروه حساب در کدینگ ERP بسازید' : 'انتقال فقط با تأیید صریح کاربر',
            tone: transferredCount > 0 ? 'success' : 'warning',
          },
        ]}
      />

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <FolderTree className="w-4 h-4 text-emerald-600" />
            <div>
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                گزارش درختی سرفصل‌های سامان (فقط حساب‌های دارای کد تفصیلی)
              </h3>
              <p className="text-[11px] text-slate-500">
                حساب‌های بدون کد تفصیلی از این درخت حذف شده‌اند · می‌توانید هر کل سامان را به یک گروه حساب در کدینگ ERP نگاشت و پس از پیش‌نمایش منتقل کنید.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ErpButton variant="secondary" size="sm" onClick={expandAll}>
              باز کردن همه
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={collapseAll}>
              بستن همه
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={handleExportCsv}>
              <Download className="w-3.5 h-3.5" />
              خروجی CSV
            </ErpButton>
            <ErpButton variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              بروزرسانی
            </ErpButton>
          </div>
        </div>

        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جستجو در کد یا عنوان کل، معین یا تفصیلی..."
            className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
          />
        </div>

        {data?.diagnostics?.hintFa && (
          <div className="p-3 rounded-xl bg-amber-50/90 dark:bg-amber-950/30 border border-amber-300/60 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 space-y-1">
            <div className="font-bold">{data.diagnostics.hintFa}</div>
            <div className="text-[11px] opacity-85 font-mono">
              آمار جداول خام دریافت‌شده از سرویس ویندوزی: کل = {toPersianDigits(String(data.diagnostics.rawKolCount))} · معین ={' '}
              {toPersianDigits(String(data.diagnostics.rawMoinCount))} · تفصیلی کل ={' '}
              {toPersianDigits(String(data.diagnostics.rawTafsiliTotal))} (دارای کد:{' '}
              {toPersianDigits(String(data.diagnostics.rawTafsiliWithCode))} / بدون کد:{' '}
              {toPersianDigits(String(data.diagnostics.rawTafsiliMissingCode))})
            </div>
          </div>
        )}
      </div>

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
        {loading && filteredKols.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400">در حال بارگذاری درخت سرفصل‌ها...</div>
        ) : filteredKols.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-400 space-y-1.5">
            <div>
              حساب دارای کد تفصیلی یافت نشد. پس از اجرای همگام‌سازی جداول کل/معین/تفصیلی از عامل ویندوزی سامان، درخت حساب‌ها اینجا نمایش داده می‌شود.
            </div>
            {data?.diagnostics && (
              <div className="text-[11px] text-slate-500 font-mono">
                کل خام: {toPersianDigits(String(data.diagnostics.rawKolCount))} · معین خام:{' '}
                {toPersianDigits(String(data.diagnostics.rawMoinCount))} · تفصیلی خام:{' '}
                {toPersianDigits(String(data.diagnostics.rawTafsiliTotal))} (دارای کد:{' '}
                {toPersianDigits(String(data.diagnostics.rawTafsiliWithCode))})
              </div>
            )}
          </div>
        ) : (
          filteredKols.map((kol) => {
            const kolExpanded = isSearching || Boolean(openKols[kol.kolCode]);
            const existingMap = mappingByKol.get(kol.kolCode);
            const selectedGroupId = draftGroupByKol[kol.kolCode] ?? existingMap?.erpGroupAccountId ?? '';
            const isTransferred = existingMap?.transferStatus === 'transferred';

            return (
              <div
                key={kol.kolCode}
                className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
              >
                {/* Level 1: Kol Header + ERP Group Mapping Controls */}
                <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => setOpenKols((prev) => ({ ...prev, [kol.kolCode]: !prev[kol.kolCode] }))}
                    className="flex items-center gap-2 min-w-0 text-right cursor-pointer"
                  >
                    {kolExpanded ? (
                      <ChevronDown className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                    )}
                    <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-black bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                      کل {toPersianDigits(kol.kolCode)}
                    </span>
                    <span className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                      {kol.title}
                    </span>
                    <span className="text-[11px] text-slate-500 shrink-0">
                      ({toPersianDigits(String(kol.moins.length))} معین · {toPersianDigits(String(kol.tafsiliCount))} تفصیلی)
                    </span>
                    {isTransferred && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        <CheckCircle2 className="w-3 h-3" />
                        منتقل‌شده
                      </span>
                    )}
                  </button>

                  <div className="flex flex-wrap items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                    <select
                      value={selectedGroupId}
                      onChange={(e) =>
                        setDraftGroupByKol((prev) => ({ ...prev, [kol.kolCode]: e.target.value }))
                      }
                      disabled={erpGroups.length === 0}
                      className="px-2.5 py-1.5 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-100 max-w-[220px]"
                    >
                      <option value="">
                        {erpGroups.length === 0 ? '-- گروه حسابی در ERP وجود ندارد --' : '-- انتخاب گروه حساب ERP --'}
                      </option>
                      {erpGroups.map((g) => (
                        <option key={g.id} value={g.id}>
                          {toPersianDigits(g.code)} — {g.title}
                        </option>
                      ))}
                    </select>
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={!selectedGroupId || savingKol === kol.kolCode}
                      onClick={() => void handleSaveMapping(kol)}
                    >
                      <Save className="w-3 h-3" />
                      ذخیره نگاشت
                    </ErpButton>
                    <ErpButton
                      variant="primary"
                      size="sm"
                      disabled={!selectedGroupId || transferBusy}
                      onClick={() => void handlePreviewTransfer(kol)}
                    >
                      <ArrowLeftRight className="w-3 h-3" />
                      پیش‌نمایش و انتقال به ERP
                    </ErpButton>
                  </div>
                </div>

                {/* Level 2: Moin */}
                {kolExpanded && (
                  <div className="p-2 pr-6 space-y-1.5 bg-white dark:bg-slate-900">
                    {kol.moins.map((moin) => {
                      const mKey = `${kol.kolCode}:${moin.moinCode}`;
                      const moinExpanded = isSearching || Boolean(openMoins[mKey]);
                      return (
                        <div
                          key={mKey}
                          className="rounded-lg border border-slate-200/80 dark:border-slate-800 overflow-hidden"
                        >
                          <button
                            type="button"
                            onClick={() => setOpenMoins((prev) => ({ ...prev, [mKey]: !prev[mKey] }))}
                            className="w-full px-3 py-2 bg-sky-50/40 dark:bg-sky-950/20 hover:bg-sky-50 dark:hover:bg-sky-950/40 flex items-center justify-between gap-2 text-right transition-colors cursor-pointer"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {moinExpanded ? (
                                <ChevronDown className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                              ) : (
                                <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              )}
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                                معین {toPersianDigits(moin.moinCode)}
                              </span>
                              <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                                {moin.title}
                              </span>
                            </div>
                            <span className="text-[10px] text-slate-500 shrink-0">
                              {toPersianDigits(String(moin.tafsilis.length))} تفصیلی
                            </span>
                          </button>

                          {/* Level 3: Tafsili */}
                          {moinExpanded && (
                            <div className="divide-y divide-slate-100 dark:divide-slate-800/80 pr-5 bg-white dark:bg-slate-950/50">
                              {moin.tafsilis.map((taf) => (
                                <div
                                  key={taf.tafsiliId}
                                  className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                                >
                                  <div className="flex items-center gap-2 min-w-0">
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                      تفصیلی {toPersianDigits(taf.tafsiliCode || taf.tafsiliId)}
                                    </span>
                                    <span className="text-slate-800 dark:text-slate-200 truncate">{taf.title}</span>
                                  </div>
                                  <span className="text-[10px] font-mono text-slate-400 shrink-0">
                                    id: {toPersianDigits(taf.tafsiliId)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Transfer Preview & Explicit Confirmation Modal */}
      <UnifiedModal
        open={transferModalOpen}
        onClose={() => !transferBusy && setTransferModalOpen(false)}
        title="پیش‌نمایش و تأیید انتقال سرفصل‌های سامان به کدینگ ERP"
        subtitle={
          transferPreview
            ? `کل سامان ${toPersianDigits(transferPreview.samanKolCode)} (${transferPreview.samanKolTitle}) ← گروه ERP ${toPersianDigits(transferPreview.erpGroupCode)} (${transferPreview.erpGroupTitle})`
            : ''
        }
        icon={<ArrowLeftRight className="w-5 h-5" />}
        maxWidthClass="max-w-3xl"
      >
        {transferPreview && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60">
                <div className="text-[10px] text-slate-500">حساب جدید (کل/معین)</div>
                <div className="font-black text-sm text-emerald-700 dark:text-emerald-300">
                  {toPersianDigits(String(transferPreview.counts.newAccounts))}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">حساب از پیش موجود</div>
                <div className="font-black text-sm text-slate-700 dark:text-slate-200">
                  {toPersianDigits(String(transferPreview.counts.existingAccounts))}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-sky-50 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800/60">
                <div className="text-[10px] text-slate-500">تفصیلی جدید</div>
                <div className="font-black text-sm text-sky-700 dark:text-sky-300">
                  {toPersianDigits(String(transferPreview.counts.newSubledgers))}
                </div>
              </div>
              <div className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                <div className="text-[10px] text-slate-500">تفصیلی از پیش موجود</div>
                <div className="font-black text-sm text-slate-700 dark:text-slate-200">
                  {toPersianDigits(String(transferPreview.counts.existingSubledgers))}
                </div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 space-y-2 max-h-[45vh] overflow-y-auto">
              <div className="font-black text-slate-800 dark:text-slate-100">
                حساب کل مقصد: <span className="font-mono text-indigo-600">{toPersianDigits(transferPreview.kolAccount.code)}</span> — {transferPreview.kolAccount.title}{' '}
                <span className="text-[10px] text-slate-500">({transferPreview.kolAccount.exists ? 'موجود' : 'ایجاد جدید'})</span>
              </div>
              <div className="space-y-1 pr-3">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">معین‌های زیرمجموعه ({toPersianDigits(String(transferPreview.moins.length))}):</div>
                {transferPreview.moins.map((m) => (
                  <div key={m.code} className="flex items-center justify-between text-[11px] py-0.5">
                    <span>
                      <span className="font-mono text-sky-600">{toPersianDigits(m.code)}</span> — {m.title} ({toPersianDigits(String(m.tafsiliCount))} تفصیلی)
                    </span>
                    <span className={m.exists ? 'text-slate-400' : 'text-emerald-600 font-bold'}>
                      {m.exists ? 'موجود' : 'جدید'}
                    </span>
                  </div>
                ))}
              </div>
              <div className="space-y-1 pr-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                  تفصیلی‌ها ({toPersianDigits(String(transferPreview.tafsilis.length))}):
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
                  {transferPreview.tafsilis.slice(0, 40).map((t) => (
                    <div key={t.code} className="flex items-center justify-between text-[11px] bg-white dark:bg-slate-950 px-2 py-1 rounded border border-slate-200/70 dark:border-slate-800">
                      <span className="truncate">
                        <span className="font-mono text-slate-500">{toPersianDigits(t.code)}</span> — {t.title}
                      </span>
                      <span className={`shrink-0 mr-1 ${t.exists ? 'text-slate-400' : 'text-emerald-600 font-bold'}`}>
                        {t.exists ? 'موجود' : 'جدید'}
                      </span>
                    </div>
                  ))}
                </div>
                {transferPreview.tafsilis.length > 40 && (
                  <div className="text-[10px] text-slate-400">
                    و {toPersianDigits(String(transferPreview.tafsilis.length - 40))} تفصیلی دیگر...
                  </div>
                )}
              </div>
            </div>

            <div className="text-[11px] text-slate-500">
              این عملیات هیچ تغییری در جداول خام سامان یا داده‌های صندوق سپیدار ایجاد نمی‌کند و فقط حساب‌های جدید را به کدینگ ERP اضافه می‌نماید.
            </div>

            <div className="flex justify-end gap-2 pt-1">
              <ErpButton variant="secondary" size="sm" onClick={() => setTransferModalOpen(false)} disabled={transferBusy}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" onClick={() => void handleConfirmTransfer()} disabled={transferBusy}>
                {transferBusy ? 'در حال انتقال...' : 'تأیید نهایی و انتقال به کدینگ ERP'}
              </ErpButton>
            </div>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};

export default SamanAccountTreePanel;
