/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * پنل تنظیمات نگاشت اسناد (sanad.ref) و نگاشت سرفصل‌های کل (kol) به گزارش‌های مالی سامان
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  FolderTree,
  Plus,
  RefreshCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { ErpButton } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { toPersianDigits } from '../../utils/persianUtils';
import {
  fetchSamanKolRoleMappings,
  fetchSamanRefMappings,
  saveSamanKolRoleMappingsApi,
  saveSamanRefMappingsApi,
} from '../../services/samanService';
import {
  SAMAN_EMPTY_REF_PATTERN_KEY,
  SAMAN_KOL_ROLE_KEYS,
  SAMAN_KOL_ROLE_META,
  SAMAN_REF_CATEGORIES,
  SAMAN_REF_CATEGORY_META,
  extractSamanRefPatternKey,
  type SamanAvailableKolOption,
  type SamanKolRoleKey,
  type SamanKolRoleMappingsResponse,
  type SamanRefCategory,
  type SamanRefMappingsResponse,
} from '../../shared/samanAccounting';

interface SamanMappingSettingsPanelProps {
  activeBranchId: string;
  activePeriodId: string;
}

const KOL_GROUPS: Array<{ title: string; roles: SamanKolRoleKey[] }> = [
  { title: 'خرید مستقیم (گزارش خرید و بروزرسانی قیمت کالا)', roles: ['purchase_raw_material', 'purchase_finished_product'] },
  { title: 'هزینه‌ها (تفکیک حقوق و سایر هزینه‌ها)', roles: ['expense_payroll', 'expense_other'] },
  { title: 'فروش و درآمد', roles: ['sales_revenue'] },
  { title: 'طرف‌حساب‌ها (تأمین‌کنندگان و مشتریان)', roles: ['supplier', 'customer'] },
  { title: 'خزانه‌داری (دریافت و پرداخت بانک و صندوق)', roles: ['bank', 'cash'] },
];

