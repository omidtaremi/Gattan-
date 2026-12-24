/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import { AppDatabase, TreasuryReceipt, TreasuryReceiptPaymentLine } from '../../types';
import { 
  ArrowDownLeft, Edit2, Trash2, AlertCircle,
  CreditCard, Landmark, Vault, FileText, Hash, 
  Save, X, Calendar, Clock, User, Banknote, Layers
} from 'lucide-react';
import { 
  toPersianDigits, formatWithCommas, parseNumber, printElement, matchPersianString,
  getTodayJalali, getRelativeJalaliDate, isJalaliDateInRange, normalizeJalaliDate, numberToWordsPersian
} from '../../utils/persianUtils';
import TreasuryDateFilterBar from './TreasuryDateFilterBar';
import { nextSimpleId, createSimpleIdGenerator, getPrefixForCollection } from '../../utils/simpleId';
import {
  allocateNextDocNumber,
  buildNextDocNumberSync,
  previewNextDocNumber,
  rewindDocSequenceOnDelete,
} from '../../services/documentNumberingClient';
import {
  buildUnifiedReceiptFieldsFromLines,
  createDefaultPaymentLine,
  formatReceiptMethodLabelFa,
  getReceiptChannelBreakdown,
  getReceiptPaymentLines,
  isCompositeReceipt,
  isSepidarTaggedRecord,
  receiptMatchesMethodFilter,
  validateReceiptPaymentLines,
} from '../../shared/treasuryReceipt';
import UnifiedReceiptPaymentLinesEditor from './UnifiedReceiptPaymentLinesEditor';
import {
  KpiStrip,
  UnifiedToolbar,
  UnifiedFilterBar,
  UNIFIED_FILTER_SELECT_CLASS,
  UNIFIED_FILTER_LABEL_CLASS,
} from '../ui/UnifiedErpUi';
import {
  exportRowsToExcel,
  downloadTemplateExcel,
  readSpreadsheetRows,
  pickRowField,
} from '../../utils/tableIoUtils';

interface ReceiptsTabProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  askConfirm: (title: string, message: string, action: () => void) => void;
}

const RECEIPT_CATEGORIES = [
  'تسویه فاکتور فروش',
  'پیش‌دریافت سفارش مشتری',
  'فروش نقدی روزانه',
  'تسویه مانده بدهی مشتری',
  'دریافت بابت درآمد غیرعملیاتی',
  'بازگشت وجه تنخواه',
  'سرمایه‌گذاری / تزریق نقدینگی',
  'سایر دریافتی‌ها'
];

