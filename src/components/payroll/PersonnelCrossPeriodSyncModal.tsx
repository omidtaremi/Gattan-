import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Filter,
  GitCompareArrows,
  Search,
  ShieldCheck,
  Sparkles,
  Square,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import { Period, Personnel } from '../../types';
import { matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import {
  applyPersonnelCrossPeriodSelections,
  buildPersonnelCrossPeriodReport,
  FieldDiscrepancyItem,
  makeSelectionKey,
  MatchedPersonReport,
  PERSONNEL_SYNC_CATEGORIES,
  PersonnelSyncCategoryId,
  SyncSelectionMap
} from '../../utils/personnelCrossPeriodSync';

interface PersonnelCrossPeriodSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  allPersonnel: Personnel[];
  periods: Period[];
  onApplyUpdates: (
    updatedPersonnel: Personnel[],
    summary: { updatedRecordsCount: number; updatedFieldsCount: number; updatedPersonsCount: number }
  ) => void;
}

type IssueFilterMode = 'all' | 'conflict' | 'missing_only' | 'name_approval';

const CATEGORY_LABEL_MAP: Record<PersonnelSyncCategoryId, string> = {
  identity: 'هویتی و پایه',
  contact: 'تماس و سکونت',
  family: 'تأهل و اولاد',
  banking: 'بانکی',
  insurance: 'بیمه و سابقه',
  documents: 'مدارک و سفته'
};

