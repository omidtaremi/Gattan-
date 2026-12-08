/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent Saman Reference Chart of Accounts (کدینگ مرجع سامان)
 * - Strictly isolated inside Saman Management (never mixed with Sepidar)
 * - Never auto-mutates ERP Chart of Accounts
 * - Supports Dry-Run Diff Preview before import (added / title_changed / structural_changed / status_changed)
 * - Full hierarchy (Gorooh > Kol > Moin > Tafsili), active/inactive badge, search, filters, pagination
 * - Explicit manual ERP account mapping (via acc_external_account_mappings)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Eye,
  FileUp,
  Link2,
  RefreshCw,
  Search,
  Upload,
  AlertTriangle,
} from 'lucide-react';
import type { AccAccount } from '../../shared/accounting';
import type { SamanCoaReferenceEntry } from '../../shared/erpOperations';
import {
  fetchSamanCoaReference,
  importSamanCoaReference,
} from '../../services/erpOperationsService';
import { fetchAccounts, saveExternalAccountMappingApi } from '../../services/accountingService';
import { toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  activeBranchId: string;
  canManage: boolean;
}

interface SamanCoaPreviewState {
  addedCount: number;
  updatedCount: number;
  unchangedCount: number;
  structuralChangeCount: number;
  items: Array<{
    key: string;
    sourceTable: string;
    goroohCode: string;
    kolCode: string;
    moinCode: string;
    tafsiliCode: string;
    title: string;
    previousTitle: string | null;
    previousParentCode: string | null;
    nextParentCode: string | null;
    changeType: 'added' | 'title_changed' | 'structural_changed' | 'status_changed' | 'unchanged';
  }>;
}

const LEVEL_LABELS_FA: Record<string, string> = {
  gorooh: 'گروه',
  kol: 'کل',
  moin: 'معین',
  tafsili: 'تفصیلی',
  Accounts: 'حساب‌های سامان',
};