export const SamanMappingSettingsPanel: React.FC<SamanMappingSettingsPanelProps> = ({
  activeBranchId,
  activePeriodId,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<'ref' | 'kol'>('ref');
  const [loading, setLoading] = useState(false);

  // Part 1: Ref Mappings
  const [includeAllPeriods, setIncludeAllPeriods] = useState(true);
  const [refData, setRefData] = useState<SamanRefMappingsResponse | null>(null);
  const [draftRefRules, setDraftRefRules] = useState<Record<string, SamanRefCategory>>({});
  const [customPatternInput, setCustomPatternInput] = useState('');
  const [customCategoryInput, setCustomCategoryInput] = useState<SamanRefCategory>('warehouse_in');
  const [savingRefs, setSavingRefs] = useState(false);

  // Part 2: Kol Role Mappings
  const [kolData, setKolData] = useState<SamanKolRoleMappingsResponse | null>(null);
  const [draftKolMap, setDraftKolMap] = useState<Record<SamanKolRoleKey, string[]>>({
    purchase_raw_material: [],
    purchase_finished_product: [],
    expense_payroll: [],
    expense_other: [],
    supplier: [],
    customer: [],
    sales_revenue: [],
    bank: [],
    cash: [],
  });
  const [kolSearchByRole, setKolSearchByRole] = useState<Partial<Record<SamanKolRoleKey, string>>>({});
  const [savingKols, setSavingKols] = useState(false);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [refRes, kolRes] = await Promise.all([
        fetchSamanRefMappings({ periodId: activePeriodId, includeAllPeriods }, activeBranchId),
        fetchSamanKolRoleMappings(activeBranchId),
      ]);
      setRefData(refRes);
      const nextRefDraft: Record<string, SamanRefCategory> = {};
      for (const r of refRes.rules || []) {
        if (r.patternKey && r.patternKey !== SAMAN_EMPTY_REF_PATTERN_KEY) {
          nextRefDraft[r.patternKey] = r.docCategory;
        }
      }
      for (const d of refRes.discoveredPatterns || []) {
        if (d.patternKey !== SAMAN_EMPTY_REF_PATTERN_KEY && !nextRefDraft[d.patternKey]) {
          nextRefDraft[d.patternKey] = d.effectiveCategory;
        }
      }
      setDraftRefRules(nextRefDraft);

      setKolData(kolRes);
      const nextKolDraft: Record<SamanKolRoleKey, string[]> = {
        purchase_raw_material: [],
        purchase_finished_product: [],
        expense_payroll: [],
        expense_other: [],
        supplier: [],
        customer: [],
        sales_revenue: [],
        bank: [],
        cash: [],
      };
      for (const role of SAMAN_KOL_ROLE_KEYS) {
        nextKolDraft[role] = [...(kolRes.mappings?.[role] || [])];
      }
      setDraftKolMap(nextKolDraft);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری تنظیمات نگاشت سامان.');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, includeAllPeriods, feedback]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // Combine discovered patterns + manually configured rules into a clean table list
  const refTableRows = useMemo(() => {
    const discoveredMap = new Map<string, SamanRefMappingsResponse['discoveredPatterns'][number]>(
      (refData?.discoveredPatterns || []).map((d) => [d.patternKey, d])
    );
    const savedKeys = new Set<string>((refData?.rules || []).map((r) => r.patternKey));
    const allKeys = new Set<string>([
      ...Array.from(discoveredMap.keys()),
      ...Object.keys(draftRefRules),
    ]);

    return Array.from(allKeys)
      .map((patternKey) => {
        const disc = discoveredMap.get(patternKey);
        const isEmpty = patternKey === SAMAN_EMPTY_REF_PATTERN_KEY;
        const resolvedCat: SamanRefCategory = isEmpty
          ? 'general'
          : draftRefRules[patternKey] || disc?.effectiveCategory || 'general';
        return {
          patternKey,
          isEmpty,
          docCount: disc?.docCount ?? 0,
          sampleRefs: disc?.sampleRefs ?? [],
          isSavedByUser: savedKeys.has(patternKey),
          category: resolvedCat,
        };
      })
      .sort((a, b) => {
        if (a.isEmpty !== b.isEmpty) return a.isEmpty ? 1 : -1;
        if (b.docCount !== a.docCount) return b.docCount - a.docCount;
        return a.patternKey.localeCompare(b.patternKey);
      });
  }, [refData, draftRefRules]);

  const handleAddCustomPattern = () => {
    const normalized = extractSamanRefPatternKey(customPatternInput);
    if (!normalized || normalized === SAMAN_EMPTY_REF_PATTERN_KEY) {
      feedback.warning('لطفاً الگوی مرجع معتبر وارد کنید (مثلاً: -خ# یا و انبار-#).');
      return;
    }
    setDraftRefRules((prev) => ({ ...prev, [normalized]: customCategoryInput }));
    setCustomPatternInput('');
    feedback.success(`الگوی «${normalized}» به فهرست اضافه شد. برای ثبت نهایی، دکمه «ذخیره نگاشت اسناد» را بزنید.`);
  };

  const handleRemoveRefPattern = (patternKey: string) => {
    setDraftRefRules((prev) => {
      const next = { ...prev };
      delete next[patternKey];
      return next;
    });
  };

  const handleSaveRefMappings = async () => {
    setSavingRefs(true);
    try {
      const payload = (Object.entries(draftRefRules) as Array<[string, SamanRefCategory]>)
        .filter(([k]) => Boolean(k) && k !== SAMAN_EMPTY_REF_PATTERN_KEY)
        .map(([patternKey, docCategory]) => ({
          patternKey,
          docCategory,
          labelFa: SAMAN_REF_CATEGORY_META[docCategory]?.labelFa || null,
        }));
      const res = await saveSamanRefMappingsApi(payload, activeBranchId);
      setRefData(res);
      feedback.success(`نگاشت ${toPersianDigits(String(payload.length))} الگوی مرجع (ref) با موفقیت ذخیره شد و روی گزارش اسناد دائم اعمال گردید.`);
      await loadAll();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره نگاشت اسناد.');
    } finally {
      setSavingRefs(false);
    }
  };

  const kolOptionByCode = useMemo(() => {
    const map = new Map<string, SamanAvailableKolOption>();
    for (const k of kolData?.availableKols || []) {
      map.set(k.kolCode, k);
    }
    return map;
  }, [kolData]);

  const handleAddKolToRole = (role: SamanKolRoleKey, kolCode: string) => {
    if (!kolCode) return;
    setDraftKolMap((prev) => {
      const cur = prev[role] || [];
      if (cur.includes(kolCode)) return prev;
      return { ...prev, [role]: [...cur, kolCode] };
    });
  };

  const handleRemoveKolFromRole = (role: SamanKolRoleKey, kolCode: string) => {
    setDraftKolMap((prev) => ({
      ...prev,
      [role]: (prev[role] || []).filter((c) => c !== kolCode),
    }));
  };

  const handleSaveKolMappings = async () => {
    setSavingKols(true);
    try {
      const res = await saveSamanKolRoleMappingsApi(draftKolMap, activeBranchId);
      setKolData(res);
      feedback.success('نگاشت سرفصل‌های کل به گزارش‌های مالی سامان با موفقیت ذخیره شد.');
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره نگاشت سرفصل‌های کل.');
    } finally {
      setSavingKols(false);
    }
  };

  const configuredRolesCount = useMemo(
    () => SAMAN_KOL_ROLE_KEYS.filter((r) => (draftKolMap[r] || []).length > 0).length,
    [draftKolMap]
  );

  return (
    <div className="space-y-4">
      {/* Section Switcher Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('ref')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-colors flex items-center gap-2 cursor-pointer ${
              section === 'ref'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-4 h-4" />
            <span>۱. نگاشت دسته‌ای اسناد (بر اساس ref)</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${section === 'ref' ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900'}`}>
              {toPersianDigits(String(refTableRows.filter((r) => !r.isEmpty).length))}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSection('kol')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black border transition-colors flex items-center gap-2 cursor-pointer ${
              section === 'kol'
                ? 'bg-emerald-600 text-white border-emerald-600'
                : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <FolderTree className="w-4 h-4" />
            <span>۲. نگاشت سرفصل‌های کل (kol) به گزارش‌ها</span>
            <span className={`px-1.5 py-0.5 rounded text-[10px] tabular-nums ${section === 'kol' ? 'bg-white/20 text-white' : 'bg-white dark:bg-slate-900'}`}>
              {toPersianDigits(String(configuredRolesCount))} / ۹
            </span>
          </button>
        </div>

        <ErpButton variant="secondary" size="sm" onClick={() => void loadAll()} disabled={loading}>
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          بروزرسانی
        </ErpButton>
      </div>

      {/* ==================== SECTION 1: REF MAPPINGS ==================== */}
      {section === 'ref' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                تنظیمات نگاشت دسته‌ای انواع مرجع (<span className="font-mono">sanad.ref</span>) در اسناد دائم
              </h3>
              <p className="text-[11px] text-slate-500 leading-5">
                تمام الگوهای مرجع موجود در اسناد دائم به‌صورت خودکار استخراج شده‌اند (نماد <span className="font-mono font-bold">#</span> نشان‌دهنده بخش عددی است؛ مثلاً <span className="font-mono" dir="ltr">-خ#</span> برای <span className="font-mono" dir="ltr">-خ44398</span>). هر الگو را به یکی از ۸ دسته تفکیک اسناد متصل کنید. اسناد با مرجع خالی به‌صورت خودکار «سند عمومی» هستند.
              </p>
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
                  همه دوره‌های شعبه
                </button>
              </div>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Save className="w-3.5 h-3.5" />}
                onClick={() => void handleSaveRefMappings()}
                disabled={savingRefs || loading}
              >
                {savingRefs ? 'در حال ذخیره...' : 'ذخیره نگاشت اسناد'}
              </ErpButton>
            </div>
          </div>

          {/* Add Custom Pattern Rule */}
          <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-end">
            <div className="sm:col-span-2">
              <label className="block text-[10px] font-bold text-slate-500 mb-1">
                افزودن الگوی مرجع دستی (می‌توانید نمونه مرجع واقعی یا الگو با # وارد کنید)
              </label>
              <input
                type="text"
                value={customPatternInput}
                onChange={(e) => setCustomPatternInput(e.target.value)}
                placeholder="مثلاً: -خ100 یا و انبار-45 یا خروج-12"
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 mb-1">دسته مقصد</label>
              <select
                value={customCategoryInput}
                onChange={(e) => setCustomCategoryInput(e.target.value as SamanRefCategory)}
                className="w-full px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {SAMAN_REF_CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {SAMAN_REF_CATEGORY_META[cat].labelFa}
                  </option>
                ))}
              </select>
            </div>
            <ErpButton variant="secondary" size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={handleAddCustomPattern}>
              افزودن الگو
            </ErpButton>
          </div>

          {/* Discovered & Configured Patterns Table */}
          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3 text-right font-black">الگوی مرجع (Pattern)</th>
                    <th className="py-2.5 px-3 text-right font-black">نمونه مراجع واقعی در اسناد</th>
                    <th className="py-2.5 px-3 text-center font-black">تعداد سند</th>
                    <th className="py-2.5 px-3 text-right font-black">دسته تفکیک اسناد</th>
                    <th className="py-2.5 px-3 text-center font-black">وضعیت</th>
                    <th className="py-2.5 px-3 text-center font-black">حذف</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {refTableRows.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400">
                        هنوز سند دائمی همگام‌سازی نشده است؛ می‌توانید الگوها را دستی اضافه کنید یا پس از همگام‌سازی سرویس ویندوزی دوباره بررسی نمایید.
                      </td>
                    </tr>
                  ) : (
                    refTableRows.map((row) => (
                      <tr key={row.patternKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                        <td className="py-2.5 px-3 font-mono font-black text-slate-900 dark:text-slate-100">
                          {row.isEmpty ? (
                            <span className="text-slate-500 font-sans font-bold">مرجع خالی (بدون مقدار)</span>
                          ) : (
                            <span dir="ltr" className="inline-block px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                              {toPersianDigits(row.patternKey)}
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                          {row.sampleRefs.length > 0 ? (
                            <span dir="ltr">{row.sampleRefs.map((s) => toPersianDigits(s)).join('  ،  ')}</span>
                          ) : row.isEmpty ? (
                            <span className="text-slate-400 font-sans">اسناد فاقد فیلد ref</span>
                          ) : (
                            <span className="text-slate-400 font-sans">الگوی دستی</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center font-mono tabular-nums font-bold text-slate-700 dark:text-slate-200">
                          {toPersianDigits(String(row.docCount))}
                        </td>
                        <td className="py-2.5 px-3">
                          {row.isEmpty ? (
                            <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              سند عمومی (خودکار)
                            </span>
                          ) : (
                            <select
                              value={row.category}
                              onChange={(e) =>
                                setDraftRefRules((prev) => ({
                                  ...prev,
                                  [row.patternKey]: e.target.value as SamanRefCategory,
                                }))
                              }
                              className="w-full max-w-[220px] px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                            >
                              {SAMAN_REF_CATEGORIES.map((cat) => (
                                <option key={cat} value={cat}>
                                  {SAMAN_REF_CATEGORY_META[cat].labelFa}
                                </option>
                              ))}
                            </select>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          {row.isEmpty ? (
                            <span className="text-[10px] text-slate-400 font-bold">ثابت</span>
                          ) : row.isSavedByUser ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" />
                              ثبت‌شده
                            </span>
                          ) : (
                            <span className="inline-flex px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 text-amber-800 dark:text-amber-300 border border-amber-500/30">
                              پیشنهاد خودکار
                            </span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center">
                          {!row.isEmpty && row.docCount === 0 && (
                            <button
                              type="button"
                              onClick={() => handleRemoveRefPattern(row.patternKey)}
                              className="p-1 rounded-lg text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                              title="حذف الگوی دستی"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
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

      {/* ==================== SECTION 2: KOL ROLE MAPPINGS ==================== */}
      {section === 'kol' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                تنظیمات نگاشت سرفصل‌های کل (<span className="font-mono">kol</span>) به گزارش‌های مالی و قیمت‌گذاری
              </h3>
              <p className="text-[11px] text-slate-500 leading-5">
                برای هر بخش، یک یا چند حساب کل سامان را انتخاب کنید. گزارش‌های خرید، فروش، هزینه‌ها، تأمین‌کنندگان، مشتریان، بانک، صندوق و بروزرسانی قیمت کالاها مستقیماً از همین نگاشت و اسناد دائم تغذیه می‌شوند. این نگاشت هنگام بازنشانی یا بروزرسانی سرویس ویندوزی پاک نمی‌شود.
              </p>
            </div>
            <ErpButton
              variant="primary"
              size="sm"
              icon={<Save className="w-3.5 h-3.5" />}
              onClick={() => void handleSaveKolMappings()}
              disabled={savingKols || loading}
            >
              {savingKols ? 'در حال ذخیره...' : 'ذخیره نگاشت سرفصل‌ها'}
            </ErpButton>
          </div>

          {(kolData?.availableKols || []).length === 0 && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-xs text-amber-900 dark:text-amber-200">
              هنوز سرفصل کل (جدول <span className="font-mono font-bold">kol</span>) برای این شعبه همگام‌سازی نشده است. پس از اجرای همگام‌سازی سرویس ویندوزی نسخه ۱.۴.۲، لیست حساب‌های کل اینجا نمایش داده می‌شود.
            </div>
          )}

          <div className="space-y-5">
            {KOL_GROUPS.map((grp) => (
              <div key={grp.title} className="space-y-2.5">
                <h4 className="text-xs font-black text-slate-700 dark:text-slate-200 border-r-4 border-emerald-500 pr-2.5">
                  {grp.title}
                </h4>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {grp.roles.map((role) => {
                    const meta = SAMAN_KOL_ROLE_META[role];
                    const selectedCodes = draftKolMap[role] || [];
                    const q = (kolSearchByRole[role] || '').trim().toLowerCase();
                    const filteredOptions = (kolData?.availableKols || []).filter((k) => {
                      if (selectedCodes.includes(k.kolCode)) return false;
                      if (!q) return true;
                      return (
                        k.kolCode.toLowerCase().includes(q) ||
                        k.title.toLowerCase().includes(q)
                      );
                    });

                    return (
                      <div
                        key={role}
                        className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3.5 space-y-2.5"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-xs font-black text-slate-900 dark:text-slate-100">
                              {meta.labelFa}
                            </div>
                            <div className="text-[10px] text-slate-500 mt-0.5 leading-4">
                              {meta.descriptionFa}
                            </div>
                          </div>
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 tabular-nums shrink-0">
                            {toPersianDigits(String(selectedCodes.length))} کل
                          </span>
                        </div>

                        {/* Selected Kol Chips */}
                        <div className="flex flex-wrap gap-1.5 min-h-[28px]">
                          {selectedCodes.length === 0 ? (
                            <span className="text-[11px] text-slate-400 italic">
                              هنوز حساب کل انتخاب نشده است
                            </span>
                          ) : (
                            selectedCodes.map((code) => {
                              const opt = kolOptionByCode.get(code);
                              return (
                                <span
                                  key={code}
                                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border border-emerald-500/30"
                                >
                                  <span className="font-mono">{toPersianDigits(code)}</span>
                                  <span>—</span>
                                  <span>{opt?.title || `کل ${code}`}</span>
                                  <button
                                    type="button"
                                    onClick={() => handleRemoveKolFromRole(role, code)}
                                    className="p-0.5 rounded hover:bg-emerald-500/20 cursor-pointer"
                                    title="حذف این کل"
                                  >
                                    <X className="w-3 h-3" />
                                  </button>
                                </span>
                              );
                            })
                          )}
                        </div>

                        {/* Search + Add Kol Dropdown */}
                        <div className="flex flex-col sm:flex-row gap-2">
                          <div className="relative flex-1">
                            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              type="text"
                              value={kolSearchByRole[role] || ''}
                              onChange={(e) =>
                                setKolSearchByRole((prev) => ({ ...prev, [role]: e.target.value }))
                              }
                              placeholder="فیلتر کد یا عنوان کل..."
                              className="w-full pr-8 pl-2.5 py-1.5 text-[11px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                            />
                          </div>
                          <select
                            value=""
                            onChange={(e) => {
                              if (e.target.value) {
                                handleAddKolToRole(role, e.target.value);
                              }
                            }}
                            disabled={filteredOptions.length === 0}
                            className="sm:w-64 px-2.5 py-1.5 text-[11px] rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                          >
                            <option value="">
                              {filteredOptions.length === 0
                                ? '-- مورد دیگری یافت نشد --'
                                : `+ افزودن حساب کل (${toPersianDigits(String(filteredOptions.length))})`}
                            </option>
                            {filteredOptions.map((opt) => (
                              <option key={opt.kolCode} value={opt.kolCode}>
                                {toPersianDigits(opt.kolCode)} — {opt.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

export default SamanMappingSettingsPanel;
