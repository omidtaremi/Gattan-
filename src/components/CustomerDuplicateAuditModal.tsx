/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Interactive Active-Period Customer Duplicate Audit & Cascade Unification Modal.
 * - Prioritizes Sepidar POS (`صندوق سپیدار`) customer profiles as recommended survivor.
 * - Preserves BOTH/ALL phone numbers (`phone`, `tel`, `additionalPhones`).
 * - Previews & executes server-side cascade across POS invoices, accounting subledgers &
 *   journal lines, cashback wallets, online orders, Sepidar staging/archive, and ERP collections.
 */

import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  CreditCard,
  Filter,
  Gift,
  GitMerge,
  Info,
  Landmark,
  Phone,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Store,
  Users,
} from 'lucide-react';
import type { AppDatabase, Customer } from '../types';
import {
  buildDefaultMergedCustomer,
  buildManualCustomerDuplicateGroup,
  detectDuplicateCustomers,
  isSepidarCustomerProfile,
  mergeDuplicateCustomersInDb,
  type CustomerDuplicateMatchReason,
  type DuplicateCustomerGroup,
} from '../utils/customerDuplicateEngine';
import {
  formatWithCommas,
  matchPersianString,
  toPersianDigits,
} from '../utils/persianUtils';
import { ErpButton, UnifiedModal } from './ui/UnifiedErpUi';
import { RialInput } from './ui/RialInput';
import {
  executeCustomerDuplicateMergeApi,
  previewCustomerDuplicateMergeApi,
  type CustomerMergeCascadePreviewClient,
  type CustomerMergeCascadeResultClient,
} from '../services/erpSuiteService';
import { isServerUnreachableError } from '../utils/offlineErpQueue';

interface CustomerDuplicateAuditModalProps {
  open: boolean;
  onClose: () => void;
  db: AppDatabase;
  activePeriodId: string;
  branchId?: string;
  onApplyMergedDb: (updatedDb: AppDatabase, message: string) => void;
}

type ReasonFilter = 'all' | CustomerDuplicateMatchReason;

interface CustomerFieldDescriptor {
  key: keyof Customer;
  label: string;
  inputType: 'text' | 'number' | 'select' | 'boolean';
  isRial?: boolean;
  mono?: boolean;
  hint?: string;
}

const AUDIT_CUSTOMER_FIELDS: CustomerFieldDescriptor[] = [
  { key: 'code', label: 'کد مشتری', inputType: 'text', mono: true },
  {
    key: 'accountingCode',
    label: 'کد تفصیلی حسابداری',
    inputType: 'text',
    mono: true,
    hint: 'در زمان ادغام ردیف اسناد حسابداری این دوره به تفصیلی اصلی منتقل می‌شود.',
  },
  { key: 'name', label: 'نام مشتری / واحد تجاری', inputType: 'text' },
  {
    key: 'phone',
    label: 'شماره تماس اصلی',
    inputType: 'text',
    mono: true,
    hint: 'مبنای یکپارچه‌سازی کیف پول کش‌بک در صورت ادغام دو شماره موبایل مختلف.',
  },
  { key: 'tel', label: 'تلفن ثابت', inputType: 'text', mono: true },
  { key: 'customerSource', label: 'کانال ارتباطی', inputType: 'select' },
  { key: 'type', label: 'نوع شخصیت', inputType: 'select' },
  { key: 'categoryId', label: 'گروه مشتری', inputType: 'select' },
  { key: 'nationalId', label: 'کد ملی / شناسه ملی', inputType: 'text', mono: true },
  { key: 'economicCode', label: 'کد اقتصادی', inputType: 'text', mono: true },
  { key: 'contactPerson', label: 'نام رابط / مدیر خرید', inputType: 'text' },
  { key: 'city', label: 'شهر', inputType: 'text' },
  { key: 'address', label: 'نشانی اصلی', inputType: 'text' },
  { key: 'creditLimit', label: 'سقف اعتبار مالی (ریال)', inputType: 'number', isRial: true, mono: true },
  { key: 'discountPercent', label: 'درصد تخفیف توافقی', inputType: 'number', mono: true },
  { key: 'paymentTerms', label: 'شرایط تسویه', inputType: 'select' },
  { key: 'marketingSmsOptIn', label: 'رضایت پیامک تبلیغاتی', inputType: 'boolean' },
];

const REASON_LABELS: Record<CustomerDuplicateMatchReason, string> = {
  same_phone: 'شماره تماس یکسان',
  national_id: 'کد/شناسه ملی یکسان',
  leading_zero_code: 'تفاوت صفر ابتدایی کد',
  exact_code: 'کد مشتری/تفصیلی یکسان',
  duplicate_name: 'نام یکسان',
};

const CHANNEL_LABELS: Record<string, string> = {
  in_store: 'حضوری / سپیدار',
  online_store: 'فروشگاه آنلاین',
  both: 'مشترک (حضوری و آنلاین)',
};

