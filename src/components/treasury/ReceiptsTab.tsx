/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import { AppDatabase, TreasuryReceipt, TreasuryReceiptPaymentLine } from '../../types';
import { 
  ArrowDownLeft, Plus, Search, Edit2, Trash2, CheckCircle, XCircle, 
  CreditCard, Landmark, Vault, FileText, Hash, FileSpreadsheet, Printer, 
  Save, X, Calendar, Clock, User, Banknote, ShieldCheck, Eye, RefreshCw,
  Building, CheckCircle2, ChevronDown, Layers
} from 'lucide-react';
import { 
  toPersianDigits, formatWithCommas, parseNumber, printElement, matchPersianString,
  getTodayJalali, getRelativeJalaliDate, isJalaliDateInRange, normalizeJalaliDate, numberToWordsPersian
} from '../../utils/persianUtils';
import TreasuryDateFilterBar, { DateFilterMode } from './TreasuryDateFilterBar';
import { nextSimpleId, createSimpleIdGenerator, getPrefixForCollection } from '../../utils/simpleId';
import {
  derivePrimaryPaymentMethod,
  formatReceiptMethodLabelFa,
  getReceiptChannelBreakdown,
  getReceiptPaymentLines,
  isCompositeReceipt,
  isSepidarTaggedRecord,
  receiptMatchesMethodFilter,
} from '../../shared/treasuryReceipt';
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

  // Form State
  const [receiptNo, setReceiptNo] = useState('');
  const [date, setDate] = useState(getTodayJalali());
  const [time, setTime] = useState(new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }));
  const [counterpartyType, setCounterpartyType] = useState<'customer' | 'supplier' | 'personnel' | 'shareholder' | 'other'>('customer');
  const [counterpartyId, setCounterpartyId] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [paymentMethod, setPaymentMethod] = useState<'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'composite'>('pos');
  const [paymentLines, setPaymentLines] = useState<TreasuryReceiptPaymentLine[]>([]);
  const [amount, setAmount] = useState<number>(0);
  const [category, setCategory] = useState(RECEIPT_CATEGORIES[0]);
  const [description, setDescription] = useState('');
  const [status, setStatus] = useState<'confirmed' | 'draft' | 'pending' | 'cancelled'>('confirmed');

  // Account / Target Fields
  const [cashDrawerId, setCashDrawerId] = useState('');
  const [posTerminalId, setPosTerminalId] = useState('');
  const [posTrackingNo, setPosTrackingNo] = useState('');
  const [bankAccountId, setBankAccountId] = useState('');
  const [bankTransferRef, setBankTransferRef] = useState('');
  const [cashierId, setCashierId] = useState('');

  // Cheque Fields
  const [chequeNo, setChequeNo] = useState('');
  const [sayadNo, setSayadNo] = useState('');
  const [dueDate, setDueDate] = useState(getTodayJalali());
  const [bankName, setBankName] = useState('بانک ملی ایران');
  const [drawerName, setDrawerName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [isGuaranteed, setIsGuaranteed] = useState(true);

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

  const handleOpenNew = () => {
    setEditingReceipt(null);
    const seq = (receipts.length + 1).toString().padStart(3, '0');
    setReceiptNo(`REC-140501-${seq}`);
    setDate(getTodayJalali());
    setTime(new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }));
    setCounterpartyType('customer');
    setCounterpartyId(customers[0]?.id || '');
    setCounterpartyName(customers[0]?.name || '');
    setPaymentMethod('pos');
    setPaymentLines([]);
    setAmount(0);
    setCategory(RECEIPT_CATEGORIES[0]);
    setDescription('');
    setStatus('confirmed');

    setCashDrawerId(cashDrawers[0]?.id || '');
    setPosTerminalId(posTerminals[0]?.id || '');
    setPosTrackingNo('');
    setBankAccountId(bankAccounts[0]?.id || '');
    setBankTransferRef('');
    setCashierId(cashiers[0]?.id || '');

    setChequeNo('');
    setSayadNo('');
    setDueDate(getTodayJalali());
    setBankName('بانک ملی ایران');
    setDrawerName(customers[0]?.name || '');
    setBranchName('مرکزی');
    setIsGuaranteed(true);

    setActiveSubView('form');
  };

  const handleOpenEdit = (r: TreasuryReceipt) => {
    setEditingReceipt(r);
    setReceiptNo(r.receiptNo);
    setDate(r.date);
    setTime(r.time || '');
    setCounterpartyType(r.counterpartyType);
    setCounterpartyId(r.counterpartyId || '');
    setCounterpartyName(r.counterpartyName);
    const composite = isCompositeReceipt(r);
    setPaymentMethod(composite ? 'composite' : r.paymentMethod);
    setPaymentLines(composite ? getReceiptPaymentLines(r) : []);
    setAmount(r.amount);
    setCategory(r.category || RECEIPT_CATEGORIES[0]);
    setDescription(r.description || '');
    setStatus(r.status);

    setCashDrawerId(r.cashDrawerId || '');
    setPosTerminalId(r.posTerminalId || '');
    setPosTrackingNo(r.posTrackingNo || '');
    setBankAccountId(r.bankAccountId || '');
    setBankTransferRef(r.bankTransferRef || '');
    setCashierId(r.cashierId || '');

    if (r.chequeDetails) {
      setChequeNo(r.chequeDetails.chequeNo);
      setSayadNo(r.chequeDetails.sayadNo);
      setDueDate(r.chequeDetails.dueDate);
      setBankName(r.chequeDetails.bankName);
      setDrawerName(r.chequeDetails.drawerName);
      setBranchName(r.chequeDetails.branchName || '');
      setIsGuaranteed(r.chequeDetails.isGuaranteed !== false);
    }
    setActiveSubView('form');
  };

  const handlePaymentMethodChange = (nextMethod: 'cash' | 'pos' | 'bank_transfer' | 'cheque' | 'composite') => {
    setPaymentMethod(nextMethod);
    if (nextMethod === 'composite' && paymentLines.length === 0) {
      setPaymentLines([
        {
          id: `ln-${Date.now()}-1`,
          method: 'pos',
          amount: amount > 0 ? amount : 0,
          posTerminalId: posTerminals[0]?.id || undefined,
          bankAccountId: posTerminals[0]?.bankAccountId || bankAccounts[0]?.id || undefined,
        },
        {
          id: `ln-${Date.now()}-2`,
          method: 'cash',
          amount: 0,
          cashDrawerId: cashDrawers[0]?.id || undefined,
        },
      ]);
    }
  };

  const addCompositeLine = () => {
    setPaymentLines(prev => [
      ...prev,
      {
        id: `ln-${Date.now()}-${prev.length + 1}`,
        method: 'cash',
        amount: 0,
        cashDrawerId: cashDrawers[0]?.id || undefined,
      },
    ]);
  };

  const updateCompositeLine = (lineId: string, patch: Partial<TreasuryReceiptPaymentLine>) => {
    setPaymentLines(prev =>
      prev.map(ln => {
        if (ln.id !== lineId) return ln;
        const merged = { ...ln, ...patch };
        if (patch.method) {
          if (patch.method === 'cash' && !merged.cashDrawerId) merged.cashDrawerId = cashDrawers[0]?.id;
          if (patch.method === 'pos' && !merged.posTerminalId) {
            merged.posTerminalId = posTerminals[0]?.id;
            merged.bankAccountId = posTerminals[0]?.bankAccountId || bankAccounts[0]?.id;
          }
          if (patch.method === 'bank_transfer' && !merged.bankAccountId) merged.bankAccountId = bankAccounts[0]?.id;
        }
        if (patch.posTerminalId) {
          const term = posTerminals.find(p => p.id === patch.posTerminalId);
          if (term?.bankAccountId) merged.bankAccountId = term.bankAccountId;
        }
        return merged;
      })
    );
  };

  const removeCompositeLine = (lineId: string) => {
    setPaymentLines(prev => prev.filter(ln => ln.id !== lineId));
  };

  const compositeTotalAmount = useMemo(
    () => paymentLines.reduce((sum, ln) => sum + (Number(ln.amount) || 0), 0),
    [paymentLines]
  );

  const handleCustomerChange = (cId: string) => {
    setCounterpartyId(cId);
    const found = customers.find(c => c.id === cId);
    if (found) {
      setCounterpartyName(found.name);
      setDrawerName(found.name);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    const isComp = paymentMethod === 'composite';
    const validCompositeLines = isComp
      ? paymentLines.filter(ln => (Number(ln.amount) || 0) > 0)
      : [];
    const effectiveAmount = isComp
      ? validCompositeLines.reduce((sum, ln) => sum + Math.round(Number(ln.amount) || 0), 0)
      : Math.round(Number(amount) || 0);

    if (!counterpartyName.trim() || effectiveAmount <= 0) {
      return;
    }

    const currentList = db.treasuryReceipts || [];
    let updatedList: TreasuryReceipt[];

    let chequeDetails = undefined;
    if (paymentMethod === 'cheque') {
      chequeDetails = {
        chequeNo: chequeNo.trim(),
        sayadNo: sayadNo.trim(),
        dueDate,
        bankName,
        drawerName: drawerName.trim() || counterpartyName.trim(),
        branchName: branchName.trim(),
        isGuaranteed,
        status: 'pending' as const
      };
    }

    const firstCashLine = validCompositeLines.find(l => l.method === 'cash');
    const firstPosLine = validCompositeLines.find(l => l.method === 'pos');
    const firstBankLine = validCompositeLines.find(l => l.method === 'bank_transfer' || l.method === 'pos');

    const receiptObj: TreasuryReceipt = {
      ...(editingReceipt || {}),
      id: editingReceipt ? editingReceipt.id : nextSimpleId(currentList, getPrefixForCollection('treasuryReceipts')),
      periodId: activePeriodId,
      receiptNo: receiptNo.trim(),
      date,
      time,
      counterpartyType,
      counterpartyId: counterpartyId || undefined,
      counterpartyName: counterpartyName.trim(),
      paymentMethod: isComp ? derivePrimaryPaymentMethod(validCompositeLines) : paymentMethod,
      paymentLines: isComp ? validCompositeLines : undefined,
      amount: effectiveAmount,
      bankAccountId: isComp
        ? firstBankLine?.bankAccountId
        : (paymentMethod === 'bank_transfer' || paymentMethod === 'pos') ? bankAccountId : undefined,
      posTerminalId: isComp
        ? firstPosLine?.posTerminalId
        : paymentMethod === 'pos' ? posTerminalId : undefined,
      posTrackingNo: isComp
        ? firstPosLine?.posTrackingNo
        : paymentMethod === 'pos' ? posTrackingNo.trim() : undefined,
      cashDrawerId: isComp
        ? firstCashLine?.cashDrawerId
        : paymentMethod === 'cash' ? cashDrawerId : undefined,
      bankTransferRef: isComp
        ? firstBankLine?.bankTransferRef
        : paymentMethod === 'bank_transfer' ? bankTransferRef.trim() : undefined,
      chequeDetails,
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
        const method: TreasuryReceipt['paymentMethod'] =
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
        imported.push({
          id: genId(),
          periodId: activePeriodId,
          receiptNo: pickRowField(row, ['شماره سند', 'receiptNo']) || `REC-IMP-${receipts.length + i + 1}`,
          date: pickRowField(row, ['تاریخ', 'date']) || getTodayJalali(),
          time: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
          counterpartyType: 'customer',
          counterpartyName: party,
          paymentMethod: method,
          amount: amt,
          bankAccountId: (method === 'bank_transfer' || method === 'pos') ? bankAccounts[0]?.id : undefined,
          posTerminalId: method === 'pos' ? posTerminals[0]?.id : undefined,
          posTrackingNo: method === 'pos' ? refCode : undefined,
          cashDrawerId: method === 'cash' ? cashDrawers[0]?.id : undefined,
          bankTransferRef: method === 'bank_transfer' ? refCode : undefined,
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

              {/* Payment Method */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">
                  روش دریافت وجه <span className="text-rose-400">*</span>
                </label>
                <select
                  value={paymentMethod}
                  onChange={(e) => handlePaymentMethodChange(e.target.value as any)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-emerald-400 font-bold focus:border-emerald-500 outline-none transition-colors"
                >
                  <option value="pos">کارتخوان (POS)</option>
                  <option value="bank_transfer">حواله بانکی / پایا / ساتنا</option>
                  <option value="cash">نقدی به صندوق (Cash)</option>
                  <option value="cheque">چک صیادی بنفش</option>
                  <option value="composite">ترکیبی چندکاناله (نقد + چند کارتخوان + حواله — مشابه سپیدار)</option>
                </select>
              </div>

              {/* Amount */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center justify-between">
                  <span className="flex items-center gap-1.5">
                    <Banknote className="w-3.5 h-3.5 text-emerald-400" />
                    مبلغ دریافتی (ریال) <span className="text-rose-400">*</span>
                  </span>
                  {(paymentMethod === 'composite' ? compositeTotalAmount : amount) > 0 && (
                    <span className="text-[10px] text-amber-400 font-normal truncate max-w-[200px]">
                      {numberToWordsPersian(paymentMethod === 'composite' ? compositeTotalAmount : amount)} ریال
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  value={formatWithCommas(paymentMethod === 'composite' ? compositeTotalAmount : amount)}
                  onChange={(e) => {
                    if (paymentMethod !== 'composite') setAmount(parseNumber(e.target.value));
                  }}
                  readOnly={paymentMethod === 'composite'}
                  className={`w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-emerald-400 font-black text-sm text-left focus:border-emerald-500 outline-none transition-colors font-mono ${paymentMethod === 'composite' ? 'opacity-80 cursor-not-allowed' : ''}`}
                  required
                />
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

              {/* Conditional Method Details */}
              {paymentMethod === 'pos' && (
                <>
                  <div className="space-y-1.5">
                    <label className="text-slate-300 font-bold flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5 text-cyan-400" />
                      دستگاه کارتخوان
                    </label>
                    <select
                      value={posTerminalId}
                      onChange={(e) => setPosTerminalId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                      required
                    >
                      {posTerminals.map(p => (
                        <option key={p.id} value={p.id}>{p.pspName} - پایانه {p.terminalId}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-slate-300 font-bold">شماره پیگیری / ارجاع رسید پوز (RRN)</label>
                    <input
                      type="text"
                      placeholder="مثال: 984512098"
                      value={posTrackingNo}
                      onChange={(e) => setPosTrackingNo(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors font-mono"
                    />
                  </div>
                </>
              )}

              {paymentMethod === 'bank_transfer' && (
                <>
                  <div className="space-y-1.5">
                    <label className="text-slate-300 font-bold flex items-center gap-1.5">
                      <Landmark className="w-3.5 h-3.5 text-purple-400" />
                      حساب بانکی مقصد واریز
                    </label>
                    <select
                      value={bankAccountId}
                      onChange={(e) => setBankAccountId(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                      required
                    >
                      {bankAccounts.map(b => (
                        <option key={b.id} value={b.id}>{b.bankName} - {b.accountNo}</option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-slate-300 font-bold">شماره پیگیری حواله ساتنا/پایا</label>
                    <input
                      type="text"
                      placeholder="مثال: SN-8839210"
                      value={bankTransferRef}
                      onChange={(e) => setBankTransferRef(e.target.value)}
                      className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors font-mono"
                    />
                  </div>
                </>
              )}

              {paymentMethod === 'cash' && (
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold flex items-center gap-1.5">
                    <Vault className="w-3.5 h-3.5 text-amber-400" />
                    صندوق نقدینگی ورودی
                  </label>
                  <select
                    value={cashDrawerId}
                    onChange={(e) => setCashDrawerId(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-emerald-500 outline-none transition-colors"
                    required
                  >
                    {cashDrawers.map(d => (
                      <option key={d.id} value={d.id}>{d.name} ({d.code})</option>
                    ))}
                  </select>
                </div>
              )}

              {paymentMethod === 'composite' && (
                <div className="md:col-span-3 bg-slate-950/90 border border-cyan-500/30 rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                    <div className="flex items-center gap-2">
                      <Layers className="w-4 h-4 text-cyan-400" />
                      <div>
                        <div className="text-xs font-black text-white">اقلام تفکیکی دریافت ترکیبی (مشابه ساختار سپیدار)</div>
                        <div className="text-[11px] text-slate-400">
                          می‌توانید چند روش دریافت (نقد، یک یا چند کارتخوان و حواله بانکی) را در یک سند واحد ثبت کنید؛ در سند حسابداری نیز به تفکیک هر کانال بدهکار می‌شود.
                        </div>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={addCompositeLine}
                      className="px-3 py-1.5 rounded-xl bg-cyan-600/20 border border-cyan-500/40 text-cyan-300 hover:bg-cyan-600/30 text-xs font-bold flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      افزودن ردیف کانال
                    </button>
                  </div>

                  <div className="space-y-2.5">
                    {paymentLines.map((ln, idx) => (
                      <div key={ln.id} className="grid grid-cols-1 md:grid-cols-12 gap-2.5 items-end bg-slate-900/80 border border-slate-800 rounded-xl p-3">
                        <div className="md:col-span-2">
                          <label className="block text-[10px] text-slate-400 mb-1">ردیف {toPersianDigits(idx + 1)} — روش</label>
                          <select
                            value={ln.method}
                            onChange={(e) => updateCompositeLine(ln.id, { method: e.target.value as any })}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white text-xs"
                          >
                            <option value="pos">کارتخوان (POS)</option>
                            <option value="cash">نقدی (صندوق)</option>
                            <option value="bank_transfer">حواله بانکی</option>
                            <option value="cheque">چک صیادی</option>
                          </select>
                        </div>

                        <div className="md:col-span-3">
                          <label className="block text-[10px] text-slate-400 mb-1">مبلغ ردیف (ریال)</label>
                          <input
                            type="text"
                            value={formatWithCommas(ln.amount)}
                            onChange={(e) => updateCompositeLine(ln.id, { amount: parseNumber(e.target.value) })}
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-emerald-300 font-mono font-bold text-left text-xs"
                          />
                        </div>

                        <div className="md:col-span-4">
                          <label className="block text-[10px] text-slate-400 mb-1">
                            {ln.method === 'cash' ? 'صندوق مقصد' : ln.method === 'pos' ? 'دستگاه کارتخوان' : ln.method === 'bank_transfer' ? 'حساب بانکی مقصد' : 'شرح چک'}
                          </label>
                          {ln.method === 'cash' && (
                            <select
                              value={ln.cashDrawerId || ''}
                              onChange={(e) => updateCompositeLine(ln.id, { cashDrawerId: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white text-xs"
                            >
                              <option value="">-- انتخاب صندوق --</option>
                              {cashDrawers.map(d => (
                                <option key={d.id} value={d.id}>{d.name} ({d.code})</option>
                              ))}
                            </select>
                          )}
                          {ln.method === 'pos' && (
                            <select
                              value={ln.posTerminalId || ''}
                              onChange={(e) => updateCompositeLine(ln.id, { posTerminalId: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white text-xs"
                            >
                              <option value="">-- انتخاب کارتخوان --</option>
                              {posTerminals.map(p => (
                                <option key={p.id} value={p.id}>{p.pspName} - {p.terminalId}</option>
                              ))}
                            </select>
                          )}
                          {ln.method === 'bank_transfer' && (
                            <select
                              value={ln.bankAccountId || ''}
                              onChange={(e) => updateCompositeLine(ln.id, { bankAccountId: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white text-xs"
                            >
                              <option value="">-- انتخاب حساب بانکی --</option>
                              {bankAccounts.map(b => (
                                <option key={b.id} value={b.id}>{b.bankName} - {b.accountNo}</option>
                              ))}
                            </select>
                          )}
                          {ln.method === 'cheque' && (
                            <input
                              type="text"
                              placeholder="شماره صیاد / توضیحات چک"
                              value={ln.description || ''}
                              onChange={(e) => updateCompositeLine(ln.id, { description: e.target.value })}
                              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white text-xs"
                            />
                          )}
                        </div>

                        <div className="md:col-span-2">
                          <label className="block text-[10px] text-slate-400 mb-1">کد پیگیری</label>
                          <input
                            type="text"
                            placeholder="RRN / رهگیری"
                            value={ln.method === 'pos' ? (ln.posTrackingNo || '') : (ln.bankTransferRef || '')}
                            onChange={(e) =>
                              updateCompositeLine(
                                ln.id,
                                ln.method === 'pos' ? { posTrackingNo: e.target.value } : { bankTransferRef: e.target.value }
                              )
                            }
                            className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-white font-mono text-xs"
                          />
                        </div>

                        <div className="md:col-span-1 flex justify-end">
                          <button
                            type="button"
                            disabled={paymentLines.length <= 1}
                            onClick={() => removeCompositeLine(ln.id)}
                            className="p-2 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-400 disabled:opacity-40 cursor-pointer"
                            title="حذف ردیف"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {paymentMethod === 'cheque' && (
                <div className="md:col-span-3 bg-gradient-to-br from-slate-950 via-slate-900 to-slate-950 p-5 rounded-2xl border border-emerald-500/30 space-y-4 shadow-xl">
                  {/* Cheque Header Banner */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3">
                    <div className="flex items-center gap-2">
                      <div className="p-2 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-400">
                        <FileText className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-bold text-white text-xs flex items-center gap-2">
                          <span>دریافت و ثبت چک صیادی مشتری (اسناد دریافتنی)</span>
                          <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full font-mono font-normal">
                            سامانه یکپارچه صیاد
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400">اطلاعات این چک به طور یکپارچه در بخش «مدیریت چک‌ها و برگه چک‌ها» قابل پیگیری، وصول، خواباندن به حساب و عودت می‌باشد.</p>
                      </div>
                    </div>

                    <div className="text-[11px] text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1 rounded-xl flex items-center gap-1.5 font-bold">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>ثبت مستقیم در خزانه اسناد دریافتنی</span>
                    </div>
                  </div>

                  {/* Cheque Inputs Grid */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    {/* 16-Digit Sayad No */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold flex items-center justify-between">
                        <span className="flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                          شناسه صیادی ۱۶ رقمی چک <span className="text-rose-400">*</span>
                        </span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {sayadNo.length}/16 رقم
                        </span>
                      </label>
                      <input
                        type="text"
                        placeholder="1102345678901234"
                        value={sayadNo}
                        onChange={(e) => setSayadNo(e.target.value.replace(/\D/g, '').slice(0, 16))}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-emerald-300 font-mono text-center font-bold tracking-wider text-sm focus:border-emerald-500 outline-none"
                        maxLength={16}
                        required
                      />
                    </div>

                    {/* Cheque Serial No */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold flex items-center gap-1.5">
                        <Hash className="w-3.5 h-3.5 text-cyan-400" />
                        شماره سریال برگه چک
                      </label>
                      <input
                        type="text"
                        placeholder="مثال: 789456"
                        value={chequeNo}
                        onChange={(e) => setChequeNo(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white font-mono focus:border-emerald-500 outline-none"
                      />
                    </div>

                    {/* Due Date with Quick Presets */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-amber-400" />
                        تاریخ سررسید چک <span className="text-rose-400">*</span>
                      </label>
                      <input
                        type="text"
                        value={dueDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white font-mono text-center font-bold focus:border-emerald-500 outline-none"
                        placeholder="1405/02/15"
                        required
                      />
                      {/* Presets */}
                      <div className="flex items-center gap-1 pt-1 overflow-x-auto">
                        <button
                          type="button"
                          onClick={() => setDueDate(getRelativeJalaliDate(15))}
                          className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-mono cursor-pointer transition-colors"
                        >
                          +۱۵ روز
                        </button>
                        <button
                          type="button"
                          onClick={() => setDueDate(getRelativeJalaliDate(30))}
                          className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-mono cursor-pointer transition-colors"
                        >
                          +۱ ماه
                        </button>
                        <button
                          type="button"
                          onClick={() => setDueDate(getRelativeJalaliDate(60))}
                          className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-mono cursor-pointer transition-colors"
                        >
                          +۲ ماه
                        </button>
                        <button
                          type="button"
                          onClick={() => setDueDate(getRelativeJalaliDate(90))}
                          className="px-2 py-0.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-[10px] font-mono cursor-pointer transition-colors"
                        >
                          +۳ ماه
                        </button>
                      </div>
                    </div>

                    {/* Bank Name */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold flex items-center gap-1.5">
                        <Building className="w-3.5 h-3.5 text-purple-400" />
                        نام بانک صادرکننده چک
                      </label>
                      <select
                        value={bankName}
                        onChange={(e) => setBankName(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white focus:border-emerald-500 outline-none transition-colors"
                      >
                        <option value="بانک ملی ایران">بانک ملی ایران</option>
                        <option value="بانک ملت">بانک ملت</option>
                        <option value="بانک صادرات ایران">بانک صادرات ایران</option>
                        <option value="بانک تجارت">بانک تجارت</option>
                        <option value="بانک سپه">بانک سپه</option>
                        <option value="بانک پاسارگاد">بانک پاسارگاد</option>
                        <option value="بانک سامان">بانک سامان</option>
                        <option value="بانک پارسیان">بانک پارسیان</option>
                        <option value="بانک آینده">بانک آینده</option>
                        <option value="بانک کشاورزی">بانک کشاورزی</option>
                        <option value="بانک مسکن">بانک مسکن</option>
                        <option value="بانک رفاه کارگران">بانک رفاه کارگران</option>
                        <option value="بانک شهر">بانک شهر</option>
                        <option value="بانک رسالت">بانک قرض‌الحسنه رسالت</option>
                        <option value="بانک مهر ایران">بانک قرض‌الحسنه مهر ایران</option>
                        <option value="پست بانک ایران">پست بانک ایران</option>
                      </select>
                    </div>

                    {/* Branch Name */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold">نام یا کد شعبه بانک</label>
                      <input
                        type="text"
                        placeholder="مثال: شعبه مرکزی کد ۲۱۴"
                        value={branchName}
                        onChange={(e) => setBranchName(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white focus:border-emerald-500 outline-none"
                      />
                    </div>

                    {/* Drawer / Account Holder Name */}
                    <div className="space-y-1.5">
                      <label className="text-slate-300 font-bold flex items-center gap-1.5">
                        <User className="w-3.5 h-3.5 text-emerald-400" />
                        صاحب حساب صادرکننده چک
                      </label>
                      <input
                        type="text"
                        placeholder="نام صادرکننده در سامانه صیاد"
                        value={drawerName || counterpartyName}
                        onChange={(e) => setDrawerName(e.target.value)}
                        className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white focus:border-emerald-500 outline-none"
                      />
                    </div>
                  </div>
                </div>
              )}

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
