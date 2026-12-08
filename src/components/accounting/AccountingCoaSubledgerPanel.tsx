/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Chart of Accounts (4-Level Hierarchy) & Subledgers Panel.
 */

import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Layers,
  Plus,
  Edit3,
  RefreshCw,
  Search,
  Sparkles,
  CheckCircle2,
  XCircle,
  Link2,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  ACCOUNT_CATEGORY_LABELS_FA,
  ACCOUNT_LEVEL_LABELS_FA,
  ACCOUNT_NATURE_LABELS_FA,
  SUBLEDGER_TYPE_LABELS_FA,
  type AccAccount,
  type AccSubledger,
  type AccSubledgerType,
  type AccountCategory,
  type AccountLevel,
  type AccountNature,
} from '../../shared/accounting';
import {
  saveAccount,
  saveSubledger,
  seedDefaultCoa,
  syncErpSubledgers,
} from '../../services/accountingService';
import { matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  subledgers: AccSubledger[];
  onRefresh: () => Promise<void>;
}

export const AccountingCoaSubledgerPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  accounts,
  subledgers,
  onRefresh,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<'coa' | 'subledgers'>('coa');
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [subTypeFilter, setSubTypeFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);

  // Account Modal
  const [accModalOpen, setAccModalOpen] = useState(false);
  const [editingAcc, setEditingAcc] = useState<AccAccount | null>(null);
  const [accCode, setAccCode] = useState('');
  const [accTitle, setAccTitle] = useState('');
  const [accLevel, setAccLevel] = useState<AccountLevel>(3);
  const [accParentId, setAccParentId] = useState('');
  const [accCategory, setAccCategory] = useState<AccountCategory>('expense');
  const [accNature, setAccNature] = useState<AccountNature>('debit');
  const [accPostable, setAccPostable] = useState(true);
  const [accReqSub, setAccReqSub] = useState(false);
  const [accReqCc, setAccReqCc] = useState(false);
  const [accActive, setAccActive] = useState(true);
  const [accDesc, setAccDesc] = useState('');

  // Subledger Modal
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<AccSubledger | null>(null);
  const [subCode, setSubCode] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [subType, setSubType] = useState<AccSubledgerType>('customer');
  const [subActive, setSubActive] = useState(true);
  const [subNotes, setSubNotes] = useState('');

  const filteredAccounts = useMemo(() => {
    const q = search.trim();
    return accounts.filter((a) => {
      if (catFilter !== 'all' && a.category !== catFilter) return false;
      if (!q) return true;
      return matchPersianString(a.title, q) || matchPersianString(a.code, q);
    });
  }, [accounts, search, catFilter]);

  const filteredSubledgers = useMemo(() => {
    const q = search.trim();
    return subledgers.filter((s) => {
      if (subTypeFilter !== 'all' && s.subledgerType !== subTypeFilter) return false;
      if (!q) return true;
      return matchPersianString(s.title, q) || matchPersianString(s.code, q);
    });
  }, [subledgers, search, subTypeFilter]);

  const openAccountModal = (acc?: AccAccount) => {
    if (acc) {
      setEditingAcc(acc);
      setAccCode(acc.code);
      setAccTitle(acc.title);
      setAccLevel(acc.level);
      setAccParentId(acc.parentId || '');
      setAccCategory(acc.category);
      setAccNature(acc.nature);
      setAccPostable(acc.isPostable);
      setAccReqSub(acc.requiresSubledger);
      setAccReqCc(acc.requiresCostCenter);
      setAccActive(acc.isActive);
      setAccDesc(acc.description || '');
    } else {
      setEditingAcc(null);
      setAccCode('');
      setAccTitle('');
      setAccLevel(3);
      setAccParentId('');
      setAccCategory('expense');
      setAccNature('debit');
      setAccPostable(true);
      setAccReqSub(false);
      setAccReqCc(false);
      setAccActive(true);
      setAccDesc('');
    }
    setAccModalOpen(true);
  };

  const openSubledgerModal = (sub?: AccSubledger) => {
    if (sub) {
      setEditingSub(sub);
      setSubCode(sub.code);
      setSubTitle(sub.title);
      setSubType(sub.subledgerType);
      setSubActive(sub.isActive);
      setSubNotes(sub.notes || '');
    } else {
      setEditingSub(null);
      setSubCode('');
      setSubTitle('');
      setSubType('cost_center');
      setSubActive(true);
      setSubNotes('');
    }
    setSubModalOpen(true);
  };

  const handleSeedCoa = async () => {
    setBusy(true);
    try {
      const res = await seedDefaultCoa(activeBranchId);
      feedback.toast(
        res.inserted > 0
          ? `${toPersianDigits(res.inserted)} حساب استاندارد ایرانی با موفقیت اضافه شد.`
          : 'کدینگ استاندارد قبلاً ایجاد شده است.',
        'success'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ایجاد کدینگ استاندارد', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await saveAccount(
        {
          id: editingAcc?.id,
          code: accCode.trim(),
          title: accTitle.trim(),
          level: accLevel,
          parentId: accLevel === 1 ? null : accParentId || null,
          category: accCategory,
          nature: accNature,
          isPostable: accPostable,
          requiresSubledger: accReqSub,
          requiresCostCenter: accReqCc,
          isActive: accActive,
          description: accDesc.trim() || null,
        },
        activeBranchId
      );
      feedback.toast('حساب با موفقیت ذخیره شد.', 'success');
      setAccModalOpen(false);
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره حساب', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSubledger = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await saveSubledger(
        {
          id: editingSub?.id,
          code: subCode.trim(),
          title: subTitle.trim(),
          subledgerType: subType,
          erpEntityType: editingSub?.erpEntityType ?? null,
          erpEntityId: editingSub?.erpEntityId ?? null,
          isActive: subActive,
          notes: subNotes.trim() || null,
        },
        activeBranchId
      );
      feedback.toast('تفصیلی با موفقیت ذخیره شد.', 'success');
      setSubModalOpen(false);
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره تفصیلی', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncErpEntities = async () => {
    setBusy(true);
    try {
      const entities: Array<{
        erpEntityType: 'customer' | 'supplier' | 'bank' | 'cash' | 'pos' | 'warehouse';
        erpEntityId: string;
        suggestedCode: string;
        title: string;
      }> = [];
      (db.customers || [])
        .filter((c) => !c.periodId || c.periodId === activePeriodId)
        .forEach((c) =>
          entities.push({
            erpEntityType: 'customer',
            erpEntityId: c.id,
            suggestedCode: c.code ? `CUS-${c.code}` : `CUS-${c.id.slice(-6)}`,
            title: c.name,
          })
        );
      (db.suppliers || [])
        .filter((s) => !s.periodId || s.periodId === activePeriodId)
        .forEach((s) =>
          entities.push({
            erpEntityType: 'supplier',
            erpEntityId: s.id,
            suggestedCode: s.accountId ? `SUP-${s.accountId}` : `SUP-${s.id.slice(-6)}`,
            title: s.name,
          })
        );
      (db.bankAccounts || [])
        .filter((b) => !b.periodId || b.periodId === activePeriodId)
        .forEach((b) =>
          entities.push({
            erpEntityType: 'bank',
            erpEntityId: b.id,
            suggestedCode: `BNK-${b.id.slice(-6)}`,
            title: `${b.bankName}${b.accountTitle ? ` — ${b.accountTitle}` : ''}`,
          })
        );
      (db.cashDrawers || [])
        .filter((c) => !c.periodId || c.periodId === activePeriodId)
        .forEach((c) =>
          entities.push({
            erpEntityType: 'cash',
            erpEntityId: c.id,
            suggestedCode: `CSH-${c.id.slice(-6)}`,
            title: c.name,
          })
        );
      (db.posTerminals || [])
        .filter((p) => !p.periodId || p.periodId === activePeriodId)
        .forEach((p) =>
          entities.push({
            erpEntityType: 'pos',
            erpEntityId: p.id,
            suggestedCode: `POS-${p.id.slice(-6)}`,
            title: p.title || p.terminalId || p.id,
          })
        );
      (db.warehouses || [])
        .filter((w) => !w.periodId || w.periodId === activePeriodId)
        .forEach((w) =>
          entities.push({
            erpEntityType: 'warehouse',
            erpEntityId: w.id,
            suggestedCode: `WRH-${w.id.slice(-6)}`,
            title: w.name,
          })
        );

      const res = await syncErpSubledgers(entities, activeBranchId);
      feedback.toast(
        `${toPersianDigits(res.created)} تفصیلی جدید با اتصال شناسه ERP ایجاد شد (${toPersianDigits(res.skipped)} مورد قبلاً متصل بود).`,
        'success'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در همگام‌سازی تفصیلی‌ها', 'error');
    } finally {
      setBusy(false);
    }
  };

  const parentOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.level < accLevel && a.id !== editingAcc?.id)
        .map((a) => ({
          value: a.id,
          label: `${a.code} — ${a.title} (${ACCOUNT_LEVEL_LABELS_FA[a.level]})`,
        })),
    [accounts, accLevel, editingAcc?.id]
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('coa')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              section === 'coa'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>کدینگ حساب‌ها ({toPersianDigits(accounts.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('subledgers')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              section === 'subledgers'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>تفصیلی‌ها و ابعاد ({toPersianDigits(subledgers.length)})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {section === 'coa' ? (
            <>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Sparkles className="w-3.5 h-3.5 text-amber-500" />}
                disabled={busy}
                onClick={handleSeedCoa}
              >
                ایجاد کدینگ استاندارد ایرانی
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => openAccountModal()}
              >
                حساب جدید
              </ErpButton>
            </>
          ) : (
            <>
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="w-3.5 h-3.5 text-emerald-500" />}
                disabled={busy}
                onClick={handleSyncErpEntities}
              >
                اتصال مشتریان/تأمین‌کنندگان/بانک/صندوق ERP
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => openSubledgerModal()}
              >
                تفصیلی جدید
              </ErpButton>
            </>
          )}
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={section === 'coa' ? 'جستجو در کد یا عنوان حساب...' : 'جستجو در کد یا عنوان تفصیلی...'}
            className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          />
        </div>
        {section === 'coa' ? (
          <select
            value={catFilter}
            onChange={(e) => setCatFilter(e.target.value)}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          >
            <option value="all">همه گروه‌های اصلی</option>
            {(Object.keys(ACCOUNT_CATEGORY_LABELS_FA) as AccountCategory[]).map((cat) => (
              <option key={cat} value={cat}>
                {ACCOUNT_CATEGORY_LABELS_FA[cat]}
              </option>
            ))}
          </select>
        ) : (
          <select
            value={subTypeFilter}
            onChange={(e) => setSubTypeFilter(e.target.value)}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white"
          >
            <option value="all">همه انواع تفصیلی</option>
            {(Object.keys(SUBLEDGER_TYPE_LABELS_FA) as AccSubledgerType[]).map((t) => (
              <option key={t} value={t}>
                {SUBLEDGER_TYPE_LABELS_FA[t]}
              </option>
            ))}
          </select>
        )}
      </div>

      {section === 'coa' ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-2.5 px-3 text-right">کد حساب</th>
                  <th className="py-2.5 px-3 text-right">عنوان حساب</th>
                  <th className="py-2.5 px-3 text-center">سطح</th>
                  <th className="py-2.5 px-3 text-center">طبقه</th>
                  <th className="py-2.5 px-3 text-center">ماهیت</th>
                  <th className="py-2.5 px-3 text-center">قابل ثبت سند</th>
                  <th className="py-2.5 px-3 text-center">تفصیلی اجباری</th>
                  <th className="py-2.5 px-3 text-center">وضعیت</th>
                  <th className="py-2.5 px-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-slate-400">
                      هنوز حسابی ثبت نشده است. برای شروع می‌توانید دکمه «ایجاد کدینگ استاندارد ایرانی» را بزنید.
                    </td>
                  </tr>
                ) : (
                  filteredAccounts.map((acc) => (
                    <tr
                      key={acc.id}
                      className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${
                        acc.level === 1
                          ? 'bg-slate-50/60 dark:bg-slate-950/60 font-black'
                          : acc.level === 2
                          ? 'font-bold'
                          : ''
                      }`}
                    >
                      <td className="py-2.5 px-3 font-mono text-indigo-700 dark:text-indigo-300">
                        {toPersianDigits(acc.code)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-900 dark:text-white">
                        <span style={{ paddingRight: `${(acc.level - 1) * 14}px` }}>
                          {acc.title}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center text-slate-600 dark:text-slate-300">
                        {ACCOUNT_LEVEL_LABELS_FA[acc.level]}
                      </td>
                      <td className="py-2.5 px-3 text-center">{ACCOUNT_CATEGORY_LABELS_FA[acc.category]}</td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${
                            acc.nature === 'debit'
                              ? 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {ACCOUNT_NATURE_LABELS_FA[acc.nature]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.isPostable ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 mx-auto" />
                        ) : (
                          <span className="text-[10px] text-slate-400">سرفصل</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.requiresSubledger ? (
                          <span className="text-[10.5px] font-bold text-rose-600 dark:text-rose-400">الزامی</span>
                        ) : (
                          <span className="text-[10px] text-slate-400">اختیاری</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.isActive ? (
                          <span className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">فعال</span>
                        ) : (
                          <span className="text-[10.5px] font-bold text-slate-400">غیرفعال</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => openAccountModal(acc)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                          title="ویرایش حساب"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-2.5 px-3 text-right">کد تفصیلی</th>
                  <th className="py-2.5 px-3 text-right">عنوان</th>
                  <th className="py-2.5 px-3 text-center">نوع تفصیلی</th>
                  <th className="py-2.5 px-3 text-center">اتصال به موجودیت ERP</th>
                  <th className="py-2.5 px-3 text-center">وضعیت</th>
                  <th className="py-2.5 px-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredSubledgers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-400">
                      تفصیلی ثبت نشده است. می‌توانید با دکمه «اتصال مشتریان/تأمین‌کنندگان/بانک/صندوق ERP» تفصیلی‌ها را به‌صورت دقیق متصل کنید.
                    </td>
                  </tr>
                ) : (
                  filteredSubledgers.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-300">
                        {toPersianDigits(sub.code)}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">{sub.title}</td>
                      <td className="py-2.5 px-3 text-center">{SUBLEDGER_TYPE_LABELS_FA[sub.subledgerType]}</td>
                      <td className="py-2.5 px-3 text-center">
                        {sub.erpEntityId ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold font-mono">
                            <Link2 className="w-3 h-3" />
                            {sub.erpEntityType}:{sub.erpEntityId.slice(0, 10)}
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-slate-400">مستقل / دستی</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {sub.isActive ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 mx-auto" />
                        ) : (
                          <XCircle className="w-4 h-4 text-slate-400 mx-auto" />
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <button
                          type="button"
                          onClick={() => openSubledgerModal(sub)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Account Form Modal */}
      <UnifiedModal
        open={accModalOpen}
        onClose={() => setAccModalOpen(false)}
        title={editingAcc ? 'ویرایش حساب در کدینگ' : 'تعریف حساب جدید در کدینگ'}
        maxWidth="lg"
      >
        <form onSubmit={handleSaveAccount} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">کد حساب *</label>
              <input
                required
                value={accCode}
                onChange={(e) => setAccCode(e.target.value)}
                placeholder="مثلاً 7104"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">عنوان حساب *</label>
              <input
                required
                value={accTitle}
                onChange={(e) => setAccTitle(e.target.value)}
                placeholder="مثلاً هزینه بسته‌بندی و مصرفی"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">سطح حساب</label>
              <select
                value={accLevel}
                onChange={(e) => setAccLevel(Number(e.target.value) as AccountLevel)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value={1}>۱ - گروه</option>
                <option value={2}>۲ - کل</option>
                <option value={3}>۳ - معین</option>
                <option value={4}>۴ - تفصیلی سطح حساب</option>
              </select>
            </div>
            {accLevel > 1 && (
              <div>
                <label className="block font-bold mb-1">حساب والد *</label>
                <SearchableSelect
                  value={accParentId}
                  onChange={setAccParentId}
                  options={parentOptions}
                  placeholder="-- انتخاب حساب والد --"
                />
              </div>
            )}
            <div>
              <label className="block font-bold mb-1">طبقه مالی</label>
              <select
                value={accCategory}
                onChange={(e) => setAccCategory(e.target.value as AccountCategory)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(Object.keys(ACCOUNT_CATEGORY_LABELS_FA) as AccountCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {ACCOUNT_CATEGORY_LABELS_FA[cat]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">ماهیت حساب</label>
              <select
                value={accNature}
                onChange={(e) => setAccNature(e.target.value as AccountNature)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="debit">بدهکار</option>
                <option value="credit">بستانکار</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accPostable} onChange={(e) => setAccPostable(e.target.checked)} />
              <span>قابل ثبت سند (Postable)</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accReqSub} onChange={(e) => setAccReqSub(e.target.checked)} />
              <span>تفصیلی اجباری</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accReqCc} onChange={(e) => setAccReqCc(e.target.checked)} />
              <span>مرکز هزینه اجباری</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accActive} onChange={(e) => setAccActive(e.target.checked)} />
              <span>حساب فعال است</span>
            </label>
          </div>

          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input
              value={accDesc}
              onChange={(e) => setAccDesc(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setAccModalOpen(false)}>
              انصراف
            </ErpButton>
            <ErpButton type="submit" variant="primary" size="sm" disabled={busy}>
              ذخیره حساب
            </ErpButton>
          </div>
        </form>
      </UnifiedModal>

      {/* Subledger Form Modal */}
      <UnifiedModal
        open={subModalOpen}
        onClose={() => setSubModalOpen(false)}
        title={editingSub ? 'ویرایش تفصیلی' : 'تعریف تفصیلی جدید'}
        maxWidth="md"
      >
        <form onSubmit={handleSaveSubledger} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-bold mb-1">کد تفصیلی *</label>
              <input
                required
                value={subCode}
                onChange={(e) => setSubCode(e.target.value)}
                placeholder="مثلاً CC-PROD-01"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">نوع تفصیلی</label>
              <select
                value={subType}
                onChange={(e) => setSubType(e.target.value as AccSubledgerType)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(Object.keys(SUBLEDGER_TYPE_LABELS_FA) as AccSubledgerType[]).map((t) => (
                  <option key={t} value={t}>
                    {SUBLEDGER_TYPE_LABELS_FA[t]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">عنوان تفصیلی *</label>
            <input
              required
              value={subTitle}
              onChange={(e) => setSubTitle(e.target.value)}
              placeholder="مثلاً کارگاه تولید نان یا نام طرف‌حساب"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input
              value={subNotes}
              onChange={(e) => setSubNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={subActive} onChange={(e) => setSubActive(e.target.checked)} />
            <span>فعال است</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setSubModalOpen(false)}>
              انصراف
            </ErpButton>
            <ErpButton type="submit" variant="primary" size="sm" disabled={busy}>
              ذخیره تفصیلی
            </ErpButton>
          </div>
        </form>
      </UnifiedModal>
    </div>
  );
};