export const CustomerDuplicateAuditModal: React.FC<CustomerDuplicateAuditModalProps> = ({
  open,
  onClose,
  db,
  activePeriodId,
  branchId,
  onApplyMergedDb,
}) => {
  const [modalTab, setModalTab] = useState<'auto' | 'manual'>('auto');
  const [reasonFilter, setReasonFilter] = useState<ReasonFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [onlyDifferingFields, setOnlyDifferingFields] = useState(false);

  // Manual merge state
  const [manualSearch, setManualSearch] = useState('');
  const [manualSelectedIds, setManualSelectedIds] = useState<string[]>([]);

  // Active group review state
  const [survivorId, setSurvivorId] = useState('');
  const [includedIds, setIncludedIds] = useState<string[]>([]);
  const [mergedDraft, setMergedDraft] = useState<Customer | null>(null);

  // Server cascade preview & execution state
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [cascadePreview, setCascadePreview] = useState<CustomerMergeCascadePreviewClient | null>(null);
  const [isMerging, setIsMerging] = useState(false);
  const [notice, setNotice] = useState<{
    type: 'success' | 'error';
    title: string;
    details?: string[];
  } | null>(null);

  const periodCustomers = useMemo(
    () => (db.customers || []).filter((c) => String(c.periodId || '') === activePeriodId),
    [db.customers, activePeriodId]
  );

  const autoGroups = useMemo(
    () => (open ? detectDuplicateCustomers(db, activePeriodId) : []),
    [open, db, activePeriodId]
  );

  const manualGroup = useMemo(() => {
    if (modalTab !== 'manual' || manualSelectedIds.length < 2) return null;
    const picked = periodCustomers.filter((c) => manualSelectedIds.includes(c.id));
    return buildManualCustomerDuplicateGroup(db, activePeriodId, picked);
  }, [modalTab, manualSelectedIds, periodCustomers, db, activePeriodId]);

  const filteredAutoGroups = useMemo(() => {
    return autoGroups.filter((g) => {
      if (reasonFilter !== 'all' && !g.reasons.includes(reasonFilter)) return false;
      if (searchQuery.trim()) {
        const hit = g.customers.some(
          (c) =>
            matchPersianString(c.name, searchQuery) ||
            matchPersianString(c.code, searchQuery) ||
            matchPersianString(c.accountingCode || '', searchQuery) ||
            matchPersianString(c.phone || '', searchQuery) ||
            matchPersianString(c.nationalId || '', searchQuery) ||
            (c.additionalPhones || []).some((ph) => matchPersianString(ph, searchQuery))
        );
        if (!hit) return false;
      }
      return true;
    });
  }, [autoGroups, reasonFilter, searchQuery]);

  const selectedGroup: DuplicateCustomerGroup | null = useMemo(() => {
    if (modalTab === 'manual') return manualGroup;
    if (filteredAutoGroups.length === 0) return null;
    return (
      filteredAutoGroups.find((g) => g.groupId === selectedGroupId) ||
      filteredAutoGroups[0]
    );
  }, [modalTab, manualGroup, filteredAutoGroups, selectedGroupId]);

  // Synchronize draft when selectedGroup changes
  useEffect(() => {
    if (!open || !selectedGroup) {
      setSurvivorId('');
      setIncludedIds([]);
      setMergedDraft(null);
      setCascadePreview(null);
      return;
    }
    const recId = selectedGroup.recommendedSurvivorId;
    const allIds = selectedGroup.customers.map((c) => c.id);
    setSurvivorId(recId);
    setIncludedIds(allIds);
    setMergedDraft(buildDefaultMergedCustomer(selectedGroup, recId));
    setNotice(null);
  }, [open, selectedGroup?.groupId]);

  // Live preview server cascade impact whenever survivor/included/draft changes
  const duplicateIdsToRemove = useMemo(() => {
    if (!selectedGroup || !survivorId) return [];
    return includedIds.filter((id) => id !== survivorId);
  }, [selectedGroup, survivorId, includedIds]);

  useEffect(() => {
    if (!open || !mergedDraft || !survivorId || duplicateIdsToRemove.length === 0) {
      setCascadePreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    const timer = window.setTimeout(() => {
      void previewCustomerDuplicateMergeApi(
        activePeriodId,
        { survivorCustomer: mergedDraft, duplicateIds: duplicateIdsToRemove },
        branchId
      )
        .then((res) => {
          if (!cancelled) {
            setCascadePreview(res.preview);
            setPreviewLoading(false);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setPreviewLoading(false);
            if (!isServerUnreachableError(err)) {
              setPreviewError(err?.message || 'خطا در پیش‌نمایش اثر سرور');
            }
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, activePeriodId, branchId, survivorId, duplicateIdsToRemove.join('|'), mergedDraft?.phone]);

  const handleSelectSurvivor = (newSurvivorId: string) => {
    if (!selectedGroup) return;
    setSurvivorId(newSurvivorId);
    const nextIncluded = includedIds.includes(newSurvivorId)
      ? includedIds
      : [newSurvivorId, ...includedIds];
    setIncludedIds(nextIncluded);
    const subGroup: DuplicateCustomerGroup = {
      ...selectedGroup,
      customers: selectedGroup.customers.filter((c) => nextIncluded.includes(c.id)),
    };
    setMergedDraft(buildDefaultMergedCustomer(subGroup, newSurvivorId));
  };

  const handleToggleInclude = (custId: string) => {
    if (!selectedGroup || custId === survivorId) return;
    const nextIncluded = includedIds.includes(custId)
      ? includedIds.filter((id) => id !== custId)
      : [...includedIds, custId];
    setIncludedIds(nextIncluded);
    const subGroup: DuplicateCustomerGroup = {
      ...selectedGroup,
      customers: selectedGroup.customers.filter((c) => nextIncluded.includes(c.id)),
    };
    setMergedDraft(buildDefaultMergedCustomer(subGroup, survivorId));
  };

  const handlePickFieldValue = (key: keyof Customer, rawValue: unknown) => {
    if (!mergedDraft) return;
    setMergedDraft({
      ...mergedDraft,
      [key]: rawValue,
    });
  };

  const manualCandidates = useMemo(() => {
    const q = manualSearch.trim();
    const list = q
      ? periodCustomers.filter(
          (c) =>
            matchPersianString(c.name, q) ||
            matchPersianString(c.code, q) ||
            matchPersianString(c.phone || '', q) ||
            matchPersianString(c.accountingCode || '', q) ||
            matchPersianString(c.nationalId || '', q)
        )
      : periodCustomers;
    return list.slice(0, 60);
  }, [periodCustomers, manualSearch]);

  const reasonCounts = useMemo(() => {
    const map: Record<CustomerDuplicateMatchReason, number> = {
      same_phone: 0,
      national_id: 0,
      leading_zero_code: 0,
      exact_code: 0,
      duplicate_name: 0,
    };
    for (const g of autoGroups) {
      for (const r of g.reasons) map[r] += 1;
    }
    return map;
  }, [autoGroups]);

  const visibleFields = useMemo(() => {
    if (!selectedGroup) return AUDIT_CUSTOMER_FIELDS;
    if (!onlyDifferingFields) return AUDIT_CUSTOMER_FIELDS;
    const diffSet = new Set(selectedGroup.differingFieldKeys);
    return AUDIT_CUSTOMER_FIELDS.filter(
      (f) => diffSet.has(String(f.key)) || f.key === 'name' || f.key === 'phone' || f.key === 'accountingCode'
    );
  }, [selectedGroup, onlyDifferingFields]);

  const handleExecuteMerge = async () => {
    if (!selectedGroup || !mergedDraft || duplicateIdsToRemove.length === 0) return;
    setIsMerging(true);
    setNotice(null);
    try {
      let res: CustomerMergeCascadeResultClient | null = null;
      let offlineFallback = false;
      try {
        res = await executeCustomerDuplicateMergeApi(
          activePeriodId,
          {
            survivorCustomer: mergedDraft,
            duplicateIds: duplicateIdsToRemove,
          },
          branchId
        );
      } catch (err: any) {
        if (isServerUnreachableError(err)) {
          offlineFallback = true;
        } else {
          throw err;
        }
      }

      let nextDb: AppDatabase;
      const details: string[] = [];

      if (res && !offlineFallback) {
        nextDb = {
          ...db,
          customers: res.updatedCollections.customers,
          ...(res.updatedCollections.customerProductionOrders
            ? { customerProductionOrders: res.updatedCollections.customerProductionOrders }
            : {}),
          ...(res.updatedCollections.treasuryReceipts
            ? { treasuryReceipts: res.updatedCollections.treasuryReceipts }
            : {}),
          ...(res.updatedCollections.treasuryPayments
            ? { treasuryPayments: res.updatedCollections.treasuryPayments }
            : {}),
          ...(res.updatedCollections.counterpartySettlements
            ? { counterpartySettlements: res.updatedCollections.counterpartySettlements }
            : {}),
          ...(res.updatedCollections.barterTransactions
            ? { barterTransactions: res.updatedCollections.barterTransactions }
            : {}),
        };
        const c = res.counts;
        if (c.posInvoices > 0 || c.salesTransactions > 0) {
          details.push(
            `انتقال ${toPersianDigits(c.posInvoices)} فاکتور فروش صندوق و ${toPersianDigits(c.salesTransactions)} ردیف تراکنش فروش`
          );
        }
        if (c.journalLinesToTransfer > 0 || c.subledgersToDeactivate > 0 || c.expenseVouchersToTransfer > 0) {
          details.push(
            `حسابداری: انتقال ${toPersianDigits(c.journalLinesToTransfer)} ردیف سند، ${toPersianDigits(c.expenseVouchersToTransfer)} سند هزینه و ادغام ${toPersianDigits(c.subledgersToDeactivate)} تفصیلی`
          );
        }
        if (c.walletCountToMerge > 0 || c.walletGrantsToTransfer > 0) {
          details.push(
            `کش‌بک: ادغام ${toPersianDigits(c.walletCountToMerge)} کیف پول (${formatWithCommas(c.walletAvailableRialToTransfer)} ریال قابل استفاده و ${toPersianDigits(c.walletGrantsToTransfer)} امتیاز)`
          );
        }
        if (c.onlineOrders > 0 || c.productionOrders > 0) {
          details.push(
            `سفارش‌ها: ${toPersianDigits(c.onlineOrders)} سفارش آنلاین و ${toPersianDigits(c.productionOrders)} سفارش تولید`
          );
        }
        if (c.treasuryReceipts > 0 || c.treasuryPayments > 0 || c.counterpartySettlements > 0 || c.barterTransactions > 0) {
          details.push(
            `خزانه: ${toPersianDigits(c.treasuryReceipts + c.treasuryPayments + c.counterpartySettlements + c.barterTransactions)} سند دریافت/پرداخت/تسویه/تهاتر`
          );
        }
        if (c.sepidarStagingParties > 0 || c.sepidarImportedDocs > 0) {
          details.push(
            `سپیدار: بروزرسانی ${toPersianDigits(c.sepidarStagingParties)} ردیف طرف‌حساب و ${toPersianDigits(c.sepidarImportedDocs)} سند بایگانی`
          );
        }
        if (res.survivorCustomer.additionalPhones && res.survivorCustomer.additionalPhones.length > 0) {
          details.push(
            `شماره‌های تماس تجمیع‌شده: ${[res.survivorCustomer.phone, ...(res.survivorCustomer.additionalPhones || [])].join(' ، ')}`
          );
        }
      } else {
        const localRes = mergeDuplicateCustomersInDb(db, activePeriodId, mergedDraft, duplicateIdsToRemove);
        nextDb = localRes.updatedDb;
        details.push(
          `ادغام آفلاین پرونده‌ها انجام شد (${toPersianDigits(localRes.summary.removedCustomerIds.length)} پرونده ادغام شد).`
        );
      }

      if (modalTab === 'manual') {
        setManualSelectedIds([]);
      }
      setNotice({
        type: 'success',
        title: `مشتری «${mergedDraft.name}» با موفقیت یکپارچه شد (${toPersianDigits(duplicateIdsToRemove.length)} پرونده تکراری ادغام گردید).`,
        details,
      });
      onApplyMergedDb(
        nextDb,
        `یکپارچه‌سازی مشتری «${mergedDraft.name}» با موفقیت انجام شد.`
      );
    } catch (err: any) {
      setNotice({
        type: 'error',
        title: err?.message || 'خطا در اجرای یکپارچه‌سازی مشتریان تکراری',
      });
    } finally {
      setIsMerging(false);
    }
  };

  return (
    <UnifiedModal
      open={open}
      onClose={onClose}
      title="پایش و یکپارچه‌سازی مشتریان تکراری (دوره فعال)"
      subtitle="شناسایی مشتریان تکراری بین صندوق سپیدار، فروشگاه آنلاین و ثبت دستی — اولویت با پرونده سپیدار، حفظ چند شماره تلفن، ادغام کش‌بک و انتقال ردیف اسناد"
      maxWidthClass="max-w-7xl"
    >
      <div className="space-y-4 text-right" dir="rtl">
        {/* Top Modal Mode Switch + Period Info */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setModalTab('auto')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer ${
                modalTab === 'auto'
                  ? 'bg-rose-600 text-white shadow-md shadow-rose-600/20'
                  : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>پایش خودکار تکراری‌ها</span>
              <span className="px-1.5 py-0.5 rounded-full bg-black/25 font-mono text-[10px]">
                {toPersianDigits(autoGroups.length)}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setModalTab('manual')}
              className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all flex items-center gap-1.5 cursor-pointer ${
                modalTab === 'manual'
                  ? 'bg-cyan-600 text-white shadow-md shadow-cyan-600/20'
                  : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>انتخاب و ادغام دستی دو پرونده</span>
              {manualSelectedIds.length > 0 && (
                <span className="px-1.5 py-0.5 rounded-full bg-black/25 font-mono text-[10px]">
                  {toPersianDigits(manualSelectedIds.length)}
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              دوره فعال: <strong className="text-slate-200">{db.periods.find((p) => p.id === activePeriodId)?.name || activePeriodId}</strong>
              {' • '}
              کل پرونده‌های این دوره: <strong className="text-cyan-300 font-mono">{toPersianDigits(periodCustomers.length)}</strong>
            </span>
          </div>
        </div>

        {/* Operation Feedback Notice */}
        {notice && (
          <div
            className={`p-3.5 rounded-2xl border text-xs space-y-1.5 ${
              notice.type === 'success'
                ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
            }`}
          >
            <div className="font-black flex items-center gap-2">
              {notice.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span>{notice.title}</span>
            </div>
            {notice.details && notice.details.length > 0 && (
              <ul className="list-disc pr-5 space-y-0.5 text-[11px] text-emerald-300/90">
                {notice.details.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Main 2-Pane Body */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          {/* LEFT PANE: Group List or Manual Picker */}
          <div className="lg:col-span-4 bg-slate-950/70 border border-slate-800 rounded-2xl p-3 flex flex-col gap-3 max-h-[68vh]">
            {modalTab === 'auto' ? (
              <>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-2.5" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="جستجو نام، کد، موبایل یا کد ملی..."
                    className="w-full pr-8 pl-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-rose-500"
                  />
                </div>

                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setReasonFilter('all')}
                    className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                      reasonFilter === 'all'
                        ? 'bg-rose-600 text-white'
                        : 'bg-slate-900 text-slate-400 border border-slate-800'
                    }`}
                  >
                    همه ({toPersianDigits(autoGroups.length)})
                  </button>
                  {(Object.keys(REASON_LABELS) as CustomerDuplicateMatchReason[]).map((rk) =>
                    reasonCounts[rk] > 0 ? (
                      <button
                        key={rk}
                        type="button"
                        onClick={() => setReasonFilter(rk)}
                        className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer ${
                          reasonFilter === rk
                            ? 'bg-cyan-600 text-white'
                            : 'bg-slate-900 text-slate-400 border border-slate-800'
                        }`}
                      >
                        {REASON_LABELS[rk]} ({toPersianDigits(reasonCounts[rk])})
                      </button>
                    ) : null
                  )}
                </div>

                <div className="overflow-y-auto space-y-2 pr-0.5 flex-1">
                  {filteredAutoGroups.length === 0 ? (
                    <div className="py-10 text-center text-slate-500 text-xs space-y-2">
                      <CheckCircle2 className="w-8 h-8 mx-auto text-emerald-500/50" />
                      <div>هیچ گروه مشتری تکراری در این فیلتر یافت نشد.</div>
                    </div>
                  ) : (
                    filteredAutoGroups.map((g) => {
                      const active = selectedGroup?.groupId === g.groupId;
                      const hasSepidar = g.customers.some((c) => isSepidarCustomerProfile(c));
                      const recCust =
                        g.customers.find((c) => c.id === g.recommendedSurvivorId) || g.customers[0];
                      return (
                        <button
                          key={g.groupId}
                          type="button"
                          onClick={() => setSelectedGroupId(g.groupId)}
                          className={`w-full text-right p-3 rounded-xl border transition-all cursor-pointer space-y-1.5 ${
                            active
                              ? 'bg-rose-950/35 border-rose-500/60 shadow-sm'
                              : 'bg-slate-900/80 border-slate-800 hover:border-slate-700'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-black text-xs text-slate-100 line-clamp-1">
                              {recCust?.name || g.canonicalName || 'مشتری تکراری'}
                            </div>
                            <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-mono text-amber-300 shrink-0">
                              {toPersianDigits(g.customers.length)} پرونده
                            </span>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            {hasSepidar && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 font-bold">
                                اولویت سپیدار
                              </span>
                            )}
                            {g.reasons.map((r) => (
                              <span
                                key={r}
                                className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300"
                              >
                                {REASON_LABELS[r]}
                              </span>
                            ))}
                          </div>

                          {g.combinedPhones.length > 0 && (
                            <div className="text-[10px] font-mono text-slate-400 flex items-center gap-1 truncate" dir="ltr">
                              <Phone className="w-3 h-3 text-rose-400 shrink-0" />
                              <span>{g.combinedPhones.join(' • ')}</span>
                            </div>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              </>
            ) : (
              <>
                <div className="text-[11px] text-cyan-300 font-bold">
                  حداقل ۲ مشتری از دوره فعال را برای بررسی و یکپارچه‌سازی انتخاب کنید:
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-500 absolute right-3 top-2.5" />
                  <input
                    type="text"
                    value={manualSearch}
                    onChange={(e) => setManualSearch(e.target.value)}
                    placeholder="جستجوی نام، موبایل، کد یا کد تفصیلی..."
                    className="w-full pr-8 pl-3 py-2 bg-slate-900 border border-slate-800 rounded-xl text-xs text-slate-100 focus:outline-none focus:border-cyan-500"
                  />
                </div>
                {manualSelectedIds.length > 0 && (
                  <div className="flex items-center justify-between text-[11px] bg-cyan-950/30 border border-cyan-500/30 px-2.5 py-1.5 rounded-xl">
                    <span className="text-cyan-200 font-bold">
                      {toPersianDigits(manualSelectedIds.length)} پرونده انتخاب شده
                    </span>
                    <button
                      type="button"
                      onClick={() => setManualSelectedIds([])}
                      className="text-rose-300 hover:text-rose-200 font-bold cursor-pointer"
                    >
                      پاک کردن انتخاب
                    </button>
                  </div>
                )}
                <div className="overflow-y-auto space-y-1.5 pr-0.5 flex-1">
                  {manualCandidates.map((c) => {
                    const checked = manualSelectedIds.includes(c.id);
                    const isSep = isSepidarCustomerProfile(c);
                    return (
                      <label
                        key={c.id}
                        className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-all ${
                          checked
                            ? 'bg-cyan-950/35 border-cyan-500/50'
                            : 'bg-slate-900/70 border-slate-800 hover:border-slate-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setManualSelectedIds((prev) =>
                              prev.includes(c.id)
                                ? prev.filter((x) => x !== c.id)
                                : [...prev, c.id]
                            )
                          }
                          className="mt-1 rounded border-slate-700 bg-slate-950 text-cyan-500"
                        />
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="text-xs font-bold text-slate-100 truncate">{c.name}</span>
                            {isSep && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[9.5px] font-bold shrink-0">
                                سپیدار
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] font-mono text-slate-400 flex flex-wrap gap-2">
                            <span>کد: {c.code}</span>
                            {c.phone && <span dir="ltr">{c.phone}</span>}
                            {c.accountingCode && <span>تفصیلی: {c.accountingCode}</span>}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {/* RIGHT PANE: Detailed Survivor & Cascade Comparison */}
          <div className="lg:col-span-8 bg-slate-950/70 border border-slate-800 rounded-2xl p-4 overflow-y-auto max-h-[68vh] space-y-4">
            {!selectedGroup || !mergedDraft ? (
              <div className="py-16 text-center text-slate-500 text-xs space-y-2">
                <Users className="w-10 h-10 mx-auto text-slate-700" />
                <div>
                  {modalTab === 'manual'
                    ? 'برای ادغام دستی، حداقل ۲ پرونده مشتری از ستون سمت راست انتخاب کنید.'
                    : 'یک گروه مشتری تکراری را از فهرست انتخاب کنید.'}
                </div>
              </div>
            ) : (
              <>
                {/* 1. Candidate Selection Table */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-black text-slate-100 flex items-center gap-1.5">
                      <GitMerge className="w-4 h-4 text-rose-400" />
                      <span>۱. انتخاب مشتری اصلی (حساب صندوق سپیدار در اولویت اول)</span>
                    </h3>
                    <span className="text-[10.5px] text-cyan-300 bg-cyan-950/30 border border-cyan-500/30 px-2.5 py-1 rounded-lg">
                      تعداد انتخاب‌شده برای ادغام: {toPersianDigits(includedIds.length)} از {toPersianDigits(selectedGroup.customers.length)}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {selectedGroup.customers.map((c) => {
                      const usage = selectedGroup.usageByCustomerId[c.id];
                      const isSurvivor = c.id === survivorId;
                      const isIncluded = includedIds.includes(c.id);
                      const isRecommended = c.id === selectedGroup.recommendedSurvivorId;

                      return (
                        <div
                          key={c.id}
                          className={`p-3 rounded-xl border transition-all space-y-2 ${
                            isSurvivor
                              ? 'bg-emerald-950/30 border-emerald-500/60 shadow-sm'
                              : isIncluded
                                ? 'bg-slate-900/80 border-slate-700'
                                : 'bg-slate-900/30 border-slate-800/50 opacity-60'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <label className="flex items-center gap-2 cursor-pointer">
                              <input
                                type="radio"
                                name="customer-survivor"
                                checked={isSurvivor}
                                onChange={() => handleSelectSurvivor(c.id)}
                                className="text-emerald-500"
                              />
                              <div>
                                <div className="text-xs font-black text-slate-100 flex flex-wrap items-center gap-1.5">
                                  <span>{c.name}</span>
                                  {usage?.isSepidar && (
                                    <span className="px-1.5 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[9.5px] font-bold">
                                      سپیدار POS
                                    </span>
                                  )}
                                  {usage?.hasOnlineAccount && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[9.5px] font-bold">
                                      آنلاین
                                    </span>
                                  )}
                                </div>
                                <div className="text-[10px] font-mono text-slate-400">
                                  کد: {c.code}
                                  {c.accountingCode ? ` • تفصیلی: ${c.accountingCode}` : ''}
                                  {c.sepidarSourceCode ? ` • سپیدار: ${c.sepidarSourceCode}` : ''}
                                </div>
                              </div>
                            </label>

                            {isRecommended && (
                              <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 text-[9.5px] font-bold shrink-0">
                                پیشنهاد سیستم
                              </span>
                            )}
                          </div>

                          <div className="text-[10.5px] text-slate-300 flex flex-wrap items-center gap-2">
                            <span className="font-mono" dir="ltr">
                              <Phone className="w-3 h-3 inline ml-1 text-rose-400" />
                              {c.phone || c.tel || 'بدون شماره'}
                            </span>
                            {Array.isArray(c.additionalPhones) && c.additionalPhones.length > 0 && (
                              <span className="font-mono text-cyan-300" dir="ltr">
                                +{c.additionalPhones.join(', ')}
                              </span>
                            )}
                            {c.nationalId && <span className="font-mono">ملی: {c.nationalId}</span>}
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-slate-800/80 text-[10px]">
                            <span className="text-slate-400">
                              ارجاع دوره: {toPersianDigits(usage?.totalClientRefsCount || 0)} سند
                            </span>
                            {!isSurvivor && (
                              <label className="inline-flex items-center gap-1.5 text-slate-300 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={isIncluded}
                                  onChange={() => handleToggleInclude(c.id)}
                                  className="rounded border-slate-700 bg-slate-950 text-rose-500"
                                />
                                <span>ادغام شود</span>
                              </label>
                            )}
                            {isSurvivor && (
                              <span className="text-emerald-400 font-bold flex items-center gap-1">
                                <Check className="w-3 h-3" />
                                پرونده اصلی (بازمانده)
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 2. Combined Multi-Phone & Channel Preview */}
                <div className="bg-cyan-950/20 border border-cyan-500/30 rounded-xl p-3 space-y-2 text-xs">
                  <div className="font-black text-cyan-200 flex items-center gap-1.5">
                    <Phone className="w-4 h-4 text-cyan-400" />
                    <span>تجمیع شماره‌های تماس و کانال‌ها روی مشتری اصلی</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 font-mono text-emerald-300" dir="ltr">
                      شماره اصلی: {mergedDraft.phone || '—'}
                    </span>
                    {mergedDraft.tel && (
                      <span className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700 font-mono text-slate-200" dir="ltr">
                        ثابت: {mergedDraft.tel}
                      </span>
                    )}
                    {Array.isArray(mergedDraft.additionalPhones) &&
                      mergedDraft.additionalPhones.map((ph) => (
                        <span
                          key={ph}
                          className="px-2.5 py-1 rounded-lg bg-cyan-950/60 border border-cyan-500/40 font-mono text-cyan-200"
                          dir="ltr"
                        >
                          شماره دوم/فرعی: {ph}
                        </span>
                      ))}
                    <span className="px-2.5 py-1 rounded-lg bg-amber-950/40 border border-amber-500/30 text-amber-200 font-bold">
                      کانال نهایی: {CHANNEL_LABELS[mergedDraft.customerSource || 'in_store'] || mergedDraft.customerSource}
                    </span>
                  </div>
                </div>

                {/* 3. Server Cascade Impact Preview */}
                <div className="bg-slate-900/90 border border-slate-800 rounded-xl p-3 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="text-xs font-black text-amber-300 flex items-center gap-1.5">
                      <Landmark className="w-4 h-4" />
                      <span>پیش‌نمایش آثار انتقال خودکار در پایگاه داده (دوره فعال)</span>
                    </div>
                    {previewLoading && (
                      <span className="text-[10px] text-slate-400 flex items-center gap-1">
                        <RefreshCw className="w-3 h-3 animate-spin" />
                        در حال محاسبه...
                      </span>
                    )}
                  </div>

                  {previewError && (
                    <div className="text-[11px] text-rose-300 bg-rose-950/30 border border-rose-500/30 p-2 rounded-lg">
                      {previewError}
                    </div>
                  )}

                  {cascadePreview ? (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
                        <div className="text-slate-400">فاکتورهای صندوق و فروش</div>
                        <div className="font-mono font-black text-cyan-300">
                          {toPersianDigits(cascadePreview.counts.posInvoices)} فاکتور /{' '}
                          {toPersianDigits(cascadePreview.counts.salesTransactions)} ردیف
                        </div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
                        <div className="text-slate-400">ردیف اسناد و تفصیلی حسابداری</div>
                        <div className="font-mono font-black text-indigo-300">
                          {toPersianDigits(cascadePreview.counts.journalLinesToTransfer)} ردیف سند •{' '}
                          {toPersianDigits(cascadePreview.counts.subledgersToDeactivate)} تفصیلی
                        </div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
                        <div className="text-slate-400 flex items-center gap-1">
                          <Gift className="w-3 h-3 text-emerald-400" />
                          <span>کیف پول و کش‌بک</span>
                        </div>
                        <div className="font-mono font-black text-emerald-300">
                          {toPersianDigits(cascadePreview.counts.walletCountToMerge)} کیف پول •{' '}
                          {formatWithCommas(cascadePreview.counts.walletAvailableRialToTransfer)} ریال
                        </div>
                      </div>
                      <div className="p-2 rounded-lg bg-slate-950 border border-slate-800">
                        <div className="text-slate-400">سفارش‌ها و خزانه و سپیدار</div>
                        <div className="font-mono font-black text-amber-300">
                          {toPersianDigits(
                            cascadePreview.counts.onlineOrders +
                              cascadePreview.counts.productionOrders +
                              cascadePreview.counts.treasuryReceipts +
                              cascadePreview.counts.treasuryPayments +
                              cascadePreview.counts.counterpartySettlements +
                              cascadePreview.counts.barterTransactions +
                              cascadePreview.counts.sepidarStagingParties +
                              cascadePreview.counts.sepidarImportedDocs
                          )}{' '}
                          سند/رکورد
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                      <Info className="w-3.5 h-3.5 text-slate-500" />
                      <span>با تایید ادغام، تمام فاکتورها، ردیف اسناد حسابداری، کیف‌پول‌های کش‌بک و ارجاعات این دوره به مشتری اصلی منتقل می‌شوند.</span>
                    </div>
                  )}
                </div>

                {/* 4. Field Comparison & Override */}
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-black text-slate-200">
                      ۲. تطبیق و اصلاح فیلدهای پرونده نهایی
                    </h4>
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={onlyDifferingFields}
                        onChange={(e) => setOnlyDifferingFields(e.target.checked)}
                        className="rounded border-slate-700 bg-slate-950 text-rose-500"
                      />
                      <Filter className="w-3 h-3 text-slate-400" />
                      <span>فقط فیلدهای دارای اختلاف</span>
                    </label>
                  </div>

                  <div className="overflow-x-auto border border-slate-800 rounded-xl">
                    <table className="w-full text-xs text-right border-collapse">
                      <thead className="bg-slate-900 text-slate-400 text-[10.5px]">
                        <tr>
                          <th className="p-2.5 w-44">فیلد</th>
                          <th className="p-2.5">مقدار نهایی روی مشتری اصلی</th>
                          <th className="p-2.5">انتخاب سریع از پرونده‌های ادغامی</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {visibleFields.map((field) => {
                          const curVal = mergedDraft[field.key];
                          const distinctCandidates = Array.from(
                            new Set(
                              selectedGroup.customers
                                .filter((c) => includedIds.includes(c.id))
                                .map((c) => c[field.key])
                                .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
                            )
                          );

                          return (
                            <tr key={String(field.key)} className="hover:bg-slate-900/40">
                              <td className="p-2.5 align-top">
                                <div className="font-bold text-slate-200">{field.label}</div>
                                {field.hint && (
                                  <div className="text-[9.5px] text-slate-500 mt-0.5">{field.hint}</div>
                                )}
                              </td>
                              <td className="p-2.5 align-top">
                                {field.inputType === 'boolean' ? (
                                  <label className="inline-flex items-center gap-2 cursor-pointer text-slate-200">
                                    <input
                                      type="checkbox"
                                      checked={Boolean(curVal)}
                                      onChange={(e) => handlePickFieldValue(field.key, e.target.checked)}
                                      className="rounded border-slate-700 bg-slate-950 text-emerald-500"
                                    />
                                    <span>{Boolean(curVal) ? 'فعال' : 'غیرفعال'}</span>
                                  </label>
                                ) : field.inputType === 'select' && field.key === 'customerSource' ? (
                                  <select
                                    value={String(curVal || 'in_store')}
                                    onChange={(e) => handlePickFieldValue(field.key, e.target.value)}
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100"
                                  >
                                    <option value="in_store">حضوری / سپیدار</option>
                                    <option value="online_store">فروشگاه آنلاین</option>
                                    <option value="both">مشترک (حضوری و آنلاین)</option>
                                  </select>
                                ) : field.inputType === 'select' && field.key === 'type' ? (
                                  <select
                                    value={String(curVal || 'حقیقی')}
                                    onChange={(e) => handlePickFieldValue(field.key, e.target.value)}
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100"
                                  >
                                    <option value="حقیقی">حقیقی</option>
                                    <option value="حقوقی">حقوقی</option>
                                    <option value="فروشگاه">فروشگاه</option>
                                    <option value="سازمانی">سازمانی</option>
                                  </select>
                                ) : field.inputType === 'select' && field.key === 'categoryId' ? (
                                  <select
                                    value={String(curVal || '')}
                                    onChange={(e) => handlePickFieldValue(field.key, e.target.value)}
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100"
                                  >
                                    <option value="">-- بدون گروه --</option>
                                    {(db.customerCategories || []).map((cat) => (
                                      <option key={cat.id} value={cat.id}>
                                        {cat.name}
                                      </option>
                                    ))}
                                  </select>
                                ) : field.inputType === 'select' && field.key === 'paymentTerms' ? (
                                  <select
                                    value={String(curVal || 'نقدی')}
                                    onChange={(e) => handlePickFieldValue(field.key, e.target.value)}
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100"
                                  >
                                    <option value="نقدی">نقدی</option>
                                    <option value="چک ۳۰ روزه">چک ۳۰ روزه</option>
                                    <option value="چک ۶۰ روزه">چک ۶۰ روزه</option>
                                    <option value="چک ۹۰ روزه">چک ۹۰ روزه</option>
                                    <option value="اعتباری">اعتباری</option>
                                  </select>
                                ) : field.isRial ? (
                                  <RialInput
                                    value={Number(curVal || 0)}
                                    onValueChange={(num) => handlePickFieldValue(field.key, num)}
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-slate-100"
                                  />
                                ) : field.inputType === 'number' ? (
                                  <input
                                    type="number"
                                    value={Number(curVal || 0)}
                                    onChange={(e) =>
                                      handlePickFieldValue(field.key, parseFloat(e.target.value) || 0)
                                    }
                                    className="w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs font-mono text-slate-100"
                                  />
                                ) : (
                                  <input
                                    type="text"
                                    value={String(curVal ?? '')}
                                    onChange={(e) => handlePickFieldValue(field.key, e.target.value)}
                                    className={`w-full px-2.5 py-1.5 bg-slate-900 border border-slate-700 rounded-lg text-xs text-slate-100 ${
                                      field.mono ? 'font-mono' : ''
                                    }`}
                                  />
                                )}
                              </td>
                              <td className="p-2.5 align-top">
                                <div className="flex flex-wrap gap-1">
                                  {distinctCandidates.map((cand, i) => {
                                    const label =
                                      field.key === 'customerSource'
                                        ? CHANNEL_LABELS[String(cand)] || String(cand)
                                        : field.key === 'categoryId'
                                          ? (db.customerCategories || []).find((c) => c.id === cand)?.name ||
                                            String(cand)
                                          : typeof cand === 'boolean'
                                            ? cand
                                              ? 'فعال'
                                              : 'غیرفعال'
                                            : field.isRial
                                              ? formatWithCommas(Number(cand))
                                              : String(cand);
                                    const selected = String(curVal ?? '') === String(cand);
                                    return (
                                      <button
                                        key={i}
                                        type="button"
                                        onClick={() => handlePickFieldValue(field.key, cand)}
                                        className={`px-2 py-1 rounded-md text-[10px] border cursor-pointer transition-all ${
                                          selected
                                            ? 'bg-emerald-600/25 border-emerald-500 text-emerald-200 font-bold'
                                            : 'bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500'
                                        }`}
                                      >
                                        {label}
                                      </button>
                                    );
                                  })}
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Footer Execute Action */}
                <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
                  <div className="text-[11px] text-slate-400">
                    پرونده‌های حذف‌شونده: <strong className="font-mono text-rose-300">{toPersianDigits(duplicateIdsToRemove.length)}</strong> مورد
                  </div>
                  <div className="flex items-center gap-2">
                    <ErpButton variant="secondary" size="sm" onClick={onClose}>
                      بستن
                    </ErpButton>
                    <ErpButton
                      variant="primary"
                      size="sm"
                      disabled={isMerging || duplicateIdsToRemove.length === 0}
                      onClick={() => void handleExecuteMerge()}
                    >
                      <GitMerge className="w-4 h-4 ml-1" />
                      {isMerging
                        ? 'در حال یکپارچه‌سازی و انتقال اسناد...'
                        : 'تایید و یکپارچه‌سازی کامل در دوره فعال'}
                    </ErpButton>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </UnifiedModal>
  );
};