export default function ReceiptsTab({ db, onUpdateDb, activePeriodId, askConfirm }: ReceiptsTabProps) {
  const [activeSubView, setActiveSubView] = useState<'list' | 'form'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [methodFilter, setMethodFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [editingReceipt, setEditingReceipt] = useState<TreasuryReceipt | null>(null);
  const [viewingReceipt, setViewingReceipt] = useState<TreasuryReceipt | null>(null);

  // Date Filter State (Default to 'today' as requested by user)
  const [dateFilterMode, setDateFilterMode] = useState<'today' | 'yesterday' | '7days' | '30days' | 'specific' | 'range' | 'all'>('today');
  const [specificDate, setSpecificDate] = useState<string>(getTodayJalali());
  const [fromDate, setFromDate] = useState<string>(getRelativeJalaliDate(-7));
  const [toDate, setToDate] = useState<string>(getTodayJalali());

  // Form State (Unified Multi-Channel — POS Default)
  const [receiptNo, setReceiptNo] = useState('');
  const [date, setDate] = useState(getTodayJalali());
  const [time, setTime] = useState(new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }));
  const [counterpartyType, setCounterpartyType] = useState<'customer' | 'supplier' | 'personnel' | 'shareholder' | 'other'>('customer');
  const [counterpartyId, setCounterpartyId] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [paymentLines, setPaymentLines] = useState<TreasuryReceiptPaymentLine[]>([]);
  const [category, setCategory] = useState(RECEIPT_CATEGORIES[0]);
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<'confirmed' | 'draft' | 'pending' | 'cancelled'>('confirmed');
  const [cashierId, setCashierId] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const receipts = useMemo(() => {
    return (db.treasuryReceipts || []).filter(r => r.periodId === activePeriodId);
  }, [db.treasuryReceipts, activePeriodId]);

  const bankAccounts = useMemo(() => (db.bankAccounts || []).filter(b => b.periodId === activePeriodId), [db.bankAccounts, activePeriodId]);
  const cashDrawers = useMemo(() => (db.cashDrawers || []).filter(d => d.periodId === activePeriodId), [db.cashDrawers, activePeriodId]);
  const posTerminals = useMemo(() => (db.posTerminals || []).filter(p => p.periodId === activePeriodId), [db.posTerminals, activePeriodId]);
  const cashiers = useMemo(() => (db.cashiers || []).filter(c => c.periodId === activePeriodId), [db.cashiers, activePeriodId]);
  const customers = useMemo(() => (db.customers || []).filter(c => c.periodId === activePeriodId), [db.customers, activePeriodId]);

  const stats = useMemo(() => {
    const totalCount = receipts.length;
    const confirmed = receipts.filter(r => r.status === 'confirmed');
    const confirmedCount = confirmed.length;
    const totalAmount = confirmed.reduce((sum, r) => sum + (r.amount || 0), 0);
    let posAmount = 0;
    let bankAmount = 0;
    let cashAmount = 0;
    let chequeAmount = 0;
    confirmed.forEach(r => {
      const br = getReceiptChannelBreakdown(r);
      posAmount += br.posRial;
      bankAmount += br.bankTransferRial;
      cashAmount += br.cashRial;
      chequeAmount += br.chequeRial;
    });
    return { totalCount, confirmedCount, totalAmount, posAmount, bankAmount, cashAmount, chequeAmount };
  }, [receipts]);

  const filteredReceipts = useMemo(() => {
    const today = getTodayJalali();
    const yesterday = getRelativeJalaliDate(-1);
    const sevenDaysAgo = getRelativeJalaliDate(-7);
    const thirtyDaysAgo = getRelativeJalaliDate(-30);

    return receipts.filter(r => {
      // Date Filter
      if (dateFilterMode === 'today') {
        if (normalizeJalaliDate(r.date) !== normalizeJalaliDate(today)) return false;
      } else if (dateFilterMode === 'yesterday') {
        if (normalizeJalaliDate(r.date) !== normalizeJalaliDate(yesterday)) return false;
      } else if (dateFilterMode === '7days') {
        if (!isJalaliDateInRange(r.date, sevenDaysAgo, today)) return false;
      } else if (dateFilterMode === '30days') {
        if (!isJalaliDateInRange(r.date, thirtyDaysAgo, today)) return false;
      } else if (dateFilterMode === 'specific') {
        if (normalizeJalaliDate(r.date) !== normalizeJalaliDate(specificDate)) return false;
      } else if (dateFilterMode === 'range') {
        if (!isJalaliDateInRange(r.date, fromDate, toDate)) return false;
      }

      if (searchQuery) {
        const lineMatches = getReceiptPaymentLines(r).some(
          ln =>
            (ln.posTrackingNo && ln.posTrackingNo.includes(searchQuery)) ||
            (ln.bankTransferRef && ln.bankTransferRef.includes(searchQuery)) ||
            (ln.chequeDetails?.sayadNo && ln.chequeDetails.sayadNo.includes(searchQuery))
        );
        const matches = 
          matchPersianString(r.counterpartyName, searchQuery) ||
          r.receiptNo.includes(searchQuery) ||
          matchPersianString(r.description || '', searchQuery) ||
          (r.posTrackingNo && r.posTrackingNo.includes(searchQuery)) ||
          (r.bankTransferRef && r.bankTransferRef.includes(searchQuery)) ||
          (r.chequeDetails?.sayadNo && r.chequeDetails.sayadNo.includes(searchQuery)) ||
          lineMatches;
        if (!matches) return false;
      }
      if (!receiptMatchesMethodFilter(r, methodFilter)) return false;
      if (categoryFilter !== 'all' && r.category !== categoryFilter) return false;
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      return true;
    });
  }, [receipts, dateFilterMode, specificDate, fromDate, toDate, searchQuery, methodFilter, categoryFilter, statusFilter]);

  const getBuildDefaults = (drawerNameOverride?: string) => ({
    posTerminals,
    defaultPosTerminalId: posTerminals[0]?.id,
    defaultCashDrawerId: cashDrawers[0]?.id,
    defaultBankAccountId: bankAccounts[0]?.id,
    defaultDrawerName: drawerNameOverride ?? counterpartyName.trim(),
    defaultDueDate: getRelativeJalaliDate(30),
  });

  const totalReceiptAmount = useMemo(
    () => paymentLines.reduce((sum, ln) => sum + Math.round(Number(ln.amount) || 0), 0),
    [paymentLines]
  );

  const handleOpenNew = () => {
    setEditingReceipt(null);
    setFormError(null);
    const existingNos = (db.treasuryReceipts || []).map((r) => r.receiptNo);
    const initialNo = buildNextDocNumberSync('treasury_receipt', activePeriodId, existingNos);
    setReceiptNo(initialNo);
    void previewNextDocNumber('treasury_receipt', activePeriodId, existingNos).then((previewNo) => {
      setReceiptNo((prev) => (prev === initialNo ? previewNo : prev));
    });
    setDate(getTodayJalali());
    setTime(new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }));
    setCounterpartyType('customer');
    const firstCustomer = customers[0];
    setCounterpartyId(firstCustomer?.id || '');
    setCounterpartyName(firstCustomer?.name || '');
    setPaymentLines([
      createDefaultPaymentLine(
        { method: 'pos', amount: 0 },
        getBuildDefaults(firstCustomer?.name || '')
      ),
    ]);
    setCategory(RECEIPT_CATEGORIES[0]);
    setDescription('');
    setStatus('confirmed');
    setCashierId(cashiers[0]?.id || '');

    setActiveSubView('form');
  };

  const handleOpenEdit = (r: TreasuryReceipt) => {
    setEditingReceipt(r);
    setFormError(null);
    setReceiptNo(r.receiptNo);
    setDate(r.date);
    setTime(r.time || '');
    setCounterpartyType(r.counterpartyType);
    setCounterpartyId(r.counterpartyId || '');
    setCounterpartyName(r.counterpartyName);
    const existingLines = getReceiptPaymentLines(r);
    setPaymentLines(
      existingLines.length > 0
        ? existingLines
        : [createDefaultPaymentLine({ method: 'pos', amount: r.amount || 0 }, getBuildDefaults(r.counterpartyName))]
    );
    setCategory(r.category || RECEIPT_CATEGORIES[0]);
    setDescription(r.description || '');
    setStatus(r.status);
    setCashierId(r.cashierId || '');
    setActiveSubView('form');
  };

  const handleCustomerChange = (cId: string) => {
    setCounterpartyId(cId);
    const found = customers.find(c => c.id === cId);
    if (found) {
      setCounterpartyName(found.name);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!counterpartyName.trim()) {
      setFormError('لطفاً نام مشتری یا پرداخت‌کننده را مشخص نمایید.');
      return;
    }

    const validation = validateReceiptPaymentLines(paymentLines, {
      requireAtLeastOne: true,
      requireChequeNoOrSayad: true,
    });
    if (!validation.ok) {
      setFormError(validation.error || 'اطلاعات ردیف‌های دریافت وجه ناقص است.');
      return;
    }

    const unified = buildUnifiedReceiptFieldsFromLines(
      paymentLines,
      getBuildDefaults(counterpartyName.trim())
    );

    const currentList = db.treasuryReceipts || [];
    let updatedList: TreasuryReceipt[];

    let finalReceiptNo = receiptNo.trim();
    if (!editingReceipt) {
      const existingNos = currentList.map((r) => r.receiptNo);
      const expectedAuto = buildNextDocNumberSync('treasury_receipt', activePeriodId, existingNos);
      if (!finalReceiptNo || finalReceiptNo === expectedAuto || existingNos.includes(finalReceiptNo)) {
        finalReceiptNo = await allocateNextDocNumber('treasury_receipt', activePeriodId, existingNos);
      }
    }

    const receiptObj: TreasuryReceipt = {
      ...(editingReceipt || {}),
      id: editingReceipt ? editingReceipt.id : nextSimpleId(currentList, getPrefixForCollection('treasuryReceipts')),
      periodId: activePeriodId,
      receiptNo: finalReceiptNo,
      date,
      time,
      counterpartyType,
      counterpartyId: counterpartyId || undefined,
      counterpartyName: counterpartyName.trim(),
      ...unified,
      category,
      description: description.trim(),
      cashierId: cashierId || undefined,
      registeredBy: editingReceipt?.registeredBy || 'مدیر کل سامانه گاتان',
      status,
      createdAt: editingReceipt ? editingReceipt.createdAt : new Date().toLocaleDateString('fa-IR')
    };

    if (editingReceipt) {
      updatedList = currentList.map(r => r.id === editingReceipt.id ? receiptObj : r);
    } else {
      updatedList = [receiptObj, ...currentList];
    }

    onUpdateDb({
      ...db,
      treasuryReceipts: updatedList
    });

    setActiveSubView('list');
    setEditingReceipt(null);
  };

  const handleDelete = (r: TreasuryReceipt) => {
    askConfirm(
      'حذف سند دریافت',
      `آیا از حذف سند دریافت شماره "${r.receiptNo}" به مبلغ ${toPersianDigits(formatWithCommas(r.amount))} ریال اطمینان دارید؟`,
      () => {
        const updated = (db.treasuryReceipts || []).filter(item => item.id !== r.id);
        onUpdateDb({
          ...db,
          treasuryReceipts: updated
        });
        const remainingPeriodNos = updated
          .filter(item => item.periodId === activePeriodId)
          .map(item => item.receiptNo);
        void rewindDocSequenceOnDelete('treasury_receipt', activePeriodId, r.receiptNo, remainingPeriodNos);
      }
    );
  };

  const handleExportExcel = () => {
    const rows = filteredReceipts.map(r => {
      const br = getReceiptChannelBreakdown(r);
      return {
        'شماره سند': r.receiptNo,
        'مبدأ': isSepidarTaggedRecord(r) ? 'سپیدار' : 'ERP',
        'تاریخ': r.date,
        'زمان': r.time || '',
        'طرف مقابل': r.counterpartyName,
        'روش دریافت': formatReceiptMethodLabelFa(r.paymentMethod),
        'مبلغ کل (ریال)': r.amount,
        'سهم نقدی (ریال)': br.cashRial,
        'سهم کارتخوان (ریال)': br.posRial,
        'سهم حواله بانکی (ریال)': br.bankTransferRial,
        'سهم چک (ریال)': br.chequeRial,
        'بابت / سرفصل': r.category || '',
        'توضیحات': r.description || '',
        'وضعیت': r.status === 'confirmed' ? 'تایید شده' : r.status === 'pending' ? 'در انتظار' : 'لغو شده',
      };
    });
    exportRowsToExcel(rows, 'اسناد دریافتی', 'گزارش_اسناد_دریافتی_خزانه');
  };

  const handleDownloadTemplate = () => {
    downloadTemplateExcel(
      ['شماره سند', 'تاریخ', 'طرف مقابل', 'روش دریافت', 'مبلغ (ریال)', 'بابت / سرفصل', 'کد پیگیری', 'توضیحات', 'وضعیت'],
      [{
        'شماره سند': 'REC-140501-001',
        'تاریخ': getTodayJalali(),
        'طرف مقابل': 'مشتری فروشگاهی',
        'روش دریافت': 'کارتخوان',
        'مبلغ (ریال)': 25000000,
        'بابت / سرفصل': RECEIPT_CATEGORIES[0],
        'کد پیگیری': '984512098',
        'توضیحات': '',
        'وضعیت': 'تایید شده',
      }],
      'قالب_دریافت',
      'نمونه_اسناد_دریافتی_خزانه'
    );
  };

  const handleImportExcel = async (file: File) => {
    try {
      const rows = await readSpreadsheetRows(file);
      if (rows.length === 0) return;
      const currentList = db.treasuryReceipts || [];
      const genId = createSimpleIdGenerator(currentList, getPrefixForCollection('treasuryReceipts'));
      const imported: TreasuryReceipt[] = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const party = pickRowField(row, ['طرف مقابل', 'مشتری', 'counterpartyName']);
        const amt = parseNumber(pickRowField(row, ['مبلغ (ریال)', 'مبلغ', 'amount']));
        if (!party || amt <= 0) continue;
        const methodRaw = pickRowField(row, ['روش دریافت', 'روش', 'paymentMethod']);
        const method: 'cash' | 'pos' | 'bank_transfer' | 'cheque' =
          methodRaw.includes('حواله') || methodRaw === 'bank_transfer'
            ? 'bank_transfer'
            : methodRaw.includes('نقد') || methodRaw === 'cash'
            ? 'cash'
            : methodRaw.includes('چک') || methodRaw === 'cheque'
            ? 'cheque'
            : 'pos';
        const statusRaw = pickRowField(row, ['وضعیت', 'status']);
        const statusVal: TreasuryReceipt['status'] =
          statusRaw.includes('انتظار') || statusRaw.includes('پیش‌نویس') || statusRaw === 'pending' || statusRaw === 'draft'
            ? 'draft'
            : statusRaw.includes('لغو') || statusRaw.includes('باطل') || statusRaw === 'cancelled'
            ? 'cancelled'
            : 'confirmed';
        const refCode = pickRowField(row, ['کد پیگیری', 'شماره پیگیری', 'ref']);
        const unifiedImport = buildUnifiedReceiptFieldsFromLines(
          [
            createDefaultPaymentLine(
              {
                method,
                amount: amt,
                posTrackingNo: method === 'pos' ? refCode : undefined,
                bankTransferRef: method === 'bank_transfer' ? refCode : undefined,
                chequeDetails:
                  method === 'cheque'
                    ? {
                        chequeNo: refCode || `IMP-${i + 1}`,
                        sayadNo: '',
                        dueDate: pickRowField(row, ['تاریخ', 'date']) || getTodayJalali(),
                        bankName: 'بانک ملت',
                        drawerName: party,
                        status: 'pending',
                      }
                    : undefined,
              },
              getBuildDefaults(party)
            ),
          ],
          getBuildDefaults(party)
        );
        imported.push({
          id: genId(),
          periodId: activePeriodId,
          receiptNo: pickRowField(row, ['شماره سند', 'receiptNo']) || `REC-IMP-${receipts.length + i + 1}`,
          date: pickRowField(row, ['تاریخ', 'date']) || getTodayJalali(),
          time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
          counterpartyType: 'customer',
          counterpartyName: party,
          ...unifiedImport,
          category: pickRowField(row, ['بابت / سرفصل', 'بابت', 'category']) || RECEIPT_CATEGORIES[0],
          description: pickRowField(row, ['توضیحات', 'شرح', 'description']),
          registeredBy: 'ورود از اکسل',
          status: statusVal,
          createdAt: new Date().toLocaleDateString('fa-IR'),
        });
      }
      if (imported.length > 0) {
        onUpdateDb({ ...db, treasuryReceipts: [...imported, ...currentList] });
      }
    } catch (err) {
      console.error('Receipts import error:', err);
    }
  };

  const hasActiveFilters = Boolean(searchQuery.trim() || methodFilter !== 'all' || categoryFilter !== 'all' || statusFilter !== 'all');
  const handleClearFilters = () => {
    setSearchQuery('');
    setMethodFilter('all');
    setCategoryFilter('all');
    setStatusFilter('all');
  };

  return (
    <div className="space-y-6">
      {/* Unified KPI Strip */}
      <KpiStrip
        items={[
          { label: 'کل اسناد دریافتی', value: stats.totalCount, sublabel: 'سند' },
          { label: 'مجموع دریافتی تاییدشده', value: toPersianDigits(formatWithCommas(stats.totalAmount)), sublabel: 'ریال', tone: 'success' },
          { label: 'دریافتی از کارتخوان (POS)', value: toPersianDigits(formatWithCommas(stats.posAmount)), sublabel: 'ریال', tone: 'info' },
          { label: 'حواله بانکی و ساتنا/پایا', value: toPersianDigits(formatWithCommas(stats.bankAmount)), sublabel: 'ریال', tone: 'warning' },
        ]}
      />

      {/* Main Container */}
      {activeSubView === 'form' ? (
        /* Form View */
        <div className="bg-slate-900/95 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-6">
          <div className="flex items-center justify-between border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-emerald-500/10 border border-emerald-500/20 rounded-xl text-emerald-400">
                <ArrowDownLeft className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {editingReceipt ? 'ویرایش سند دریافت وجه' : 'ثبت سند دریافت جدید (نقد / کارتخوان / حواله / چک)'}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">ثبت آنی واریز به حساب، کارتخوان یا ورود وجه به صندوق و خزانه</p>
              </div>
            </div>
            <button
              onClick={() => setActiveSubView('list')}
              className="p-2 hover:bg-slate-800 rounded-xl text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          <form onSubmit={handleSave} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-xs">
              {/* Receipt No */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Hash className="w-3.5 h-3.5 text-emerald-400" />
                  شماره سند دریافت <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={receiptNo}
                  onChange={(e) => setReceiptNo(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors font-mono"
                  required
                />
              </div>

              {/* Date */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-emerald-400" />
                  تاریخ دریافت <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors font-mono"
                  required
                />
              </div>

              {/* Time */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-emerald-400" />
                  ساعت دریافت
                </label>
                <input
                  type="text"
                  value={time}
                  onChange={(e) => setTime(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors font-mono"
                />
              </div>

              {/* Counterparty Type */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">نوع طرف حساب</label>
                <select
                  value={counterpartyType}
                  onChange={(e) => setCounterpartyType(e.target.value as any)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                >
                  <option value="customer">مشتری / خریدار</option>
                  <option value="personnel">پرسنل / همکار</option>
                  <option value="shareholder">سهامدار / شریک تجاری</option>
                  <option value="other">متفرقه / فروشگاهی</option>
                </select>
              </div>

              {/* Counterparty Select or Name */}
              {counterpartyType === 'customer' ? (
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">
                    انتخاب مشتری <span className="text-rose-400">*</span>
                  </label>
                  <select
                    value={counterpartyId}
                    onChange={(e) => handleCustomerChange(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                    required
                  >
                    <option value="">-- انتخاب مشتری از لیست --</option>
                    {customers.map(c => (
                      <option key={c.id} value={c.id}>{c.name} ({c.code})</option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">
                    نام پرداخت‌کننده / طرف حساب <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    placeholder="مثال: آقای حسینی (مشتری نقدی)"
                    value={counterpartyName}
                    onChange={(e) => setCounterpartyName(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                    required
                  />
                </div>
              )}

              {/* Total Receipt Amount (Auto-computed from unified payment lines) */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Banknote className="w-3.5 h-3.5 text-emerald-400" />
                    جمع کل سند دریافت (ریال)
                  </span>
                  {totalReceiptAmount > 0 && (
                    <span className="text-[10px] text-amber-400 font-normal truncate max-w-[180px]">
                      {numberToWordsPersian(totalReceiptAmount)} ریال
                    </span>
                  )}
                </label>
                <div className="w-full bg-emerald-50 dark:bg-slate-950/90 border border-emerald-200 dark:border-emerald-500/30 rounded-xl p-3 text-emerald-700 dark:text-emerald-400 font-black text-sm text-left font-mono">
                  {toPersianDigits(formatWithCommas(totalReceiptAmount))} ریال
                </div>
              </div>

              {/* Category */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">بابت / سرفصل دریافت</label>
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                >
                  {RECEIPT_CATEGORIES.map(cat => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </select>
              </div>

              {/* Cashier In Charge */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">صندوق‌دار / تحویل‌گیرنده</label>
                <select
                  value={cashierId}
                  onChange={(e) => setCashierId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                >
                  <option value="">-- بدون صندوق‌دار خاص --</option>
                  {cashiers.map(c => (
                    <option key={c.id} value={c.id}>{c.fullName} ({c.code})</option>
                  ))}
                </select>
              </div>

              {/* Inline Validation Error */}
              {formError && (
                <div className="md:col-span-3 flex items-center gap-2 rounded-xl border border-rose-200 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-500/10 px-3.5 py-2.5 text-xs font-bold text-rose-700 dark:text-rose-300">
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Unified Multi-Channel Payment Lines Editor (POS Default) */}
              <div className="md:col-span-3">
                <UnifiedReceiptPaymentLinesEditor
                  lines={paymentLines}
                  onChange={(next) => {
                    setPaymentLines(next);
                    if (formError) setFormError(null);
                  }}
                  allowedMethods={['pos', 'cash', 'bank_transfer', 'cheque']}
                  defaultMethod="pos"
                  posTerminals={posTerminals}
                  bankAccounts={bankAccounts}
                  cashDrawers={cashDrawers}
                  defaultDrawerName={counterpartyName}
                />
              </div>

              {/* Status */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">وضعیت تایید سند</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as any)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                >
                  <option value="confirmed">تایید شده و موثر در موجودی</option>
                  <option value="pending">در انتظار تایید حسابداری</option>
                  <option value="cancelled">باطل / لغو شده</option>
                </select>
              </div>

              {/* Description */}
              <div className="md:col-span-3 space-y-1.5">
                <label className="text-slate-300 font-bold">شرح کامل سند دریافت</label>
                <textarea
                  rows={2}
                  placeholder="توضیحات تکمیلی، شماره فاکتور فروش تسویه‌شده، علت تخفیف یا توضیحات دیگر..."
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors text-xs"
                />
              </div>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-3 pt-4 border-t border-slate-800">
              <button
                type="button"
                onClick={() => setActiveSubView('list')}
                className="px-5 py-2.5 rounded-xl border border-slate-800 text-slate-300 hover:bg-slate-800 text-xs font-bold transition-all cursor-pointer"
              >
                انصراف
              </button>
              <button
                type="submit"
                className="px-6 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold flex items-center gap-2 shadow-lg shadow-rose-600/30 transition-all cursor-pointer"
              >
                <Save className="w-4 h-4" />
                {editingReceipt ? 'ذخیره تغییرات' : 'ثبت نهایی سند دریافت'}
              </button>
            </div>
          </form>
        </div>
      ) : (
        /* List View */
        <div className="bg-slate-900/95 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-6">
          {/* Uniform Treasury Date Filter Bar */}
          <TreasuryDateFilterBar
            dateFilterMode={dateFilterMode}
            setDateFilterMode={setDateFilterMode}
            specificDate={specificDate}
            setSpecificDate={setSpecificDate}
            fromDate={fromDate}
            setFromDate={setFromDate}
            toDate={toDate}
            setToDate={setToDate}
            title="فیلتر زمانی اسناد دریافت وجه:"
            colorScheme="emerald"
          />

          {/* Unified Toolbar & Filter Bar */}
          <UnifiedToolbar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="جستجو با شماره سند، نام مشتری، کد پیگیری، شرح..."
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            onDownloadTemplate={handleDownloadTemplate}
            onImportExcel={handleImportExcel}
            onExportExcel={handleExportExcel}
            onPrint={() => printElement('receipts-table-print', 'فهرست اسناد دریافتی')}
            onAdd={handleOpenNew}
            addLabel="ثبت سند دریافت جدید"
          />

          <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-3">
            <div>
              <label className={UNIFIED_FILTER_LABEL_CLASS}>روش دریافت وجه</label>
              <select
                value={methodFilter}
                onChange={(e) => setMethodFilter(e.target.value)}
                className={UNIFIED_FILTER_SELECT_CLASS}
              >
                <option value="all">همه روش‌های دریافت</option>
                <option value="pos">کارتخوان (POS)</option>
                <option value="bank_transfer">حواله بانکی</option>
                <option value="cash">نقدی</option>
                <option value="cheque">چک صیادی</option>
                <option value="composite">ترکیبی چندکاناله</option>
              </select>
            </div>
            <div>
              <label className={UNIFIED_FILTER_LABEL_CLASS}>بابت / سرفصل دریافت</label>
              <select
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className={UNIFIED_FILTER_SELECT_CLASS}
              >
                <option value="all">همه سرفصل‌ها</option>
                {RECEIPT_CATEGORIES.map(cat => (
                  <option key={cat} value={cat}>{cat}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت سند</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className={UNIFIED_FILTER_SELECT_CLASS}
              >
                <option value="all">همه وضعیت‌ها</option>
                <option value="confirmed">تایید شده</option>
                <option value="pending">در انتظار</option>
                <option value="cancelled">لغو شده</option>
              </select>
            </div>
          </UnifiedFilterBar>

          {/* Receipts Table */}
          <div id="receipts-table-print" className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950/60">
            <table className="w-full text-right text-xs text-slate-300">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800 font-bold select-none">
                <tr>
                  <th className="p-3.5">#</th>
                  <th className="p-3.5">شماره سند / تاریخ</th>
                  <th className="p-3.5">طرف مقابل</th>
                  <th className="p-3.5">روش و محل واریز</th>
                  <th className="p-3.5">بابت / شرح</th>
                  <th className="p-3.5 text-left">مبلغ دریافتی (ریال)</th>
                  <th className="p-3.5 text-center">وضعیت</th>
                  <th className="p-3.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredReceipts.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      هیچ سند دریافتی با فیلترهای انتخابی یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredReceipts.map((r, index) => {
                    const comp = isCompositeReceipt(r);
                    const lines = getReceiptPaymentLines(r);
                    const fromSepidar = isSepidarTaggedRecord(r);
                    return (
                      <tr key={r.id} className="hover:bg-slate-900/50 transition-colors">
                        <td className="p-3.5 text-slate-500 font-mono">{toPersianDigits(index + 1)}</td>
                        <td className="p-3.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-emerald-400">{r.receiptNo}</span>
                            {fromSepidar && (
                              <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/35 text-cyan-300 text-[10px] font-bold">
                                سپیدار
                              </span>
                            )}
                          </div>
                          <span className="font-mono text-[10px] text-slate-400 block mt-0.5">
                            {toPersianDigits(r.date)} {r.time ? `- ${toPersianDigits(r.time)}` : ''}
                          </span>
                        </td>
                        <td className="p-3.5">
                          <div className="font-bold text-white flex items-center gap-1">
                            <User className="w-3.5 h-3.5 text-slate-400" />
                            {r.counterpartyName}
                          </div>
                          <span className="text-[10px] text-slate-500 block">
                            {r.counterpartyType === 'customer' ? 'مشتری' : r.counterpartyType === 'supplier' ? 'تأمین‌کننده' : r.counterpartyType === 'personnel' ? 'پرسنل' : 'متفرقه'}
                          </span>
                        </td>
                        <td className="p-3.5">
                          {comp ? (
                            <div className="space-y-1">
                              <div className="flex items-center gap-1.5 font-bold text-cyan-300">
                                <Layers className="w-3.5 h-3.5 text-cyan-400" />
                                <span>ترکیبی ({toPersianDigits(lines.length)} قلم)</span>
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {lines.map((ln) => (
                                  <span
                                    key={ln.id}
                                    className="px-1.5 py-0.5 rounded bg-slate-800/90 border border-slate-700 text-[10px] text-slate-200 font-mono"
                                  >
                                    {formatReceiptMethodLabelFa(ln.method).split(' ')[0]}: {toPersianDigits(formatWithCommas(ln.amount))}
                                  </span>
                                ))}
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex items-center gap-1.5 font-bold text-slate-200">
                                {r.paymentMethod === 'pos' && <CreditCard className="w-3.5 h-3.5 text-cyan-400" />}
                                {r.paymentMethod === 'bank_transfer' && <Landmark className="w-3.5 h-3.5 text-purple-400" />}
                                {r.paymentMethod === 'cash' && <Vault className="w-3.5 h-3.5 text-amber-400" />}
                                {r.paymentMethod === 'cheque' && <FileText className="w-3.5 h-3.5 text-emerald-400" />}
                                {formatReceiptMethodLabelFa(r.paymentMethod)}
                              </div>
                              {r.paymentMethod === 'pos' && (
                                <span className="font-mono text-[10px] text-slate-400 block mt-0.5">
                                  {r.posTrackingNo ? `پیگیری: ${r.posTrackingNo}` : 'پوز فروشگاه'}
                                </span>
                              )}
                              {r.paymentMethod === 'bank_transfer' && (
                                <span className="font-mono text-[10px] text-slate-400 block mt-0.5">
                                  {r.bankTransferRef ? `رهگیری: ${r.bankTransferRef}` : 'حساب بانکی'}
                                </span>
                              )}
                              {r.paymentMethod === 'cash' && (
                                <span className="text-[10px] text-slate-400 block mt-0.5">
                                  صندوق نقدی
                                </span>
                              )}
                              {r.paymentMethod === 'cheque' && r.chequeDetails && (
                                <div className="mt-0.5 space-y-0.5 font-mono text-[10px]">
                                  <div className="text-emerald-400 flex items-center gap-1">
                                    <span>صیاد: {toPersianDigits(r.chequeDetails.sayadNo)}</span>
                                  </div>
                                  <div className="text-slate-400">
                                    {r.chequeDetails.bankName} - سررسید: {toPersianDigits(r.chequeDetails.dueDate)}
                                  </div>
                                </div>
                              )}
                            </>
                          )}
                        </td>
                        <td className="p-3.5 max-w-[200px]">
                          <div className="font-medium text-slate-200 truncate">{r.category}</div>
                          <span className="text-[10px] text-slate-500 block truncate">{r.description || '-'}</span>
                        </td>
                        <td className="p-3.5 text-left font-mono">
                          <div className="font-black text-sm text-emerald-400">
                            {toPersianDigits(formatWithCommas(r.amount))}
                          </div>
                          <span className="text-[10px] text-slate-500 font-normal">ریال</span>
                        </td>
                        <td className="p-3.5 text-center">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold ${
                            r.status === 'confirmed'
                              ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20' 
                              : r.status === 'pending'
                              ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                              : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                          }`}>
                            {r.status === 'confirmed' ? 'تایید شده' : r.status === 'pending' ? 'در انتظار' : 'لغو شده'}
                          </span>
                        </td>
                        <td className="p-3.5 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleOpenEdit(r)}
                              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                              title="ویرایش سند"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDelete(r)}
                              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-rose-400 transition-colors cursor-pointer"
                              title="حذف سند"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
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
    </div>
  );
}