const DIFF_LABELS_FA: Record<string, { label: string; cls: string }> = {
  added: { label: 'حساب جدید', cls: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' },
  title_changed: { label: 'تغییر عنوان', cls: 'bg-amber-500/15 text-amber-800 dark:text-amber-300 border-amber-500/30' },
  structural_changed: { label: 'تغییر ساختار/کد والد', cls: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30' },
  status_changed: { label: 'تغییر وضعیت فعال/غیرفعال', cls: 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30' },
  unchanged: { label: 'بدون تغییر', cls: 'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30' },
};

export const SamanCoaReferencePanel: React.FC<Props> = ({ activeBranchId, canManage }) => {
  const feedback = useErpFeedback();
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<SamanCoaReferenceEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [goroohList, setGoroohList] = useState<string[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastSourceName, setLastSourceName] = useState<string | null>(null);
  const [stats, setStats] = useState({ totalAll: 0, mappedCount: 0, unmappedCount: 0 });

  // Filters
  const [search, setSearch] = useState('');
  const [sourceTable, setSourceTable] = useState('');
  const [goroohCode, setGoroohCode] = useState('');
  const [mappingStatus, setMappingStatus] = useState<'all' | 'mapped' | 'unmapped'>('all');
  const [activeOnly, setActiveOnly] = useState<'all' | 'true' | 'false'>('all');

  // Import + Dry-Run modal
  const [showImportModal, setShowImportModal] = useState(false);
  const [sourceName, setSourceName] = useState('فایل کدینگ سامان (.sda / JSON)');
  const [rawJson, setRawJson] = useState('');
  const [parsedEntries, setParsedEntries] = useState<any[]>([]);
  const [preview, setPreview] = useState<SamanCoaPreviewState | null>(null);
  const [importing, setImporting] = useState(false);

  // Explicit ERP Mapping modal
  const [erpAccounts, setErpAccounts] = useState<AccAccount[]>([]);
  const [mapTarget, setMapTarget] = useState<SamanCoaReferenceEntry | null>(null);
  const [mapErpAccountId, setMapErpAccountId] = useState('');
  const [mapNotes, setMapNotes] = useState('');
  const [savingMap, setSavingMap] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchSamanCoaReference(
        {
          sourceTable: sourceTable || undefined,
          goroohCode: goroohCode || undefined,
          search: search || undefined,
          mappingStatus: mappingStatus === 'all' ? undefined : mappingStatus,
          isActive: activeOnly === 'all' ? undefined : activeOnly === 'true',
          page,
          pageSize: 30,
        },
        activeBranchId
      );
      setItems(res.items);
      setTotal(res.total);
      setGoroohList(res.goroohList);
      setLastSyncedAt(res.lastSyncedAt || null);
      setLastSourceName(res.lastSourceName || null);
      if (res.stats) {
        setStats({
          totalAll: res.stats.totalAll,
          mappedCount: res.stats.mappedCount,
          unmappedCount: res.stats.unmappedCount,
        });
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری کدینگ مرجع سامان');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activeOnly, feedback, goroohCode, mappingStatus, page, search, sourceTable]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!canManage) return;
    fetchAccounts(activeBranchId)
      .then((res) => setErpAccounts((res.accounts || []).filter((a) => a.isActive && a.isPostable)))
      .catch(() => {
        // Optional if user only has Saman permission without full accounting CoA access
      });
  }, [activeBranchId, canManage]);

  const parseJsonInput = (text: string): any[] => {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.entries) ? parsed.entries : null;
    if (!arr || arr.length === 0) {
      throw new Error('فرمت ورودی باید آرایه‌ای از حساب‌های سامان (یا آبجکت دارای کلید entries) باشد.');
    }
    return arr;
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSourceName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      setRawJson(String(reader.result || ''));
      setPreview(null);
    };
    reader.readAsText(file, 'utf-8');
  };

  const handleDryRun = async () => {
    setImporting(true);
    try {
      const entries = parseJsonInput(rawJson);
      setParsedEntries(entries);
      const res = await importSamanCoaReference(
        entries,
        { dryRun: true, sourceName: sourceName.trim() || 'ورودی دستی کدینگ سامان' },
        activeBranchId
      );
      setPreview({
        addedCount: res.addedCount,
        updatedCount: res.updatedCount,
        unchangedCount: res.unchangedCount,
        structuralChangeCount: res.structuralChangeCount,
        items: res.preview || [],
      });
      feedback.success('پیش‌نمایش تغییرات کدینگ مرجع سامان آماده شد (هنوز هیچ داده‌ای ذخیره نشده است).');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بررسی فایل/داده کدینگ سامان');
    } finally {
      setImporting(false);
    }
  };

  const handleConfirmImport = async () => {
    if (parsedEntries.length === 0) return;
    setImporting(true);
    try {
      const res = await importSamanCoaReference(
        parsedEntries,
        { dryRun: false, sourceName: sourceName.trim() || 'ورودی دستی کدینگ سامان' },
        activeBranchId
      );
      feedback.success(
        `کدینگ مرجع سامان با موفقیت بروزرسانی شد (${toPersianDigits(res.upserted)} ردیف) — کدینگ ERP بدون تغییر باقی ماند.`
      );
      setShowImportModal(false);
      setRawJson('');
      setParsedEntries([]);
      setPreview(null);
      setPage(1);
      await loadList();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره کدینگ مرجع سامان');
    } finally {
      setImporting(false);
    }
  };

  const handleSaveMapping = async () => {
    if (!mapTarget || !mapErpAccountId) {
      feedback.error('لطفاً حساب مقصد در کدینگ ERP را انتخاب کنید.');
      return;
    }
    setSavingMap(true);
    try {
      await saveExternalAccountMappingApi(
        {
          sourceSystem: 'saman',
          externalGroupCode: mapTarget.goroohCode || null,
          externalKolCode: mapTarget.kolCode || null,
          externalMoinCode: mapTarget.moinCode || null,
          externalTafsiliCode: mapTarget.tafsiliCode || null,
          externalTitle: mapTarget.title,
          erpAccountId: mapErpAccountId,
          mappingStatus: 'approved',
          notes: mapNotes || 'نگاشت صریح از تب کدینگ مرجع سامان',
          reason: 'نگاشت دستی حساب مرجع سامان به کدینگ ERP',
        },
        activeBranchId
      );
      feedback.success(`حساب سامان «${mapTarget.title}» با موفقیت به حساب ERP نگاشت شد.`);
      setMapTarget(null);
      setMapErpAccountId('');
      setMapNotes('');
      await loadList();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره نگاشت حساب');
    } finally {
      setSavingMap(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / 30));

  const sampleJsonText = useMemo(
    () =>
      JSON.stringify(
        [
          { sourceTable: 'kol', goroohCode: '1', kolCode: '11', title: 'وجوه نقد و بانک‌ها', isActive: true },
          { sourceTable: 'moin', goroohCode: '1', kolCode: '11', moinCode: '1101', parentCode: '11', title: 'صندوق مرکزی', isActive: true },
          { sourceTable: 'tafsili', goroohCode: '6', kolCode: '31', moinCode: '3101', tafsiliCode: '1001', parentCode: '3101', title: 'تأمین‌کننده نمونه', isActive: true },
        ],
        null,
        2
      ),
    []
  );

  return (
    <div className="space-y-4 text-right" dir="rtl">
      {/* Info & Independence Notice */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="text-sm font-black text-slate-900 dark:text-slate-100 flex items-center gap-2">
            <Database className="w-4 h-4 text-indigo-500" />
            کدینگ مرجع حسابداری سامان (مستقل و فقط‌خواندنی برای کدینگ ERP)
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            ورود یا بروزرسانی این جدول هیچ تغییری در کدینگ اصلی ERP ایجاد نمی‌کند و کاملاً مستقل از صندوق سپیدار است. اتصال به دفترکل فقط از طریق نگاشت صریح انجام می‌شود.
          </p>
          <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500 dark:text-slate-400 pt-1">
            <span>
              آخرین همگام‌سازی:{' '}
              <strong className="text-slate-700 dark:text-slate-200">
                {lastSyncedAt ? new Date(lastSyncedAt).toLocaleString('fa-IR') : 'هنوز انجام نشده'}
              </strong>
            </span>
            {lastSourceName && (
              <span>
                منبع:{' '}
                <strong className="text-indigo-600 dark:text-indigo-300">{lastSourceName}</strong>
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {canManage && (
            <ErpButton
              variant="primary"
              size="sm"
              icon={<Upload className="w-3.5 h-3.5" />}
              onClick={() => {
                setPreview(null);
                setShowImportModal(true);
              }}
            >
              دریافت / بروزرسانی کدینگ سامان
            </ErpButton>
          )}
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadList()}
          >
            بروزرسانی
          </ErpButton>
        </div>
      </div>

      {/* KPI Summary */}
      <KpiStrip
        items={[
          {
            label: 'کل حساب‌های مرجع سامان',
            value: toPersianDigits(stats.totalAll),
            sublabel: 'ذخیره‌شده در جدول مرجع مستقل سامان',
            tone: 'default',
          },
          {
            label: 'نگاشت‌شده به کدینگ ERP',
            value: toPersianDigits(stats.mappedCount),
            sublabel: 'تأییدشده در جدول نگاشت مستقل',
            tone: 'success',
          },
          {
            label: 'نگاشت‌نشده (در انتظار تطبیق)',
            value: toPersianDigits(stats.unmappedCount),
            sublabel: 'نیازمند تعیین حساب مقصد در ERP',
            tone: stats.unmappedCount > 0 ? 'warning' : 'success',
          },
        ]}
      />

      {/* Filter Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center gap-2.5 text-xs">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="جستجو بر اساس کد گروه، کل، معین، تفصیلی یا عنوان..."
            className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl pr-8 pl-3 py-2 text-slate-900 dark:text-white"
          />
        </div>
        <select
          value={sourceTable}
          onChange={(e) => {
            setSourceTable(e.target.value);
            setPage(1);
          }}
          className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white"
        >
          <option value="">همه سطوح (گروه/کل/معین/تفصیلی)</option>
          <option value="gorooh">گروه (gorooh)</option>
          <option value="kol">کل (kol)</option>
          <option value="moin">معین (moin)</option>
          <option value="tafsili">تفصیلی (tafsili)</option>
          <option value="Accounts">حساب‌ها (Accounts)</option>
        </select>
        <select
          value={goroohCode}
          onChange={(e) => {
            setGoroohCode(e.target.value);
            setPage(1);
          }}
          className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white"
        >
          <option value="">همه گروه‌ها (Gorooh)</option>
          {goroohList.map((g) => (
            <option key={g} value={g}>
              گروه {toPersianDigits(g)}
            </option>
          ))}
        </select>
        <select
          value={mappingStatus}
          onChange={(e) => {
            setMappingStatus(e.target.value as any);
            setPage(1);
          }}
          className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white"
        >
          <option value="all">همه وضعیت‌های نگاشت</option>
          <option value="mapped">فقط نگاشت‌شده به ERP</option>
          <option value="unmapped">فقط نگاشت‌نشده</option>
        </select>
        <select
          value={activeOnly}
          onChange={(e) => {
            setActiveOnly(e.target.value as any);
            setPage(1);
          }}
          className="bg-slate-50 dark:bg-slate-950 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-2 text-slate-900 dark:text-white"
        >
          <option value="all">فعال و غیرفعال</option>
          <option value="true">فقط فعال</option>
          <option value="false">فقط غیرفعال</option>
        </select>
      </div>

      {/* Table */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-right border-collapse">
            <thead className="bg-slate-100 dark:bg-slate-950 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="p-3">سطح</th>
                <th className="p-3">سلسله‌مراتب (گروه / کل / معین / تفصیلی)</th>
                <th className="p-3">کد والد</th>
                <th className="p-3">عنوان حساب در سامان</th>
                <th className="p-3">وضعیت</th>
                <th className="p-3">وضعیت نگاشت در ERP</th>
                <th className="p-3">عملیات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 dark:divide-slate-800/70">
              {items.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-500">
                    هیچ حساب مرجعی در کدینگ سامان با این فیلترها یافت نشد.
                  </td>
                </tr>
              ) : (
                items.map((row) => (
                  <tr key={row.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/30">
                    <td className="p-3 font-bold text-indigo-600 dark:text-indigo-300">
                      {LEVEL_LABELS_FA[row.sourceTable] || row.sourceTable}
                    </td>
                    <td className="p-3 font-mono text-[11px] text-slate-700 dark:text-slate-200">
                      {[
                        row.goroohCode ? `G:${row.goroohCode}` : null,
                        row.kolCode ? `K:${row.kolCode}` : null,
                        row.moinCode ? `M:${row.moinCode}` : null,
                        row.tafsiliCode ? `T:${row.tafsiliCode}` : null,
                      ]
                        .filter(Boolean)
                        .join(' › ') || '—'}
                    </td>
                    <td className="p-3 font-mono text-slate-500">{row.parentCode || '—'}</td>
                    <td className="p-3 font-bold text-slate-900 dark:text-white">{row.title}</td>
                    <td className="p-3">
                      {row.isActive ? (
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold">فعال</span>
                      ) : (
                        <span className="text-rose-500 font-bold">غیرفعال</span>
                      )}
                    </td>
                    <td className="p-3">
                      {row.mappingStatus === 'mapped' ? (
                        <div className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300 font-bold">
                          <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {row.mappedErpAccountCode ? `${row.mappedErpAccountCode} — ` : ''}
                            {row.mappedErpAccountTitle || 'نگاشت‌شده'}
                          </span>
                        </div>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-300 font-bold">نگاشت‌نشده</span>
                      )}
                    </td>
                    <td className="p-3">
                      {canManage && erpAccounts.length > 0 && (
                        <ErpButton
                          variant="secondary"
                          size="sm"
                          icon={<Link2 className="w-3 h-3" />}
                          onClick={() => {
                            setMapTarget(row);
                            setMapErpAccountId(row.mappedErpAccountId || '');
                            setMapNotes('');
                          }}
                        >
                          {row.mappingStatus === 'mapped' ? 'ویرایش نگاشت' : 'نگاشت به ERP'}
                        </ErpButton>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {total > 30 && (
          <div className="p-3 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-xs">
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              صفحه قبل
            </ErpButton>
            <span className="text-slate-500">
              صفحه {toPersianDigits(page)} از {toPersianDigits(totalPages)} (مجموع {toPersianDigits(total)} حساب)
            </span>
            <ErpButton
              variant="secondary"
              size="sm"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => p + 1)}
            >
              صفحه بعد
            </ErpButton>
          </div>
        )}
      </div>

      {/* IMPORT & DRY-RUN DIFF PREVIEW MODAL */}
      {showImportModal && (
        <UnifiedModal
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          title="دریافت و پیش‌نمایش تغییرات کدینگ مرجع سامان"
          maxWidthClass="max-w-3xl"
        >
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                ابتدا دکمه «پیش‌نمایش تغییرات (Dry-Run)» را بزنید تا حساب‌های جدید، تغییرعنوان‌یافته و تغییرات ساختاری نمایش داده شوند. کدینگ اصلی ERP هرگز خودکار ویرایش نمی‌شود.
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">نام منبع / فایل</label>
                <input
                  type="text"
                  value={sourceName}
                  onChange={(e) => setSourceName(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">انتخاب فایل JSON استخراج‌شده از سامان</label>
                <label className="flex items-center justify-center gap-2 cursor-pointer bg-slate-900 border border-dashed border-slate-600 hover:border-sky-500 rounded-xl px-3 py-2 text-slate-300">
                  <FileUp className="w-4 h-4 text-sky-400" />
                  <span>بارگذاری فایل .json</span>
                  <input type="file" accept=".json,application/json" onChange={handleFileUpload} className="hidden" />
                </label>
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-[11px] text-slate-400">محتوای JSON کدینگ سامان</label>
                <button
                  type="button"
                  onClick={() => {
                    setRawJson(sampleJsonText);
                    setPreview(null);
                  }}
                  className="text-[11px] text-sky-400 hover:underline font-bold"
                >
                  درج نمونه ساختار معتبر
                </button>
              </div>
              <textarea
                rows={6}
                value={rawJson}
                onChange={(e) => {
                  setRawJson(e.target.value);
                  setPreview(null);
                }}
                placeholder='[{"sourceTable":"moin","goroohCode":"1","kolCode":"11","moinCode":"1101","title":"صندوق مرکزی","isActive":true}]'
                className="w-full bg-slate-950 border border-slate-700 rounded-xl p-3 font-mono text-[11px] text-emerald-300 text-left"
                dir="ltr"
              />
            </div>

            {preview && (
              <div className="bg-slate-900 border border-sky-500/35 rounded-xl p-3 space-y-3">
                <div className="font-black text-sky-300">نتیجه پیش‌نمایش (Dry-Run) پیش از ثبت:</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                  <div className="bg-slate-950 rounded-lg p-2">
                    <div className="text-[10px] text-slate-400">جدید</div>
                    <div className="text-sm font-black text-emerald-400">{toPersianDigits(preview.addedCount)}</div>
                  </div>
                  <div className="bg-slate-950 rounded-lg p-2">
                    <div className="text-[10px] text-slate-400">بروزرسانی (عنوان/وضعیت)</div>
                    <div className="text-sm font-black text-amber-300">{toPersianDigits(preview.updatedCount)}</div>
                  </div>
                  <div className="bg-slate-950 rounded-lg p-2">
                    <div className="text-[10px] text-slate-400">تغییر ساختار/والد</div>
                    <div className="text-sm font-black text-rose-400">{toPersianDigits(preview.structuralChangeCount)}</div>
                  </div>
                  <div className="bg-slate-950 rounded-lg p-2">
                    <div className="text-[10px] text-slate-400">بدون تغییر</div>
                    <div className="text-sm font-black text-slate-300">{toPersianDigits(preview.unchangedCount)}</div>
                  </div>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-800">
                  {preview.items.slice(0, 50).map((it, i) => {
                    const meta = DIFF_LABELS_FA[it.changeType] || DIFF_LABELS_FA.unchanged;
                    const codePath = [it.goroohCode, it.kolCode, it.moinCode, it.tafsiliCode].filter(Boolean).join('/');
                    return (
                      <div key={i} className="py-1.5 flex items-center justify-between gap-2 text-[11px]">
                        <div>
                          <span className="font-mono text-slate-400 ml-2">{codePath || it.key}</span>
                          <span className="font-bold text-white">{it.title}</span>
                          {it.previousTitle && it.previousTitle !== it.title && (
                            <span className="text-amber-300 mr-2">(قبلی: {it.previousTitle})</span>
                          )}
                        </div>
                        <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${meta.cls}`}>
                          {meta.label}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-800">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowImportModal(false)}>
                انصراف
              </ErpButton>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Eye className="w-3.5 h-3.5" />}
                disabled={importing || !rawJson.trim()}
                onClick={handleDryRun}
              >
                پیش‌نمایش تغییرات (Dry-Run)
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Upload className="w-3.5 h-3.5" />}
                disabled={importing || !preview}
                onClick={handleConfirmImport}
              >
                تأیید و ثبت در کدینگ مرجع سامان
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* EXPLICIT ERP ACCOUNT MAPPING MODAL */}
      {mapTarget && (
        <UnifiedModal
          isOpen={Boolean(mapTarget)}
          onClose={() => setMapTarget(null)}
          title={`نگاشت حساب مرجع سامان به کدینگ ERP`}
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div className="bg-slate-900 border border-slate-800 rounded-xl p-3 space-y-1">
              <div className="text-slate-400">حساب مبدأ در سامان:</div>
              <div className="font-bold text-white">{mapTarget.title}</div>
              <div className="font-mono text-[11px] text-indigo-300">
                {[
                  mapTarget.goroohCode ? `G:${mapTarget.goroohCode}` : null,
                  mapTarget.kolCode ? `K:${mapTarget.kolCode}` : null,
                  mapTarget.moinCode ? `M:${mapTarget.moinCode}` : null,
                  mapTarget.tafsiliCode ? `T:${mapTarget.tafsiliCode}` : null,
                ]
                  .filter(Boolean)
                  .join(' / ')}
              </div>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">حساب مقصد قابل‌ثبت در کدینگ ERP</label>
              <select
                value={mapErpAccountId}
                onChange={(e) => setMapErpAccountId(e.target.value)}
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              >
                <option value="">-- انتخاب حساب ERP --</option>
                {erpAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} — {a.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">توضیح نگاشت (اختیاری)</label>
              <input
                type="text"
                value={mapNotes}
                onChange={(e) => setMapNotes(e.target.value)}
                placeholder="علت یا توضیح تطبیق..."
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-white"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setMapTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" disabled={savingMap || !mapErpAccountId} onClick={handleSaveMapping}>
                {savingMap ? 'در حال ذخیره...' : 'ثبت نگاشت صریح'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