export const PersonnelCrossPeriodSyncModal: React.FC<PersonnelCrossPeriodSyncModalProps> = ({
  isOpen,
  onClose,
  allPersonnel,
  periods,
  onApplyUpdates
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [issueFilter, setIssueFilter] = useState<IssueFilterMode>('all');
  const [categoryFilter, setCategoryFilter] = useState<'all' | PersonnelSyncCategoryId>('all');
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const [approvedNameGroupIds, setApprovedNameGroupIds] = useState<Record<string, boolean>>({});
  const [selections, setSelections] = useState<SyncSelectionMap>({});
  const [inlineNotice, setInlineNotice] = useState<{ type: 'success' | 'warning'; text: string } | null>(null);

  const report = useMemo(() => {
    if (!isOpen) return null;
    return buildPersonnelCrossPeriodReport(allPersonnel, periods);
  }, [isOpen, allPersonnel, periods]);

  // Reset UI filters/notice only when the modal opens fresh
  useEffect(() => {
    if (!isOpen) {
      setExpandedGroupIds({});
      return;
    }
    setApprovedNameGroupIds({});
    setSearchQuery('');
    setIssueFilter('all');
    setCategoryFilter('all');
    setInlineNotice(null);
  }, [isOpen]);

  // Re-initialize field selections when report recalculates (e.g. on open or right after applying updates)
  useEffect(() => {
    if (!isOpen || !report) return;

    const initialSelections: SyncSelectionMap = {};
    report.personsWithIssues.forEach(person => {
      person.discrepancies.forEach(disc => {
        const key = makeSelectionKey(person.groupId, disc.fieldKey);
        if (disc.kind === 'missing' && disc.distinctOptions.length === 1) {
          initialSelections[key] = {
            enabled: false,
            selectedOptionKey: disc.distinctOptions[0].optionKey
          };
        } else {
          initialSelections[key] = {
            enabled: false,
            selectedOptionKey: ''
          };
        }
      });
    });

    setSelections(initialSelections);
    setExpandedGroupIds(prev => {
      if (Object.keys(prev).length > 0) return prev;
      const initialExpanded: Record<string, boolean> = {};
      report.personsWithIssues.slice(0, 5).forEach(person => {
        initialExpanded[person.groupId] = true;
      });
      return initialExpanded;
    });
  }, [isOpen, report]);

  const approvedSet = useMemo(() => {
    const set = new Set<string>();
    Object.entries(approvedNameGroupIds).forEach(([gid, val]) => {
      if (val) set.add(gid);
    });
    return set;
  }, [approvedNameGroupIds]);

  const filteredPersons = useMemo(() => {
    if (!report) return [];
    const q = searchQuery.trim().toLowerCase();

    return report.personsWithIssues.filter(person => {
      if (issueFilter === 'conflict' && person.conflictCount === 0) return false;
      if (issueFilter === 'missing_only' && (person.missingCount === 0 || person.conflictCount > 0)) return false;
      if (issueFilter === 'name_approval' && !person.requiresNameApproval) return false;

      if (categoryFilter !== 'all') {
        const hasCat = person.discrepancies.some(d => d.category === categoryFilter);
        if (!hasCat) return false;
      }

      if (q) {
        const nameMatch = matchPersianString(person.displayName, q);
        const recMatch = person.records.some(r => (
          matchPersianString(r.record.attendanceCode, q) ||
          matchPersianString(r.record.employeeCode, q) ||
          matchPersianString(r.record.nationalId, q) ||
          matchPersianString(r.record.mobile, q)
        ));
        if (!nameMatch && !recMatch) return false;
      }

      return true;
    });
  }, [report, searchQuery, issueFilter, categoryFilter]);

  // Compute live count of ready-to-apply selections
  const liveApplyStats = useMemo(() => {
    if (!report) return { fieldsCount: 0, personsCount: 0, recordsCount: 0 };
    let fieldsCount = 0;
    const touchedPersons = new Set<string>();
    const touchedRecords = new Set<string>();

    for (const person of report.personsWithIssues) {
      if (person.requiresNameApproval && !approvedSet.has(person.groupId)) continue;
      for (const disc of person.discrepancies) {
        const sel = selections[makeSelectionKey(person.groupId, disc.fieldKey)];
        if (!sel || !sel.enabled || !sel.selectedOptionKey) continue;
        let affectsAny = false;
        for (const recWrap of person.records) {
          const snap = disc.valuesByPeriod[recWrap.periodId];
          if (!snap || snap.isEmpty || snap.canonicalKey !== sel.selectedOptionKey) {
            touchedRecords.add(recWrap.record.id);
            affectsAny = true;
          }
        }
        if (affectsAny) {
          fieldsCount += 1;
          touchedPersons.add(person.groupId);
        }
      }
    }

    return {
      fieldsCount,
      personsCount: touchedPersons.size,
      recordsCount: touchedRecords.size
    };
  }, [report, selections, approvedSet]);

  if (!isOpen || !report) return null;

  const isPersonUnlocked = (person: MatchedPersonReport) =>
    !person.requiresNameApproval || Boolean(approvedNameGroupIds[person.groupId]);

  const toggleExpandPerson = (groupId: string) => {
    setExpandedGroupIds(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const toggleExpandAllVisible = (expand: boolean) => {
    setExpandedGroupIds(prev => {
      const next = { ...prev };
      filteredPersons.forEach(p => {
        next[p.groupId] = expand;
      });
      return next;
    });
  };

  const toggleNameApproval = (groupId: string) => {
    setInlineNotice(null);
    setApprovedNameGroupIds(prev => ({ ...prev, [groupId]: !prev[groupId] }));
  };

  const toggleFieldChecked = (person: MatchedPersonReport, disc: FieldDiscrepancyItem) => {
    if (!isPersonUnlocked(person)) return;
    setInlineNotice(null);
    const key = makeSelectionKey(person.groupId, disc.fieldKey);
    setSelections(prev => {
      const cur = prev[key] || {
        enabled: false,
        selectedOptionKey: disc.kind === 'missing' ? disc.distinctOptions[0]?.optionKey || '' : ''
      };
      // For a conflict without a chosen option yet, warn politely instead of checking an empty choice
      if (!cur.enabled && disc.kind === 'conflict' && !cur.selectedOptionKey) {
        setInlineNotice({
          type: 'warning',
          text: `برای فیلد «${disc.label}» (${person.displayName}) ابتدا از ستون «مقدار صحیح»، گزینه درست را انتخاب کنید.`
        });
        return prev;
      }
      return {
        ...prev,
        [key]: {
          ...cur,
          enabled: !cur.enabled,
          selectedOptionKey:
            cur.selectedOptionKey || (disc.kind === 'missing' ? disc.distinctOptions[0]?.optionKey || '' : '')
        }
      };
    });
  };

  const chooseConflictOption = (person: MatchedPersonReport, disc: FieldDiscrepancyItem, optionKey: string) => {
    if (!isPersonUnlocked(person)) return;
    setInlineNotice(null);
    const key = makeSelectionKey(person.groupId, disc.fieldKey);
    setSelections(prev => ({
      ...prev,
      [key]: {
        enabled: true,
        selectedOptionKey: optionKey
      }
    }));
  };

  const selectAllMissingForPerson = (person: MatchedPersonReport, enable: boolean) => {
    if (!isPersonUnlocked(person)) return;
    setInlineNotice(null);
    setSelections(prev => {
      const next = { ...prev };
      person.discrepancies.forEach(disc => {
        const key = makeSelectionKey(person.groupId, disc.fieldKey);
        if (enable) {
          if (disc.kind === 'missing' && disc.distinctOptions[0]) {
            next[key] = {
              enabled: true,
              selectedOptionKey: disc.distinctOptions[0].optionKey
            };
          }
        } else {
          if (next[key]) {
            next[key] = { ...next[key], enabled: false };
          }
        }
      });
      return next;
    });
  };

  const selectAllMissingGlobal = () => {
    setInlineNotice(null);
    setSelections(prev => {
      const next = { ...prev };
      filteredPersons.forEach(person => {
        if (!isPersonUnlocked(person)) return;
        person.discrepancies.forEach(disc => {
          if (categoryFilter !== 'all' && disc.category !== categoryFilter) return;
          if (disc.kind === 'missing' && disc.distinctOptions[0]) {
            const key = makeSelectionKey(person.groupId, disc.fieldKey);
            next[key] = {
              enabled: true,
              selectedOptionKey: disc.distinctOptions[0].optionKey
            };
          }
        });
      });
      return next;
    });
  };

  const clearAllSelections = () => {
    setInlineNotice(null);
    setSelections(prev => {
      const next: SyncSelectionMap = {};
      Object.keys(prev).forEach(k => {
        const entry = prev[k];
        if (entry) {
          next[k] = { enabled: false, selectedOptionKey: entry.selectedOptionKey };
        }
      });
      return next;
    });
  };

  const handleApply = () => {
    if (liveApplyStats.fieldsCount === 0) {
      setInlineNotice({
        type: 'warning',
        text: 'هیچ فیلدی برای یکسان‌سازی انتخاب نشده است. ابتدا تیک موارد مورد نظر را فعال کنید.'
      });
      return;
    }

    const result = applyPersonnelCrossPeriodSelections(
      allPersonnel,
      report.personsWithIssues,
      approvedSet,
      selections
    );

    if (result.updatedRecordsCount === 0) {
      setInlineNotice({
        type: 'warning',
        text: 'تغییری برای اعمال یافت نشد.'
      });
      return;
    }

    onApplyUpdates(result.updatedPersonnel, {
      updatedRecordsCount: result.updatedRecordsCount,
      updatedFieldsCount: result.updatedFieldsCount,
      updatedPersonsCount: result.updatedPersonsCount
    });
    setInlineNotice({
      type: 'success',
      text: `یکسان‌سازی با موفقیت انجام شد: ${toPersianDigits(result.updatedFieldsCount)} فیلد در ${toPersianDigits(result.updatedRecordsCount)} پرونده پرسنلی (${toPersianDigits(result.updatedPersonsCount)} نفر) به‌روزرسانی شد.`
    });
  };

  const getPersonSelectedCount = (person: MatchedPersonReport) => {
    if (!isPersonUnlocked(person)) return 0;
    return person.discrepancies.reduce((acc, disc) => {
      const sel = selections[makeSelectionKey(person.groupId, disc.fieldKey)];
      return acc + (sel?.enabled && sel?.selectedOptionKey ? 1 : 0);
    }, 0);
  };

  const modalContent = (
    <div
      className="fixed inset-0 overflow-y-auto z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-2 sm:p-4 font-sans"
      dir="rtl"
    >
      <div className="bg-slate-900 border border-slate-800 rounded-2xl sm:rounded-3xl shadow-2xl w-full max-w-6xl max-h-[92vh] flex flex-col overflow-hidden text-right">
        {/* Header */}
        <div className="px-4 sm:px-6 py-4 border-b border-slate-800 bg-slate-950/80 flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-3 min-w-0">
            <div className="p-2.5 rounded-2xl bg-indigo-500/15 border border-indigo-500/30 text-indigo-400 shrink-0 mt-0.5">
              <GitCompareArrows className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-black text-slate-100">
                گزارش مغایرت و یکسان‌سازی پرونده پرسنل بین دوره‌های مالی
              </h2>
              <p className="text-[11px] sm:text-xs text-slate-400 mt-1 leading-relaxed">
                تطبیق هوشمند به ترتیب بر اساس کد تردد، کد ملی، کد پرسنلی و (در صورت نبود، با تأیید شما) نام و نام خانوادگی در{' '}
                <span className="text-slate-200 font-bold">{toPersianDigits(report.periods.length)} دوره مالی</span>.
                فقط فیلدهایی که تیک بزنید اصلاح می‌شوند و کد پرسنلی و اطلاعات قراردادی/حقوقی هر دوره دست‌نخورده می‌ماند.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-slate-400 hover:text-slate-100 transition-colors cursor-pointer shrink-0"
            title="بستن"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* KPI Summary Strip */}
        <div className="px-4 sm:px-6 py-3 border-b border-slate-800/80 bg-slate-900/95 shrink-0">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl px-3 py-2 min-w-0">
              <div className="text-[10px] text-slate-400 font-bold truncate">افراد دارای نقص / مغایرت</div>
              <div className="flex flex-wrap items-baseline gap-1.5 mt-0.5 min-w-0">
                <span dir="ltr" className="text-sm font-black text-slate-100 font-mono tabular-nums">
                  {toPersianDigits(report.personsWithIssues.length)}
                </span>
                <span className="text-[10px] text-slate-500">
                  از {toPersianDigits(report.totalMatchedPersons)} نفر مشترک
                </span>
              </div>
            </div>
            <div className="bg-slate-950/80 border border-cyan-500/20 rounded-xl px-3 py-2 min-w-0">
              <div className="text-[10px] text-cyan-400 font-bold truncate">فیلدهای خالی قابل تکمیل</div>
              <div className="flex flex-wrap items-baseline gap-1.5 mt-0.5 min-w-0">
                <span dir="ltr" className="text-sm font-black text-cyan-300 font-mono tabular-nums">
                  {toPersianDigits(report.totalMissingFields)}
                </span>
                <span className="text-[10px] text-slate-500">آیتم</span>
              </div>
            </div>
            <div className="bg-slate-950/80 border border-rose-500/20 rounded-xl px-3 py-2 min-w-0">
              <div className="text-[10px] text-rose-400 font-bold truncate">فیلدهای دارای مغایرت مقدار</div>
              <div className="flex flex-wrap items-baseline gap-1.5 mt-0.5 min-w-0">
                <span dir="ltr" className="text-sm font-black text-rose-300 font-mono tabular-nums">
                  {toPersianDigits(report.totalConflictFields)}
                </span>
                <span className="text-[10px] text-slate-500">نیازمند انتخاب</span>
              </div>
            </div>
            <div className="bg-slate-950/80 border border-amber-500/20 rounded-xl px-3 py-2 min-w-0">
              <div className="text-[10px] text-amber-400 font-bold truncate">موارد نیازمند تأیید هویت</div>
              <div className="flex flex-wrap items-baseline gap-1.5 mt-0.5 min-w-0">
                <span dir="ltr" className="text-sm font-black text-amber-300 font-mono tabular-nums">
                  {toPersianDigits(report.pendingNameMatchCount)}
                </span>
                <span className="text-[10px] text-slate-500">نفر</span>
              </div>
            </div>
            <div className="col-span-2 lg:col-span-1 bg-emerald-950/40 border border-emerald-500/30 rounded-xl px-3 py-2 min-w-0">
              <div className="text-[10px] text-emerald-400 font-bold truncate">انتخاب‌شده آماده اعمال</div>
              <div className="flex flex-wrap items-baseline gap-1.5 mt-0.5 min-w-0">
                <span dir="ltr" className="text-sm font-black text-emerald-300 font-mono tabular-nums">
                  {toPersianDigits(liveApplyStats.fieldsCount)}
                </span>
                <span className="text-[10px] text-emerald-400/80">
                  فیلد ({toPersianDigits(liveApplyStats.personsCount)} نفر)
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Inline Notice */}
        {inlineNotice && (
          <div
            className={`mx-4 sm:mx-6 mt-3 px-3.5 py-2.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 shrink-0 ${
              inlineNotice.type === 'success'
                ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-200'
                : 'bg-amber-950/60 border-amber-500/40 text-amber-200'
            }`}
          >
            <div className="flex items-center gap-2">
              {inlineNotice.type === 'success' ? (
                <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 text-amber-400 shrink-0" />
              )}
              <span>{inlineNotice.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setInlineNotice(null)}
              className="text-slate-400 hover:text-slate-100 cursor-pointer"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Filter & Bulk Actions Bar */}
        {report.personsWithIssues.length > 0 && (
          <div className="px-4 sm:px-6 py-3 border-b border-slate-800/80 bg-slate-900/70 space-y-2.5 shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {/* Search */}
              <div className="relative flex-grow min-w-[200px]">
                <Search className="h-3.5 w-3.5 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  placeholder="جستجوی نام، کد تردد، کد ملی، کد پرسنلی یا موبایل..."
                  className="w-full pr-8 pl-3 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                />
              </div>

              {/* Category Select */}
              <div className="flex items-center gap-1.5">
                <Filter className="h-3.5 w-3.5 text-slate-400" />
                <select
                  value={categoryFilter}
                  onChange={e => setCategoryFilter(e.target.value as 'all' | PersonnelSyncCategoryId)}
                  className="px-2.5 py-1.5 bg-slate-950 border border-slate-800 rounded-xl text-xs font-bold text-slate-200 focus:outline-none focus:border-indigo-500 cursor-pointer"
                >
                  <option value="all">همه دسته‌های اطلاعاتی</option>
                  {PERSONNEL_SYNC_CATEGORIES.map(cat => (
                    <option key={cat.id} value={cat.id}>
                      {cat.label}
                    </option>
                  ))}
                </select>
              </div>

              {/* Quick Bulk Actions */}
              <div className="flex flex-wrap items-center gap-1.5 mr-auto">
                <button
                  type="button"
                  onClick={selectAllMissingGlobal}
                  className="px-3 py-1.5 rounded-xl bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/30 text-cyan-300 text-[11px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                  title="انتخاب خودکار تمام فیلدهای خالی (بدون مغایرت) برای افراد تأییدشده در فهرست فعلی"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>انتخاب همه فیلدهای خالی</span>
                </button>
                <button
                  type="button"
                  onClick={clearAllSelections}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 text-[11px] font-bold transition-colors cursor-pointer"
                >
                  لغو همه انتخاب‌ها
                </button>
                <button
                  type="button"
                  onClick={() => toggleExpandAllVisible(true)}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-slate-200 text-[11px] font-bold transition-colors cursor-pointer"
                >
                  باز کردن همه
                </button>
                <button
                  type="button"
                  onClick={() => toggleExpandAllVisible(false)}
                  className="px-2.5 py-1.5 rounded-xl bg-slate-950 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-slate-200 text-[11px] font-bold transition-colors cursor-pointer"
                >
                  بستن همه
                </button>
              </div>
            </div>

            {/* Issue Type Filter Tabs */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: `همه (${toPersianDigits(report.personsWithIssues.length)})` },
                  {
                    id: 'conflict',
                    label: `دارای مغایرت (${toPersianDigits(
                      report.personsWithIssues.filter(p => p.conflictCount > 0).length
                    )})`
                  },
                  {
                    id: 'missing_only',
                    label: `فقط فیلد خالی (${toPersianDigits(
                      report.personsWithIssues.filter(p => p.missingCount > 0 && p.conflictCount === 0).length
                    )})`
                  },
                  {
                    id: 'name_approval',
                    label: `نیازمند تأیید هویت (${toPersianDigits(report.pendingNameMatchCount)})`
                  }
                ] as const
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setIssueFilter(tab.id)}
                  className={`px-3 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                    issueFilter === tab.id
                      ? 'bg-indigo-600 text-white border-indigo-500 shadow-sm'
                      : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-slate-200 hover:bg-slate-800/70'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Scrollable Report Body */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-3 bg-slate-950/40">
          {report.periods.length < 2 ? (
            <div className="text-center py-14 space-y-2">
              <Users className="h-10 w-10 text-slate-600 mx-auto" />
              <div className="text-sm font-black text-slate-300">
                حداقل دو دوره مالی برای مقایسه لازم است
              </div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                در حال حاضر تنها یک دوره مالی ثبت شده است. پس از ایجاد دوره جدید و وجود پرونده‌های مشترک، مغایرت‌ها و نواقص در اینجا نمایش داده می‌شود.
              </p>
            </div>
          ) : report.personsWithIssues.length === 0 ? (
            <div className="text-center py-14 space-y-2.5">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-400 flex items-center justify-center mx-auto">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <div className="text-sm font-black text-emerald-300">
                هیچ مغایرت یا نقص پرونده‌ای بین دوره‌ها یافت نشد
              </div>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {report.totalMatchedPersons > 0
                  ? `اطلاعات پرونده تمام ${toPersianDigits(report.totalMatchedPersons)} پرسنل مشترک بین دوره‌ها کاملاً یکسان و تکمیل است.`
                  : 'هیچ پرسنل مشترکی بین دوره‌های مختلف یافت نشد.'}
              </p>
            </div>
          ) : filteredPersons.length === 0 ? (
            <div className="text-center py-12 text-xs text-slate-400">
              موردی مطابق فیلتر یا جستجوی فعلی یافت نشد.
            </div>
          ) : (
            filteredPersons.map(person => {
              const isExpanded = Boolean(expandedGroupIds[person.groupId]);
              const unlocked = isPersonUnlocked(person);
              const selectedCount = getPersonSelectedCount(person);
              const visibleDiscrepancies =
                categoryFilter === 'all'
                  ? person.discrepancies
                  : person.discrepancies.filter(d => d.category === categoryFilter);

              return (
                <div
                  key={person.groupId}
                  className={`rounded-2xl border overflow-hidden transition-colors ${
                    person.requiresNameApproval && !unlocked
                      ? 'bg-slate-900/95 border-amber-500/40'
                      : selectedCount > 0
                        ? 'bg-slate-900/95 border-emerald-500/40'
                        : 'bg-slate-900/90 border-slate-800'
                  }`}
                >
                  {/* Person Card Header */}
                  <div
                    onClick={() => toggleExpandPerson(person.groupId)}
                    className="px-4 py-3 flex flex-wrap items-center justify-between gap-2.5 cursor-pointer hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      <span className="p-1 rounded-lg bg-slate-800 text-slate-300">
                        {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                      </span>
                      <span className="text-sm font-black text-slate-100">{person.displayName}</span>

                      {/* Match Type Badge */}
                      {person.requiresNameApproval ? (
                        <span
                          className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold border flex items-center gap-1 ${
                            unlocked
                              ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
                              : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                          }`}
                        >
                          <UserCheck className="h-3 w-3" />
                          {unlocked ? 'تطبیق هویت تأیید شد' : person.matchBadgeLabel}
                        </span>
                      ) : person.matchType === 'attendanceCode' ? (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-indigo-500/15 border border-indigo-500/30 text-indigo-300">
                          تطبیق با کد تردد
                        </span>
                      ) : person.matchType === 'nationalId' ? (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-emerald-500/10 border border-emerald-500/25 text-emerald-300">
                          تطبیق با کد ملی
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-bold bg-cyan-500/10 border border-cyan-500/25 text-cyan-300">
                          تطبیق با کد پرسنلی
                        </span>
                      )}

                      {/* Periods Presence */}
                      <div className="flex flex-wrap items-center gap-1">
                        {person.records.map(r => (
                          <span
                            key={r.record.id}
                            className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-slate-950 border border-slate-800 text-slate-300"
                          >
                            {toPersianDigits(r.periodName)}
                            {r.record.attendanceCode ? (
                              <span className="text-indigo-400 mr-1 font-mono">
                                (تردد {toPersianDigits(r.record.attendanceCode)})
                              </span>
                            ) : r.record.employeeCode ? (
                              <span className="text-slate-500 mr-1 font-mono">
                                (کد {toPersianDigits(r.record.employeeCode)})
                              </span>
                            ) : null}
                          </span>
                        ))}
                      </div>
                    </div>

                    {/* Issue Counts */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      {person.missingCount > 0 && (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-cyan-500/15 text-cyan-300 border border-cyan-500/25">
                          {toPersianDigits(person.missingCount)} فیلد خالی
                        </span>
                      )}
                      {person.conflictCount > 0 && (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-rose-500/15 text-rose-300 border border-rose-500/25">
                          {toPersianDigits(person.conflictCount)} مغایرت
                        </span>
                      )}
                      {selectedCount > 0 && (
                        <span className="px-2 py-0.5 rounded-lg text-[10px] font-extrabold bg-emerald-600 text-white">
                          {toPersianDigits(selectedCount)} انتخاب‌شده
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Expanded Details */}
                  {isExpanded && (
                    <div className="border-t border-slate-800 p-3.5 sm:p-4 space-y-3 bg-slate-950/50">
                      {/* Name-match verification banner */}
                      {person.requiresNameApproval && (
                        <div
                          className={`rounded-xl border p-3 space-y-2.5 ${
                            unlocked
                              ? 'bg-emerald-950/30 border-emerald-500/30'
                              : 'bg-amber-950/40 border-amber-500/40'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-1">
                              <div className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                                <AlertTriangle className="h-4 w-4 shrink-0" />
                                <span>
                                  {person.approvalReason === 'attendanceCodeNameMismatch'
                                    ? 'کد تردد یکسان با نام متفاوت (احتمال بازتخصیص کد دستگاه — نیازمند تأیید)'
                                    : 'تطبیق بر اساس نام و نام خانوادگی (نیازمند تأیید هویت قبل از اصلاح)'}
                                </span>
                              </div>
                              <p className="text-[11px] text-slate-300">
                                {person.approvalReason === 'attendanceCodeNameMismatch'
                                  ? 'کد تردد این پرونده‌ها در دوره‌های مختلف یکسان است اما نام ثبت‌شده تفاوت دارد (ممکن است پس از ترک کار به پرسنل جدید داده شده باشد). لطفاً مشخصات زیر را بررسی و فقط در صورت یکی بودن فرد، تیک تأیید را بزنید:'
                                  : 'به دلیل نبود کد تردد، کد ملی یا کد پرسنلی مشترک در یکی از دوره‌ها، این پرونده‌ها صرفاً از روی تشابه نام به هم متصل شده‌اند. لطفاً مشخصات زیر را بررسی و در صورت یکی بودن فرد، تیک تأیید را بزنید:'}
                              </p>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                            {person.records.map(r => (
                              <div
                                key={r.record.id}
                                className="rounded-lg bg-slate-950/90 border border-slate-800 p-2.5 text-[11px] space-y-1"
                              >
                                <div className="font-black text-indigo-300 flex items-center justify-between gap-2">
                                  <span>{toPersianDigits(r.periodName)}</span>
                                  <span className="text-[10px] font-mono text-slate-400">
                                    کد پرسنلی: {toPersianDigits(r.record.employeeCode || '—')}
                                  </span>
                                </div>
                                <div className="text-slate-200 font-bold">
                                  نام: {r.record.fullName || `${r.record.firstName || ''} ${r.record.lastName || ''}`.trim() || '—'}
                                  {r.record.fatherName ? ` (فرزند ${r.record.fatherName})` : ''}
                                </div>
                                <div className="text-slate-400 flex flex-wrap gap-x-3 gap-y-0.5">
                                  <span>کد تردد: {toPersianDigits(r.record.attendanceCode || 'ثبت نشده')}</span>
                                  <span>کد ملی: {toPersianDigits(r.record.nationalId || 'ثبت نشده')}</span>
                                  <span>موبایل: {toPersianDigits(r.record.mobile || 'ثبت نشده')}</span>
                                </div>
                                {r.record.role && (
                                  <div className="text-slate-500">سمت: {r.record.role}</div>
                                )}
                              </div>
                            ))}
                          </div>

                          <label className="inline-flex items-center gap-2 pt-1 cursor-pointer select-none">
                            <input
                              type="checkbox"
                              checked={unlocked}
                              onChange={() => toggleNameApproval(person.groupId)}
                              className="h-4 w-4 rounded border-amber-500/60 bg-slate-900 text-emerald-500 focus:ring-emerald-500 cursor-pointer"
                            />
                            <span className="text-xs font-extrabold text-slate-100">
                              تأیید می‌کنم این پرونده‌ها متعلق به یک شخص واحد هستند و مجوز یکسان‌سازی آن‌ها را می‌دهم
                            </span>
                          </label>
                        </div>
                      )}

                      {/* Person-level quick controls */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="text-[11px] text-slate-400">
                          {unlocked
                            ? 'برای هر ردیف می‌توانید انتخاب کنید اصلاح شود یا خیر؛ در موارد مغایرت روی مقدار صحیح کلیک کنید.'
                            : 'برای انتخاب و اصلاح فیلدهای این فرد، ابتدا تیک تأیید هویت در کادر بالا را فعال کنید.'}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!unlocked || person.missingCount === 0}
                            onClick={() => selectAllMissingForPerson(person, true)}
                            className="px-2.5 py-1 rounded-lg bg-cyan-500/15 hover:bg-cyan-500/25 disabled:opacity-40 disabled:cursor-not-allowed border border-cyan-500/30 text-cyan-300 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            انتخاب فیلدهای خالی این فرد ({toPersianDigits(person.missingCount)})
                          </button>
                          <button
                            type="button"
                            disabled={!unlocked || selectedCount === 0}
                            onClick={() => selectAllMissingForPerson(person, false)}
                            className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed border border-slate-700 text-slate-300 text-[11px] font-bold transition-colors cursor-pointer"
                          >
                            لغو انتخاب‌های این فرد
                          </button>
                        </div>
                      </div>

                      {/* Discrepancy Table */}
                      <div
                        className={`overflow-x-auto rounded-xl border border-slate-800 ${
                          !unlocked ? 'opacity-50 pointer-events-none select-none' : ''
                        }`}
                      >
                        <table className="w-full text-right border-collapse text-xs">
                          <thead>
                            <tr className="bg-slate-900/95 border-b border-slate-800 text-[11px] text-slate-400">
                              <th className="py-2.5 px-3 w-12 text-center font-extrabold">اعمال</th>
                              <th className="py-2.5 px-3 min-w-[160px] font-extrabold">فیلد پرونده</th>
                              {person.records.map(r => (
                                <th key={r.record.id} className="py-2.5 px-3 min-w-[140px] font-extrabold">
                                  {toPersianDigits(r.periodName)}
                                </th>
                              ))}
                              <th className="py-2.5 px-3 min-w-[230px] font-extrabold text-indigo-300">
                                مقدار صحیح جهت یکسان‌سازی
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/80">
                            {visibleDiscrepancies.map(disc => {
                              const selKey = makeSelectionKey(person.groupId, disc.fieldKey);
                              const sel = selections[selKey] || {
                                enabled: false,
                                selectedOptionKey:
                                  disc.kind === 'missing' ? disc.distinctOptions[0]?.optionKey || '' : ''
                              };
                              const isChecked = Boolean(sel.enabled && sel.selectedOptionKey);

                              return (
                                <tr
                                  key={String(disc.fieldKey)}
                                  className={`transition-colors ${
                                    isChecked
                                      ? 'bg-emerald-950/20'
                                      : disc.kind === 'conflict'
                                        ? 'bg-rose-950/10 hover:bg-slate-900/60'
                                        : 'bg-slate-950/40 hover:bg-slate-900/60'
                                  }`}
                                >
                                  {/* Apply Checkbox */}
                                  <td className="py-2.5 px-3 text-center align-top">
                                    <button
                                      type="button"
                                      onClick={() => toggleFieldChecked(person, disc)}
                                      className={`p-1 rounded-lg transition-colors cursor-pointer ${
                                        isChecked
                                          ? 'text-emerald-400 hover:text-emerald-300'
                                          : 'text-slate-500 hover:text-slate-200'
                                      }`}
                                      title={isChecked ? 'لغو اصلاح این فیلد' : 'انتخاب این فیلد جهت اصلاح'}
                                    >
                                      {isChecked ? (
                                        <CheckSquare className="h-4.5 w-4.5" />
                                      ) : (
                                        <Square className="h-4.5 w-4.5" />
                                      )}
                                    </button>
                                  </td>

                                  {/* Field Label + Kind */}
                                  <td className="py-2.5 px-3 align-top">
                                    <div className="font-bold text-slate-100">{disc.label}</div>
                                    <div className="flex flex-wrap items-center gap-1 mt-1">
                                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 text-[9.5px] font-bold">
                                        {CATEGORY_LABEL_MAP[disc.category]}
                                      </span>
                                      {disc.kind === 'conflict' ? (
                                        <span className="px-1.5 py-0.5 rounded bg-rose-500/15 text-rose-300 border border-rose-500/25 text-[9.5px] font-extrabold">
                                          مغایرت مقدار
                                        </span>
                                      ) : (
                                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/25 text-[9.5px] font-extrabold">
                                          خالی در {toPersianDigits(disc.missingPeriodCount)} دوره
                                        </span>
                                      )}
                                    </div>
                                  </td>

                                  {/* Period Values */}
                                  {person.records.map(r => {
                                    const snap = disc.valuesByPeriod[r.periodId];
                                    const matchesSelected =
                                      Boolean(sel.selectedOptionKey) &&
                                      snap &&
                                      !snap.isEmpty &&
                                      snap.canonicalKey === sel.selectedOptionKey;

                                    return (
                                      <td key={r.record.id} className="py-2.5 px-3 align-top">
                                        {!snap || snap.isEmpty ? (
                                          <span className="inline-block px-2 py-1 rounded-lg border border-dashed border-slate-700 text-slate-500 text-[11px]">
                                            ثبت نشده
                                          </span>
                                        ) : (
                                          <div
                                            className={`px-2 py-1 rounded-lg text-[11px] font-bold break-words leading-relaxed border ${
                                              matchesSelected && isChecked
                                                ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-200'
                                                : 'bg-slate-900 border-slate-800 text-slate-200'
                                            }`}
                                          >
                                            {snap.displayValue}
                                          </div>
                                        )}
                                      </td>
                                    );
                                  })}

                                  {/* Target Correct Value Picker */}
                                  <td className="py-2.5 px-3 align-top">
                                    {disc.kind === 'missing' && disc.distinctOptions[0] ? (
                                      <button
                                        type="button"
                                        onClick={() => toggleFieldChecked(person, disc)}
                                        className={`w-full text-right px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer ${
                                          isChecked
                                            ? 'bg-emerald-500/15 border-emerald-500/45 text-emerald-200'
                                            : 'bg-slate-900/90 border-slate-800 text-slate-300 hover:border-cyan-500/40'
                                        }`}
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <span className="text-[11px] font-bold break-words leading-relaxed">
                                            {disc.distinctOptions[0].displayValue}
                                          </span>
                                          {isChecked && <Check className="h-3.5 w-3.5 text-emerald-400 shrink-0 mt-0.5" />}
                                        </div>
                                        <div className="text-[10px] text-slate-400 mt-0.5">
                                          منبع: {disc.distinctOptions[0].sourcePeriodNames.map(toPersianDigits).join('، ')}
                                        </div>
                                      </button>
                                    ) : (
                                      <div className="space-y-1.5">
                                        {disc.distinctOptions.map(opt => {
                                          const isChosen = sel.selectedOptionKey === opt.optionKey;
                                          return (
                                            <button
                                              key={opt.optionKey}
                                              type="button"
                                              onClick={() => chooseConflictOption(person, disc, opt.optionKey)}
                                              className={`w-full text-right px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer ${
                                                isChosen && isChecked
                                                  ? 'bg-emerald-500/20 border-emerald-400 text-emerald-100 shadow-sm'
                                                  : isChosen
                                                    ? 'bg-indigo-500/15 border-indigo-400/50 text-indigo-100'
                                                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:border-indigo-500/40 hover:bg-slate-800/80'
                                              }`}
                                            >
                                              <div className="flex items-start justify-between gap-2">
                                                <div className="flex items-start gap-1.5 min-w-0">
                                                  <span
                                                    className={`mt-0.5 h-3.5 w-3.5 rounded-full border flex items-center justify-center shrink-0 ${
                                                      isChosen
                                                        ? 'border-emerald-400 bg-emerald-500 text-slate-950'
                                                        : 'border-slate-600'
                                                    }`}
                                                  >
                                                    {isChosen && <Check className="h-2.5 w-2.5 stroke-[3]" />}
                                                  </span>
                                                  <span className="text-[11px] font-bold break-words leading-relaxed">
                                                    {opt.displayValue}
                                                  </span>
                                                </div>
                                              </div>
                                              <div className="text-[10px] text-slate-400 mt-0.5 pr-5">
                                                ثبت‌شده در: {opt.sourcePeriodNames.map(toPersianDigits).join('، ')}
                                              </div>
                                            </button>
                                          );
                                        })}
                                        {!sel.selectedOptionKey && (
                                          <div className="text-[10px] text-rose-400 font-bold">
                                            مقدار صحیح را انتخاب کنید (یا بدون تیک رها کنید تا تغییری نکند)
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Sticky Footer */}
        <div className="px-4 sm:px-6 py-3.5 border-t border-slate-800 bg-slate-950/90 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              {liveApplyStats.fieldsCount > 0 ? (
                <>
                  آماده اعمال <strong className="text-emerald-300">{toPersianDigits(liveApplyStats.fieldsCount)} فیلد</strong> در{' '}
                  <strong className="text-emerald-300">{toPersianDigits(liveApplyStats.recordsCount)} پرونده</strong> (
                  {toPersianDigits(liveApplyStats.personsCount)} نفر) — بدون تغییر در کد پرسنلی و مبالغ قراردادی
                </>
              ) : (
                'فیلدهای مورد نظر خود را تیک بزنید (یا در موارد مغایرت، گزینه صحیح را انتخاب کنید) و سپس اعمال را بزنید.'
              )}
            </span>
          </div>

          <div className="flex items-center gap-2 mr-auto">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-bold transition-colors cursor-pointer"
            >
              بستن
            </button>
            <button
              type="button"
              disabled={liveApplyStats.fieldsCount === 0}
              onClick={handleApply}
              className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 disabled:border disabled:border-slate-700 disabled:cursor-not-allowed text-white text-xs font-black flex items-center gap-1.5 shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
            >
              <CheckCircle2 className="h-4 w-4" />
              <span>
                اعمال یکسان‌سازی انتخاب‌شده
                {liveApplyStats.fieldsCount > 0 ? ` (${toPersianDigits(liveApplyStats.fieldsCount)})` : ''}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(modalContent, document.body);
};
