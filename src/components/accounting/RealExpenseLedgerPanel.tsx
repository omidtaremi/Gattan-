/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Phase 2: Real Expense Ledger Panel (دفتر هزینه واقعی)
 * - Multi-line real expense vouchers with gross/discount/tax/ancillary/net in Rials
 * - Live double-entry Journal Preview & Treasury Effect Preview BEFORE approval
 * - Approval posts balanced GL voucher & optionally creates a linked TreasuryPayment (no double-counting)
 * - Subsequent settlement payments for credit/partial expenses debit Accounts Payable (never re-debit Expense)
 * - Reject/Void workflow with automatic GL reversal if already posted
 * - Excel/CSV template, validated bulk import (with duplicate & row-error reporting) & Excel export
 * - Aggregated & detailed reports by month, expense account, cost center, counterparty, and status
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  CheckCircle2,
  XCircle,
  CreditCard,
  Eye,
  Edit3,
  Trash2,
  BarChart3,
  FileText,
  Sparkles,
  AlertTriangle,
  RefreshCw,
  Receipt,
  Scale,
} from 'lucide-react';
import type { AppDatabase, TreasuryPayment, User } from '../../types';
import {
  EXPENSE_PAYMENT_MODE_LABELS_FA,
  EXPENSE_STATUS_LABELS_FA,
  computeExpenseLineNet,
  roundRial,
  type AccAccount,
  type AccExpensePaymentMode,
  type AccExpenseStatus,
  type AccExpenseVoucher,
  type AccSubledger,
} from '../../shared/accounting';
import { canApproveExpenseVouchers } from '../../shared/rbac';
import {
  approveExpenseVoucherApi,
  bulkImportExpensesApi,
  fetchAccounts,
  fetchExpenseReports,
  fetchExpenseVouchers,
  fetchSubledgers,
  previewExpenseVoucherApi,
  recordExpensePaymentApi,
  rejectOrVoidExpenseApi,
  saveExpenseVoucherApi,
  seedDefaultCoa,
} from '../../services/accountingService';
import { formatWithCommas, getTodayJalali, parseNumber, toPersianDigits } from '../../utils/persianUtils';
import { nextSimpleId } from '../../utils/simpleId';
import {
  downloadTemplateExcel,
  exportRowsToExcel,
  pickRowField,
  readSpreadsheetRows,
} from '../../utils/tableIoUtils';
import ShamsiDatePicker from '../ShamsiDatePicker';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, KpiStrip, UnifiedModal, UnifiedToolbar } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  activeBranchId: string;
  currentUser: User | null;
}

interface DraftExpenseLine {
  accountId: string;
  subledgerId: string;
  costCenter: string;
  description: string;
  grossAmount: number;
  discountAmount: number;
  taxAmount: number;
  ancillaryAmount: number;
}

const COST_CENTER_SUGGESTIONS = [
  'کارگاه و تولید',
  'توزیع و فروش',
  'اداری و عمومی',
  'فروشگاه و کافه',
  'انبار و لجستیک',
  'مالی و بانکی',
];

export const RealExpenseLedgerPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activePeriodId,
  activeBranchId,
  currentUser,
}) => {
  const feedback = useErpFeedback();
  const canApprove = canApproveExpenseVouchers(currentUser);

  const [subView, setSubView] = useState<'list' | 'reports'>('list');
  const [loading, setLoading] = useState(false);
  const [accounts, setAccounts] = useState<AccAccount[]>([]);
  const [subledgers, setSubledgers] = useState<AccSubledger[]>([]);
  const [expenses, setExpenses] = useState<AccExpenseVoucher[]>([]);
  const [reportData, setReportData] = useState<any>(null);

  // Filters
  const [statusFilter, setStatusFilter] = useState<AccExpenseStatus | 'all'>('all');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Composer Modal state
  const [showComposer, setShowComposer] = useState(false);
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [invoiceNo, setInvoiceNo] = useState('');
  const [expenseDate, setExpenseDate] = useState(getTodayJalali());
  const [counterpartyType, setCounterpartyType] = useState<'supplier' | 'personnel' | 'other'>('supplier');
  const [counterpartyId, setCounterpartyId] = useState('');
  const [counterpartyName, setCounterpartyName] = useState('');
  const [counterpartySubledgerId, setCounterpartySubledgerId] = useState('');
  const [payableAccountId, setPayableAccountId] = useState('');
  const [paymentAccountId, setPaymentAccountId] = useState('');
  const [paymentSubledgerId, setPaymentSubledgerId] = useState('');
  const [taxAccountId, setTaxAccountId] = useState('');
  const [costCenter, setCostCenter] = useState('اداری و عمومی');
  const [description, setDescription] = useState('');
  const [attachmentName, setAttachmentName] = useState('');
  const [paymentMode, setPaymentMode] = useState<AccExpensePaymentMode>('bank');
  const [initialPaidAmount, setInitialPaidAmount] = useState<number>(0);
  const [lines, setLines] = useState<DraftExpenseLine[]>([]);
  const [previewData, setPreviewData] = useState<any>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // Approve Modal (with optional linked Treasury Payment recording)
  const [approveTarget, setApproveTarget] = useState<AccExpenseVoucher | null>(null);
  const [recordTreasuryOnApprove, setRecordTreasuryOnApprove] = useState(true);
  const [treasuryBankId, setTreasuryBankId] = useState('');
  const [treasuryCashId, setTreasuryCashId] = useState('');

  // Settlement Payment Modal
  const [settleTarget, setSettleTarget] = useState<AccExpenseVoucher | null>(null);
  const [settleDate, setSettleDate] = useState(getTodayJalali());
  const [settleAmount, setSettleAmount] = useState(0);
  const [settleMethod, setSettleMethod] = useState<'cash' | 'bank' | 'cheque'>('bank');
  const [settleAccountId, setSettleAccountId] = useState('');
  const [settleSubledgerId, setSettleSubledgerId] = useState('');
  const [settleRef, setSettleRef] = useState('');
  const [settleNote, setSettleNote] = useState('');
  const [recordTreasuryOnSettle, setRecordTreasuryOnSettle] = useState(true);

  // Reject/Void Modal
  const [actionTarget, setActionTarget] = useState<{ exp: AccExpenseVoucher; action: 'reject' | 'void' } | null>(null);
  const [actionReason, setActionReason] = useState('');

  // Detail View Modal
  const [detailTarget, setDetailTarget] = useState<AccExpenseVoucher | null>(null);

  // Bulk Import Result Modal
  const [importResult, setImportResult] = useState<{
    importedCount: number;
    errorCount: number;
    errors: Array<{ rowNumber: number; message: string }>;
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [accRes, subRes, expRes, repRes] = await Promise.all([
        fetchAccounts(activeBranchId),
        fetchSubledgers(undefined, activeBranchId),
        fetchExpenseVouchers(
          activePeriodId,
          { status: statusFilter, dateFrom, dateTo, search },
          activeBranchId
        ),
        fetchExpenseReports(activePeriodId, { status: statusFilter, dateFrom, dateTo }, activeBranchId),
      ]);
      setAccounts(accRes.accounts || []);
      setSubledgers(subRes.subledgers || []);
      setExpenses(expRes.expenses || []);
      setReportData(repRes.report || null);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بارگذاری دفتر هزینه واقعی');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, statusFilter, dateFrom, dateTo, search, feedback]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Derived account lists
  const postableAccounts = useMemo(
    () => accounts.filter((a) => a.isPostable && a.isActive),
    [accounts]
  );
  const expenseAccounts = useMemo(
    () => postableAccounts.filter((a) => a.category === 'expense' || a.category === 'cogs'),
    [postableAccounts]
  );
  const paymentAccounts = useMemo(
    () =>
      postableAccounts.filter(
        (a) =>
          a.code.startsWith('111') ||
          a.code.startsWith('212') ||
          a.title.includes('صندوق') ||
          a.title.includes('بانک') ||
          a.title.includes('چک')
      ),
    [postableAccounts]
  );
  const payableAccounts = useMemo(
    () =>
      postableAccounts.filter(
        (a) => a.category === 'liability' || a.code.startsWith('211') || a.title.includes('پرداختنی')
      ),
    [postableAccounts]
  );
  const taxAccounts = useMemo(
    () =>
      postableAccounts.filter(
        (a) => a.code.startsWith('115') || a.title.includes('ارزش افزوده') || a.title.includes('مالیات')
      ),
    [postableAccounts]
  );

  const defaultBankAcc = useMemo(
    () => paymentAccounts.find((a) => a.code === '11102') || paymentAccounts[0],
    [paymentAccounts]
  );
  const defaultCashAcc = useMemo(
    () => paymentAccounts.find((a) => a.code === '11101') || paymentAccounts[0],
    [paymentAccounts]
  );
  const defaultChequeAcc = useMemo(
    () => paymentAccounts.find((a) => a.code === '21201') || payableAccounts[0] || paymentAccounts[0],
    [paymentAccounts, payableAccounts]
  );
  const defaultPayableAcc = useMemo(
    () => payableAccounts.find((a) => a.code === '21102') || payableAccounts.find((a) => a.code === '21101') || payableAccounts[0],
    [payableAccounts]
  );
  const defaultTaxAcc = useMemo(
    () => taxAccounts.find((a) => a.code === '11501') || taxAccounts[0],
    [taxAccounts]
  );

  const computedTotals = useMemo(() => {
    let gross = 0;
    let discount = 0;
    let tax = 0;
    let ancillary = 0;
    let net = 0;
    lines.forEach((l) => {
      gross += roundRial(l.grossAmount);
      discount += roundRial(l.discountAmount);
      tax += roundRial(l.taxAmount);
      ancillary += roundRial(l.ancillaryAmount);
      net += computeExpenseLineNet(l).netAmount;
    });
    const effectivePaid =
      paymentMode === 'credit'
        ? 0
        : paymentMode === 'partial'
          ? Math.min(net, Math.max(0, roundRial(initialPaidAmount)))
          : net;
    return { gross, discount, tax, ancillary, net, effectivePaid, remaining: Math.max(0, net - effectivePaid) };
  }, [lines, paymentMode, initialPaidAmount]);

  const openNewComposer = () => {
    setEditingId(undefined);
    setInvoiceNo('');
    setExpenseDate(getTodayJalali());
    setCounterpartyType('supplier');
    setCounterpartyId('');
    setCounterpartyName('');
    setCounterpartySubledgerId('');
    setPayableAccountId(defaultPayableAcc?.id || '');
    setPaymentAccountId(defaultBankAcc?.id || '');
    setPaymentSubledgerId('');
    setTaxAccountId(defaultTaxAcc?.id || '');
    setCostCenter('اداری و عمومی');
    setDescription('');
    setAttachmentName('');
    setPaymentMode('bank');
    setInitialPaidAmount(0);
    setLines([
      {
        accountId: expenseAccounts[0]?.id || postableAccounts[0]?.id || '',
        subledgerId: '',
        costCenter: 'اداری و عمومی',
        description: '',
        grossAmount: 0,
        discountAmount: 0,
        taxAmount: 0,
        ancillaryAmount: 0,
      },
    ]);
    setPreviewData(null);
    setShowComposer(true);
  };

  const openEditComposer = (exp: AccExpenseVoucher) => {
    setEditingId(exp.id);
    setInvoiceNo(exp.invoiceNo || '');
    setExpenseDate(exp.expenseDate);
    setCounterpartyType(exp.counterpartyType);
    setCounterpartyId(exp.counterpartyId || '');
    setCounterpartyName(exp.counterpartyName);
    setCounterpartySubledgerId(exp.counterpartySubledgerId || '');
    setPayableAccountId(exp.payableAccountId || defaultPayableAcc?.id || '');
    setPaymentAccountId(exp.paymentAccountId || defaultBankAcc?.id || '');
    setPaymentSubledgerId(exp.paymentSubledgerId || '');
    setTaxAccountId(exp.taxAccountId || defaultTaxAcc?.id || '');
    setCostCenter(exp.costCenter || '');
    setDescription(exp.description);
    setAttachmentName(exp.attachmentName || '');
    setPaymentMode(exp.paymentMode);
    setInitialPaidAmount(exp.paidAmount || 0);
    setLines(
      exp.lines.map((l) => ({
        accountId: l.accountId,
        subledgerId: l.subledgerId || '',
        costCenter: l.costCenter || exp.costCenter || '',
        description: l.description || '',
        grossAmount: l.grossAmount,
        discountAmount: l.discountAmount,
        taxAmount: l.taxAmount,
        ancillaryAmount: l.ancillaryAmount,
      }))
    );
    setPreviewData(null);
    setShowComposer(true);
  };

  const handlePaymentModeChange = (mode: AccExpensePaymentMode) => {
    setPaymentMode(mode);
    if (mode === 'cash' && defaultCashAcc) setPaymentAccountId(defaultCashAcc.id);
    else if (mode === 'bank' && defaultBankAcc) setPaymentAccountId(defaultBankAcc.id);
    else if (mode === 'cheque' && defaultChequeAcc) setPaymentAccountId(defaultChequeAcc.id);
  };

  const buildComposerPayload = (submitForApproval: boolean) => ({
    id: editingId,
    invoiceNo: invoiceNo.trim() || null,
    expenseDate,
    counterpartyType,
    counterpartyId: counterpartyId || null,
    counterpartyName: counterpartyName.trim(),
    counterpartySubledgerId: counterpartySubledgerId || null,
    payableAccountId: payableAccountId || null,
    paymentAccountId: paymentAccountId || null,
    paymentSubledgerId: paymentSubledgerId || null,
    taxAccountId: taxAccountId || null,
    costCenter: costCenter.trim() || null,
    description: description.trim(),
    attachmentName: attachmentName.trim() || null,
    paymentMode,
    initialPaidAmount: paymentMode === 'partial' ? roundRial(initialPaidAmount) : undefined,
    submitForApproval,
    lines: lines.map((l) => ({
      accountId: l.accountId,
      subledgerId: l.subledgerId || null,
      costCenter: l.costCenter.trim() || costCenter.trim() || null,
      description: l.description.trim(),
      grossAmount: roundRial(l.grossAmount),
      discountAmount: roundRial(l.discountAmount),
      taxAmount: roundRial(l.taxAmount),
      ancillaryAmount: roundRial(l.ancillaryAmount),
    })),
  });

  const handlePreviewJournal = async () => {
    setPreviewLoading(true);
    try {
      const res = await previewExpenseVoucherApi(buildComposerPayload(false), activeBranchId);
      setPreviewData(res.preview);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در پیش‌نمایش سند حسابداری');
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleSaveExpense = async (submitForApproval: boolean) => {
    if (!counterpartyName.trim()) {
      feedback.warning('نام طرف حساب / فروشنده هزینه الزامی است.');
      return;
    }
    if (!description.trim()) {
      feedback.warning('شرح سند هزینه الزامی است.');
      return;
    }
    if (computedTotals.net <= 0) {
      feedback.warning('مبلغ خالص سند هزینه باید بزرگ‌تر از صفر باشد.');
      return;
    }
    setSaving(true);
    try {
      await saveExpenseVoucherApi(activePeriodId, buildComposerPayload(submitForApproval), activeBranchId);
      feedback.success(
        submitForApproval
          ? 'سند هزینه ثبت و جهت تایید حسابدار ارسال شد.'
          : 'پیش‌نویس سند هزینه ذخیره شد.'
      );
      setShowComposer(false);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره سند هزینه');
    } finally {
      setSaving(false);
    }
  };

  // Helper: optionally record a linked TreasuryPayment in db.treasuryPayments (tagged with expenseNo so treasury never double-posts expense)
  const appendLinkedTreasuryPayment = (params: {
    expenseNo: string;
    date: string;
    beneficiaryName: string;
    beneficiaryType: 'supplier' | 'personnel' | 'other';
    beneficiaryId?: string | null;
    amount: number;
    method: 'cash' | 'bank_transfer' | 'cheque';
    bankAccountId?: string;
    cashDrawerId?: string;
    ref?: string;
    description: string;
  }) => {
    if (params.amount <= 0) return;
    const existing = db.treasuryPayments || [];
    const newId = nextSimpleId(existing, 'pay');
    const newPay: TreasuryPayment = {
      id: newId,
      periodId: activePeriodId,
      paymentNo: `EXP-PAY-${params.expenseNo}-${existing.length + 1}`,
      date: params.date,
      beneficiaryType: params.beneficiaryType === 'supplier' ? 'supplier' : params.beneficiaryType === 'personnel' ? 'personnel' : 'expense',
      beneficiaryId: params.beneficiaryId || undefined,
      beneficiaryName: params.beneficiaryName,
      paymentMethod: params.method,
      amount: roundRial(params.amount),
      bankAccountId: params.method === 'bank_transfer' ? params.bankAccountId || db.bankAccounts?.[0]?.id : undefined,
      cashDrawerId: params.method === 'cash' ? params.cashDrawerId || db.cashDrawers?.[0]?.id : undefined,
      bankTransferRef: params.ref || undefined,
      linkedInvoiceNo: params.expenseNo,
      category: 'سند هزینه واقعی (ثبت‌شده در دفترکل)',
      description: `${params.description} [سند هزینه ${params.expenseNo}]`,
      registeredBy: currentUser?.fullName || currentUser?.username,
      status: 'confirmed',
      createdAt: new Date().toISOString(),
    };
    onUpdateDb({
      ...db,
      treasuryPayments: [...existing, newPay],
    });
  };

  const handleConfirmApprove = async () => {
    if (!approveTarget) return;
    try {
      const res = await approveExpenseVoucherApi(activePeriodId, approveTarget.id, activeBranchId);
      const initialPaid =
        approveTarget.paymentMode === 'credit'
          ? 0
          : approveTarget.paymentMode === 'partial'
            ? approveTarget.paidAmount
            : approveTarget.netAmount;

      if (recordTreasuryOnApprove && initialPaid > 0) {
        const method =
          approveTarget.paymentMode === 'cash'
            ? 'cash'
            : approveTarget.paymentMode === 'cheque'
              ? 'cheque'
              : 'bank_transfer';
        appendLinkedTreasuryPayment({
          expenseNo: approveTarget.expenseNo,
          date: approveTarget.expenseDate,
          beneficiaryName: approveTarget.counterpartyName,
          beneficiaryType: approveTarget.counterpartyType,
          beneficiaryId: approveTarget.counterpartyId,
          amount: initialPaid,
          method,
          bankAccountId: treasuryBankId || undefined,
          cashDrawerId: treasuryCashId || undefined,
          description: approveTarget.description,
        });
      }

      feedback.success(
        `سند هزینه ${approveTarget.expenseNo} تایید و سند حسابداری ${res.journalVoucher.voucherNo} در دفترکل قطعی شد.`
      );
      setApproveTarget(null);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در تایید سند هزینه');
    }
  };

  const openSettleModal = (exp: AccExpenseVoucher) => {
    setSettleTarget(exp);
    setSettleDate(getTodayJalali());
    setSettleAmount(exp.remainingAmount);
    setSettleMethod('bank');
    setSettleAccountId(defaultBankAcc?.id || '');
    setSettleSubledgerId('');
    setSettleRef('');
    setSettleNote(`تسویه مانده سند هزینه ${exp.expenseNo}`);
    setRecordTreasuryOnSettle(true);
  };

  const handleConfirmSettle = async () => {
    if (!settleTarget) return;
    if (roundRial(settleAmount) <= 0 || roundRial(settleAmount) > settleTarget.remainingAmount) {
      feedback.warning('مبلغ تسویه باید بین ۱ ریال تا مانده پرداخت‌نشده سند باشد.');
      return;
    }
    if (!settleAccountId) {
      feedback.warning('انتخاب حساب نقد/بانک/چک برای تسویه الزامی است.');
      return;
    }
    try {
      const res = await recordExpensePaymentApi(
        activePeriodId,
        settleTarget.id,
        {
          paymentDate: settleDate,
          amount: roundRial(settleAmount),
          paymentMethod: settleMethod,
          paymentAccountId: settleAccountId,
          paymentSubledgerId: settleSubledgerId || null,
          referenceNo: settleRef.trim() || null,
          note: settleNote.trim(),
        },
        activeBranchId
      );

      if (recordTreasuryOnSettle) {
        appendLinkedTreasuryPayment({
          expenseNo: settleTarget.expenseNo,
          date: settleDate,
          beneficiaryName: settleTarget.counterpartyName,
          beneficiaryType: settleTarget.counterpartyType,
          beneficiaryId: settleTarget.counterpartyId,
          amount: roundRial(settleAmount),
          method: settleMethod === 'cash' ? 'cash' : settleMethod === 'cheque' ? 'cheque' : 'bank_transfer',
          bankAccountId: treasuryBankId || undefined,
          cashDrawerId: treasuryCashId || undefined,
          ref: settleRef.trim() || undefined,
          description: settleNote.trim() || `تسویه هزینه ${settleTarget.expenseNo}`,
        });
      }

      feedback.success(
        `پرداخت تسویه ثبت شد و سند حسابداری ${res.settlementVoucher.voucherNo} (بدهکار حساب‌های پرداختنی — بدون تکرار هزینه) صادر گردید.`
      );
      setSettleTarget(null);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ثبت پرداخت تسویه');
    }
  };

  const handleConfirmRejectOrVoid = async () => {
    if (!actionTarget) return;
    if (actionReason.trim().length < 3) {
      feedback.warning('وارد کردن علت الزامی است.');
      return;
    }
    try {
      await rejectOrVoidExpenseApi(
        activePeriodId,
        actionTarget.exp.id,
        actionTarget.action,
        actionReason.trim(),
        activeBranchId
      );
      feedback.success(
        actionTarget.action === 'reject'
          ? 'سند هزینه رد شد.'
          : 'سند هزینه باطل شد (و در صورت قطعی بودن، سند برگشتی معادل آن صادر گردید).'
      );
      setActionTarget(null);
      setActionReason('');
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'عملیات ناموفق بود');
    }
  };

  // Excel Template, Import & Export
  const handleDownloadTemplate = () => {
    downloadTemplateExcel(
      [
        'تاریخ (شمسی)',
        'شماره فاکتور',
        'نام طرف حساب',
        'کد حساب هزینه',
        'مرکز هزینه',
        'شرح هزینه',
        'مبلغ ناخالص (ریال)',
        'تخفیف (ریال)',
        'مالیات (ریال)',
        'هزینه جانبی (ریال)',
        'نحوه پرداخت (cash/bank/cheque/credit/partial)',
        'مبلغ پرداخت اولیه (ریال)',
      ],
      [
        {
          'تاریخ (شمسی)': getTodayJalali(),
          'شماره فاکتور': 'INV-1001',
          'نام طرف حساب': 'شرکت برق منطقه‌ای',
          'کد حساب هزینه': '63102',
          'مرکز هزینه': 'اداری و عمومی',
          'شرح هزینه': 'قبض برق فروردین',
          'مبلغ ناخالص (ریال)': 15000000,
          'تخفیف (ریال)': 0,
          'مالیات (ریال)': 0,
          'هزینه جانبی (ریال)': 0,
          'نحوه پرداخت (cash/bank/cheque/credit/partial)': 'bank',
          'مبلغ پرداخت اولیه (ریال)': 15000000,
        },
      ],
      'دفتر_هزینه_واقعی',
      'نمونه_دفتر_هزینه_واقعی.xlsx'
    );
  };

  const handleImportExcel = async (file: File) => {
    try {
      const rawRows = await readSpreadsheetRows(file);
      if (rawRows.length === 0) {
        feedback.warning('فایل اکسل خالی است.');
        return;
      }
      const mapped = rawRows.map((r) => ({
        expenseDate: String(pickRowField(r, ['تاریخ (شمسی)', 'تاریخ', 'expenseDate']) || ''),
        invoiceNo: String(pickRowField(r, ['شماره فاکتور', 'invoiceNo']) || ''),
        counterpartyName: String(pickRowField(r, ['نام طرف حساب', 'طرف حساب', 'counterpartyName']) || ''),
        accountCode: String(pickRowField(r, ['کد حساب هزینه', 'کد حساب', 'accountCode']) || ''),
        costCenter: String(pickRowField(r, ['مرکز هزینه', 'costCenter']) || ''),
        description: String(pickRowField(r, ['شرح هزینه', 'شرح', 'description']) || ''),
        grossAmount: parseNumber(pickRowField(r, ['مبلغ ناخالص (ریال)', 'مبلغ', 'grossAmount'])) || 0,
        discountAmount: parseNumber(pickRowField(r, ['تخفیف (ریال)', 'discountAmount'])) || 0,
        taxAmount: parseNumber(pickRowField(r, ['مالیات (ریال)', 'taxAmount'])) || 0,
        ancillaryAmount: parseNumber(pickRowField(r, ['هزینه جانبی (ریال)', 'ancillaryAmount'])) || 0,
        paymentMode: String(
          pickRowField(r, ['نحوه پرداخت (cash/bank/cheque/credit/partial)', 'نحوه پرداخت', 'paymentMode']) || 'credit'
        ).trim(),
        initialPaidAmount: parseNumber(pickRowField(r, ['مبلغ پرداخت اولیه (ریال)', 'initialPaidAmount'])) || 0,
      }));

      const res = await bulkImportExpensesApi(activePeriodId, mapped, activeBranchId);
      setImportResult({
        importedCount: res.importedCount,
        errorCount: res.errorCount,
        errors: res.errors || [],
      });
      if (res.importedCount > 0) {
        feedback.success(`${toPersianDigits(res.importedCount)} سند هزینه در حالت پیش‌نویس وارد شد.`);
        await loadData();
      } else {
        feedback.warning('هیچ ردیفی وارد نشد. گزارش خطای ردیف‌ها را بررسی کنید.');
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ورود فایل اکسل هزینه‌ها');
    }
  };

  const handleExportExcel = () => {
    const rows = expenses.map((e) => ({
      'شماره سند هزینه': e.expenseNo,
      'تاریخ': e.expenseDate,
      'شماره فاکتور': e.invoiceNo || '',
      'طرف حساب': e.counterpartyName,
      'مرکز هزینه': e.costCenter || '',
      'شرح': e.description,
      'مبلغ ناخالص (ریال)': e.grossAmount,
      'تخفیف (ریال)': e.discountAmount,
      'مالیات (ریال)': e.taxAmount,
      'جانبی (ریال)': e.ancillaryAmount,
      'مبلغ خالص (ریال)': e.netAmount,
      'پرداخت‌شده (ریال)': e.paidAmount,
      'مانده (ریال)': e.remainingAmount,
      'نحوه پرداخت': EXPENSE_PAYMENT_MODE_LABELS_FA[e.paymentMode],
      'وضعیت': EXPENSE_STATUS_LABELS_FA[e.status],
      'سند دفترکل': e.journalVoucherNo || '',
    }));
    exportRowsToExcel(rows, 'دفتر_هزینه_واقعی', `دفتر_هزینه_واقعی_${activePeriodId}.xlsx`);
  };

  const handleSeedCoaInline = async () => {
    try {
      const res = await seedDefaultCoa(activeBranchId);
      feedback.success(`کدینگ استاندارد ایرانی (${toPersianDigits(res.inserted)} حساب) ایجاد شد.`);
      await loadData();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ایجاد کدینگ');
    }
  };

  const statusTone = (status: AccExpenseStatus) => {
    switch (status) {
      case 'settled':
        return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
      case 'approved':
      case 'partially_paid':
        return 'bg-sky-500/20 text-sky-300 border-sky-500/30';
      case 'pending_approval':
        return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
      case 'rejected':
      case 'voided':
        return 'bg-rose-500/20 text-rose-300 border-rose-500/30';
      default:
        return 'bg-slate-800 text-slate-300 border-slate-700';
    }
  };

  const summary = reportData?.summary || { count: 0, netAmount: 0, paidAmount: 0, remainingAmount: 0 };

  return (
    <div className="space-y-5 text-right font-sans" dir="rtl">
      {/* CoA Check Banner */}
      {!loading && accounts.length === 0 && (
        <div className="bg-amber-500/10 border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          <div className="text-xs text-amber-200 space-y-1">
            <div className="font-black flex items-center gap-1.5">
              <Sparkles className="w-4 h-4" />
              برای ثبت سند هزینه واقعی، ابتدا کدینگ حسابداری باید ایجاد شود
            </div>
            <p className="text-slate-300">
              با کلیک روی دکمه روبه‌رو کدینگ استاندارد ایرانی (شامل حساب‌های هزینه، بانک، صندوق و پرداختنی) ایجاد می‌شود.
            </p>
          </div>
          <ErpButton variant="primary" size="sm" icon={<Sparkles className="w-4 h-4" />} onClick={handleSeedCoaInline}>
            ایجاد کدینگ استاندارد ایرانی
          </ErpButton>
        </div>
      )}

      {/* KPI Strip */}
      <KpiStrip
        items={[
          { label: 'اسناد هزینه واقعی (فیلترشده)', value: toPersianDigits(summary.count), sublabel: 'سند معتبر', tone: 'default' },
          { label: 'جمع خالص هزینه‌ها', value: formatWithCommas(summary.netAmount), sublabel: 'ریال', tone: 'warning' },
          { label: 'جمع پرداخت‌شده', value: formatWithCommas(summary.paidAmount), sublabel: 'ریال', tone: 'success' },
          { label: 'مانده پرداخت‌نشده (بدهی هزینه)', value: formatWithCommas(summary.remainingAmount), sublabel: 'ریال', tone: summary.remainingAmount > 0 ? 'danger' : 'default' },
        ]}
      />

      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSubView('list')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 border transition ${
              subView === 'list'
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <Receipt className="w-4 h-4" />
            فهرست اسناد هزینه ({toPersianDigits(expenses.length)})
          </button>
          <button
            type="button"
            onClick={() => setSubView('reports')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 border transition ${
              subView === 'reports'
                ? 'bg-emerald-500/20 border-emerald-500/40 text-emerald-300'
                : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-white'
            }`}
          >
            <BarChart3 className="w-4 h-4" />
            گزارش تحلیلی و تجمیعی
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ErpButton
            variant="secondary"
            size="sm"
            icon={<RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />}
            onClick={() => void loadData()}
          >
            بروزرسانی
          </ErpButton>
          <ErpButton
            variant="primary"
            size="sm"
            icon={<Plus className="w-4 h-4" />}
            onClick={() => {
              if (accounts.length === 0) {
                feedback.warning(
                  'هنوز کدینگ حسابداری برای این شعبه ایجاد نشده است. ابتدا از بخش «حسابداری ← کدینگ و تفصیلی» کدینگ استاندارد ایرانی را ایجاد کنید.'
                );
                return;
              }
              openNewComposer();
            }}
          >
            ثبت سند / فاکتور هزینه جدید
          </ErpButton>
        </div>
      </div>

      {/* Excel Toolbar */}
      <UnifiedToolbar
        onDownloadTemplate={handleDownloadTemplate}
        onImportExcel={handleImportExcel}
        importAccept=".xlsx,.xls,.csv"
        onExportExcel={handleExportExcel}
      />

      {/* Filters */}
      <div className="bg-slate-950/70 border border-slate-800 rounded-2xl p-3.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-bold text-slate-400 mb-1">جستجو (شماره، طرف حساب، شرح)</label>
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="جستجو..."
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
          />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-400 mb-1">وضعیت سند</label>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as AccExpenseStatus | 'all')}
            className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
          >
            <option value="all">همه وضعیت‌ها</option>
            {(Object.keys(EXPENSE_STATUS_LABELS_FA) as AccExpenseStatus[]).map((k) => (
              <option key={k} value={k}>
                {EXPENSE_STATUS_LABELS_FA[k]}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-400 mb-1">از تاریخ</label>
          <ShamsiDatePicker value={dateFrom} onChange={setDateFrom} />
        </div>
        <div>
          <label className="block text-[11px] font-bold text-slate-400 mb-1">تا تاریخ</label>
          <ShamsiDatePicker value={dateTo} onChange={setDateTo} />
        </div>
      </div>

      {/* SUBVIEW 1: LIST */}
      {subView === 'list' && (
        <div className="bg-slate-950/70 border border-slate-800 rounded-2xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-right border-collapse">
              <thead className="bg-slate-900 text-slate-400 border-b border-slate-800">
                <tr>
                  <th className="p-3">شماره سند</th>
                  <th className="p-3">تاریخ</th>
                  <th className="p-3">طرف حساب / فاکتور</th>
                  <th className="p-3">شرح و مرکز هزینه</th>
                  <th className="p-3">خالص (ریال)</th>
                  <th className="p-3">پرداخت / مانده</th>
                  <th className="p-3">وضعیت & دفترکل</th>
                  <th className="p-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {expenses.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500">
                      هنوز سند هزینه واقعی در این دوره ثبت نشده است.
                    </td>
                  </tr>
                ) : (
                  expenses.map((exp) => (
                    <tr key={exp.id} className="hover:bg-slate-900/50">
                      <td className="p-3 font-mono font-bold text-sky-300 whitespace-nowrap">
                        {exp.expenseNo}
                        <div className="text-[10px] text-slate-500 font-sans">
                          {EXPENSE_PAYMENT_MODE_LABELS_FA[exp.paymentMode]}
                        </div>
                      </td>
                      <td className="p-3 whitespace-nowrap">{toPersianDigits(exp.expenseDate)}</td>
                      <td className="p-3">
                        <div className="font-bold text-white">{exp.counterpartyName}</div>
                        {exp.invoiceNo && (
                          <div className="text-[10px] text-slate-400">فاکتور: {toPersianDigits(exp.invoiceNo)}</div>
                        )}
                      </td>
                      <td className="p-3 max-w-[260px]">
                        <div className="text-slate-200 truncate" title={exp.description}>
                          {exp.description}
                        </div>
                        <div className="text-[10px] text-slate-500">
                          {exp.costCenter || 'بدون مرکز هزینه'} • {toPersianDigits(exp.lines.length)} ردیف
                        </div>
                      </td>
                      <td className="p-3 font-mono font-black text-amber-300 whitespace-nowrap">
                        {formatWithCommas(exp.netAmount)}
                      </td>
                      <td className="p-3 font-mono whitespace-nowrap">
                        <div className="text-emerald-400">پرداخت: {formatWithCommas(exp.paidAmount)}</div>
                        <div className={exp.remainingAmount > 0 ? 'text-rose-400 font-bold' : 'text-slate-500'}>
                          مانده: {formatWithCommas(exp.remainingAmount)}
                        </div>
                      </td>
                      <td className="p-3">
                        <span className={`inline-block px-2 py-0.5 rounded-lg border text-[10px] font-black ${statusTone(exp.status)}`}>
                          {EXPENSE_STATUS_LABELS_FA[exp.status]}
                        </span>
                        {exp.journalVoucherNo && (
                          <div className="text-[10px] text-emerald-400 font-mono mt-1">
                            سند کل: {exp.journalVoucherNo}
                          </div>
                        )}
                      </td>
                      <td className="p-3">
                        <div className="flex items-center justify-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => setDetailTarget(exp)}
                            title="مشاهده جزئیات و سند حسابداری"
                            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                          {(exp.status === 'draft' || exp.status === 'pending_approval' || exp.status === 'rejected') && (
                            <button
                              type="button"
                              onClick={() => openEditComposer(exp)}
                              title="ویرایش"
                              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-sky-300"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canApprove && (exp.status === 'draft' || exp.status === 'pending_approval') && (
                            <button
                              type="button"
                              onClick={() => {
                                setApproveTarget(exp);
                                setRecordTreasuryOnApprove(exp.paymentMode !== 'credit');
                                setTreasuryBankId(db.bankAccounts?.[0]?.id || '');
                                setTreasuryCashId(db.cashDrawers?.[0]?.id || '');
                              }}
                              title="تایید و ثبت در دفترکل"
                              className="p-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canApprove && (exp.status === 'approved' || exp.status === 'partially_paid') && exp.remainingAmount > 0 && (
                            <button
                              type="button"
                              onClick={() => openSettleModal(exp)}
                              title="ثبت پرداخت تسویه (بدون تکرار هزینه)"
                              className="p-1.5 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 text-sky-300"
                            >
                              <CreditCard className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canApprove && exp.status !== 'voided' && exp.status !== 'rejected' && (
                            <button
                              type="button"
                              onClick={() => {
                                setActionTarget({
                                  exp,
                                  action: exp.status === 'draft' || exp.status === 'pending_approval' ? 'reject' : 'void',
                                });
                                setActionReason('');
                              }}
                              title={exp.status === 'draft' || exp.status === 'pending_approval' ? 'رد سند' : 'ابطال (با سند برگشتی)'}
                              className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SUBVIEW 2: AGGREGATED REPORTS */}
      {subView === 'reports' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {[
            { title: 'تفکیک بر اساس ماه شمسی', rows: reportData?.byMonth || [], labelKey: 'month' },
            { title: 'تفکیک بر اساس سرفصل حساب هزینه', rows: reportData?.byAccount || [], labelKey: 'accountTitle' },
            { title: 'تفکیک بر اساس مرکز هزینه', rows: reportData?.byCostCenter || [], labelKey: 'costCenter' },
            { title: 'تفکیک بر اساس طرف حساب / فروشنده', rows: reportData?.byCounterparty || [], labelKey: 'counterpartyName' },
          ].map((panel) => (
            <div key={panel.title} className="bg-slate-950/70 border border-slate-800 rounded-2xl p-4 space-y-3">
              <h4 className="text-xs font-black text-white flex items-center gap-1.5">
                <BarChart3 className="w-4 h-4 text-emerald-400" />
                {panel.title}
              </h4>
              <div className="overflow-x-auto max-h-64 overflow-y-auto">
                <table className="w-full text-xs text-right border-collapse">
                  <thead className="bg-slate-900 text-slate-400">
                    <tr>
                      <th className="p-2">عنوان</th>
                      <th className="p-2">تعداد</th>
                      <th className="p-2">مبلغ خالص (ریال)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {panel.rows.length === 0 ? (
                      <tr>
                        <td colSpan={3} className="p-4 text-center text-slate-500">
                          داده‌ای موجود نیست.
                        </td>
                      </tr>
                    ) : (
                      panel.rows.map((r: any, i: number) => (
                        <tr key={i}>
                          <td className="p-2 text-slate-200 font-bold">
                            {r.accountCode ? `${toPersianDigits(r.accountCode)} — ` : ''}
                            {toPersianDigits(String(r[panel.labelKey] || '—'))}
                          </td>
                          <td className="p-2 text-slate-400">{toPersianDigits(r.count || 0)}</td>
                          <td className="p-2 font-mono font-bold text-amber-300">
                            {formatWithCommas(r.netAmount || 0)}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* COMPOSER MODAL */}
      {showComposer && (
        <UnifiedModal
          open={showComposer}
          onClose={() => setShowComposer(false)}
          title={editingId ? 'ویرایش سند هزینه واقعی' : 'ثبت سند / فاکتور هزینه واقعی جدید'}
          maxWidthClass="max-w-5xl"
        >
          <div className="space-y-4 text-right max-h-[80vh] overflow-y-auto px-1" dir="rtl">
            {/* Header fields */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">تاریخ هزینه *</label>
                <ShamsiDatePicker value={expenseDate} onChange={setExpenseDate} />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">شماره فاکتور / قبض</label>
                <input
                  type="text"
                  value={invoiceNo}
                  onChange={(e) => setInvoiceNo(e.target.value)}
                  placeholder="اختیاری"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">نوع طرف حساب</label>
                <select
                  value={counterpartyType}
                  onChange={(e) => setCounterpartyType(e.target.value as any)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                >
                  <option value="supplier">تامین‌کننده / فروشنده</option>
                  <option value="personnel">پرسنل / تنخواه‌دار</option>
                  <option value="other">سایر (ادارات، قبوض، متفرقه)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">نام طرف حساب *</label>
                <input
                  type="text"
                  list="erp-expense-counterparties"
                  value={counterpartyName}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCounterpartyName(val);
                    const matchedSup = (db.suppliers || []).find((s) => s.name === val);
                    if (matchedSup) {
                      setCounterpartyId(matchedSup.id);
                      const sub = subledgers.find((sl) => sl.erpEntityType === 'supplier' && sl.erpEntityId === matchedSup.id);
                      if (sub) setCounterpartySubledgerId(sub.id);
                    }
                  }}
                  placeholder="نام فروشنده یا ذینفع"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
                <datalist id="erp-expense-counterparties">
                  {(db.suppliers || []).map((s) => (
                    <option key={s.id} value={s.name} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">نحوه پرداخت *</label>
                <select
                  value={paymentMode}
                  onChange={(e) => handlePaymentModeChange(e.target.value as AccExpensePaymentMode)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                >
                  {(Object.keys(EXPENSE_PAYMENT_MODE_LABELS_FA) as AccExpensePaymentMode[]).map((m) => (
                    <option key={m} value={m}>
                      {EXPENSE_PAYMENT_MODE_LABELS_FA[m]}
                    </option>
                  ))}
                </select>
              </div>
              {paymentMode === 'partial' && (
                <div>
                  <label className="block text-[11px] font-bold text-emerald-300 mb-1">مبلغ پرداخت اولیه (ریال)</label>
                  <input
                    type="number"
                    min={0}
                    max={computedTotals.net}
                    value={initialPaidAmount}
                    onChange={(e) => setInitialPaidAmount(parseNumber(e.target.value))}
                    className="w-full bg-slate-900 border border-emerald-500/40 rounded-xl px-3 py-2 text-xs text-white font-mono"
                  />
                </div>
              )}
              {paymentMode !== 'credit' && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب پرداخت (نقد/بانک/چک)</label>
                  <SearchableSelect
                    options={paymentAccounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` }))}
                    value={paymentAccountId}
                    onChange={setPaymentAccountId}
                    placeholder="انتخاب حساب..."
                  />
                </div>
              )}
              {(paymentMode === 'credit' || paymentMode === 'partial') && (
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب پرداختنی (بستانکاران)</label>
                  <SearchableSelect
                    options={payableAccounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` }))}
                    value={payableAccountId}
                    onChange={setPayableAccountId}
                    placeholder="انتخاب حساب پرداختنی..."
                  />
                </div>
              )}
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">مرکز هزینه پیش‌فرض</label>
                <input
                  type="text"
                  list="erp-cost-centers"
                  value={costCenter}
                  onChange={(e) => setCostCenter(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
                <datalist id="erp-cost-centers">
                  {COST_CENTER_SUGGESTIONS.map((c) => (
                    <option key={c} value={c} />
                  ))}
                </datalist>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-bold text-slate-300 mb-1">شرح سند هزینه *</label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="شرح روشن و قابل ممیزی..."
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">نام پیوست / رسید (متادیتا)</label>
                <input
                  type="text"
                  value={attachmentName}
                  onChange={(e) => setAttachmentName(e.target.value)}
                  placeholder="مثال: factor-140501.pdf"
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                />
              </div>
            </div>

            {/* Lines table */}
            <div className="bg-slate-950/80 border border-slate-800 rounded-2xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-white">ردیف‌های هزینه (مبالغ به ریال)</span>
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() =>
                    setLines((prev) => [
                      ...prev,
                      {
                        accountId: expenseAccounts[0]?.id || postableAccounts[0]?.id || '',
                        subledgerId: '',
                        costCenter: costCenter || '',
                        description: '',
                        grossAmount: 0,
                        discountAmount: 0,
                        taxAmount: 0,
                        ancillaryAmount: 0,
                      },
                    ])
                  }
                >
                  افزودن ردیف
                </ErpButton>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="text-slate-400 border-b border-slate-800">
                    <tr>
                      <th className="p-2 min-w-[200px]">حساب هزینه *</th>
                      <th className="p-2 min-w-[120px]">مرکز هزینه</th>
                      <th className="p-2 min-w-[110px]">ناخالص</th>
                      <th className="p-2 min-w-[95px]">تخفیف</th>
                      <th className="p-2 min-w-[95px]">مالیات</th>
                      <th className="p-2 min-w-[95px]">جانبی</th>
                      <th className="p-2 min-w-[100px]">خالص</th>
                      <th className="p-2"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/60">
                    {lines.map((line, idx) => {
                      const lineNet = computeExpenseLineNet(line);
                      return (
                        <tr key={idx}>
                          <td className="p-1.5">
                            <SearchableSelect
                              options={(expenseAccounts.length > 0 ? expenseAccounts : postableAccounts).map((a) => ({
                                value: a.id,
                                label: `${a.code} — ${a.title}`,
                              }))}
                              value={line.accountId}
                              onChange={(v) =>
                                setLines((prev) => prev.map((x, i) => (i === idx ? { ...x, accountId: v } : x)))
                              }
                              placeholder="حساب هزینه..."
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="text"
                              value={line.costCenter}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, costCenter: e.target.value } : x))
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={line.grossAmount}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, grossAmount: parseNumber(e.target.value) } : x))
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={line.discountAmount}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, discountAmount: parseNumber(e.target.value) } : x
                                  )
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={line.taxAmount}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, taxAmount: parseNumber(e.target.value) } : x))
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min={0}
                              value={line.ancillaryAmount}
                              onChange={(e) =>
                                setLines((prev) =>
                                  prev.map((x, i) =>
                                    i === idx ? { ...x, ancillaryAmount: parseNumber(e.target.value) } : x
                                  )
                                )
                              }
                              className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2 py-1.5 text-xs text-white font-mono"
                            />
                          </td>
                          <td className="p-1.5 font-mono font-bold text-amber-300 whitespace-nowrap">
                            {formatWithCommas(lineNet.netAmount)}
                          </td>
                          <td className="p-1.5 text-center">
                            {lines.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setLines((prev) => prev.filter((_, i) => i !== idx))}
                                className="p-1 text-rose-400 hover:text-rose-300"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Totals Summary Strip */}
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-800 text-xs">
                <div className="flex flex-wrap gap-4">
                  <span>
                    ناخالص: <strong className="font-mono text-white">{formatWithCommas(computedTotals.gross)}</strong>
                  </span>
                  <span>
                    تخفیف: <strong className="font-mono text-rose-300">{formatWithCommas(computedTotals.discount)}</strong>
                  </span>
                  <span>
                    مالیات: <strong className="font-mono text-sky-300">{formatWithCommas(computedTotals.tax)}</strong>
                  </span>
                  <span>
                    خالص نهایی:{' '}
                    <strong className="font-mono text-amber-300 text-sm">{formatWithCommas(computedTotals.net)} ریال</strong>
                  </span>
                </div>
                <div className="flex gap-3">
                  <span className="text-emerald-300">
                    پرداخت نقدی/بانکی: <strong className="font-mono">{formatWithCommas(computedTotals.effectivePaid)}</strong>
                  </span>
                  <span className="text-rose-300">
                    مانده تعهدی (پرداختنی): <strong className="font-mono">{formatWithCommas(computedTotals.remaining)}</strong>
                  </span>
                </div>
              </div>
            </div>

            {/* Live Double-Entry Journal & Treasury Preview */}
            <div className="bg-slate-900/80 border border-sky-500/30 rounded-2xl p-3.5 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-sky-300 flex items-center gap-1.5">
                  <Scale className="w-4 h-4" />
                  پیش‌نمایش سند حسابداری و اثر خزانه‌داری (قبل از تایید)
                </span>
                <ErpButton variant="secondary" size="sm" onClick={handlePreviewJournal} disabled={previewLoading}>
                  {previewLoading ? 'در حال محاسبه...' : 'محاسبه پیش‌نمایش سند'}
                </ErpButton>
              </div>
              {previewData && (
                <div className="space-y-2">
                  <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-xl px-3 py-2">
                    اثر خزانه‌داری: {previewData.treasuryEffectSummary}
                  </div>
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-950 text-slate-400">
                      <tr>
                        <th className="p-2">حساب</th>
                        <th className="p-2">شرح</th>
                        <th className="p-2">بدهکار (ریال)</th>
                        <th className="p-2">بستانکار (ریال)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800">
                      {(previewData.journalLines || []).map((jl: any, idx: number) => (
                        <tr key={idx}>
                          <td className="p-2 font-bold text-slate-200">
                            {toPersianDigits(jl.accountCode)} — {jl.accountTitle}
                          </td>
                          <td className="p-2 text-slate-400">{jl.description}</td>
                          <td className="p-2 font-mono text-emerald-300">
                            {jl.debit > 0 ? formatWithCommas(jl.debit) : '—'}
                          </td>
                          <td className="p-2 font-mono text-rose-300">
                            {jl.credit > 0 ? formatWithCommas(jl.credit) : '—'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Footer buttons */}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setShowComposer(false)}>
                انصراف
              </ErpButton>
              <ErpButton variant="secondary" size="sm" disabled={saving} onClick={() => handleSaveExpense(false)}>
                ذخیره پیش‌نویس
              </ErpButton>
              <ErpButton variant="primary" size="sm" disabled={saving} onClick={() => handleSaveExpense(true)}>
                ذخیره و ارسال برای تایید
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* APPROVE MODAL */}
      {approveTarget && (
        <UnifiedModal
          open={Boolean(approveTarget)}
          onClose={() => setApproveTarget(null)}
          title={`تایید و ثبت در دفترکل — ${approveTarget.expenseNo}`}
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="bg-slate-900/80 border border-slate-800 rounded-xl p-3 space-y-1">
              <div>طرف حساب: <strong className="text-white">{approveTarget.counterpartyName}</strong></div>
              <div>مبلغ خالص: <strong className="font-mono text-amber-300">{formatWithCommas(approveTarget.netAmount)} ریال</strong></div>
              <div>نحوه پرداخت: <strong className="text-sky-300">{EXPENSE_PAYMENT_MODE_LABELS_FA[approveTarget.paymentMode]}</strong></div>
            </div>

            {approveTarget.paymentMode !== 'credit' && (
              <div className="bg-emerald-500/10 border border-emerald-500/25 rounded-xl p-3 space-y-2.5">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recordTreasuryOnApprove}
                    onChange={(e) => setRecordTreasuryOnApprove(e.target.checked)}
                    className="rounded accent-emerald-500"
                  />
                  <span className="font-bold text-emerald-200">
                    ثبت هم‌زمان پرداخت نقدی/بانکی در خزانه‌داری (با شناسه سند هزینه — بدون دوباره‌شماری)
                  </span>
                </label>
                {recordTreasuryOnApprove && approveTarget.paymentMode === 'bank' && (db.bankAccounts || []).length > 0 && (
                  <select
                    value={treasuryBankId}
                    onChange={(e) => setTreasuryBankId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    {(db.bankAccounts || []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.bankName} — {b.accountTitle}
                      </option>
                    ))}
                  </select>
                )}
                {recordTreasuryOnApprove && approveTarget.paymentMode === 'cash' && (db.cashDrawers || []).length > 0 && (
                  <select
                    value={treasuryCashId}
                    onChange={(e) => setTreasuryCashId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                  >
                    {(db.cashDrawers || []).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setApproveTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" icon={<CheckCircle2 className="w-4 h-4" />} onClick={handleConfirmApprove}>
                تایید و صدور سند دفترکل
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* SETTLEMENT PAYMENT MODAL */}
      {settleTarget && (
        <UnifiedModal
          open={Boolean(settleTarget)}
          onClose={() => setSettleTarget(null)}
          title={`ثبت پرداخت تسویه مانده — ${settleTarget.expenseNo}`}
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-3.5 text-right text-xs" dir="rtl">
            <div className="bg-sky-500/10 border border-sky-500/30 rounded-xl p-3 text-sky-200">
              این پرداخت فقط حساب «حساب‌های پرداختنی» را بدهکار و حساب «نقد/بانک/چک» را بستانکار می‌کند؛ حساب هزینه مجدداً بدهکار نمی‌شود (کنترل عدم دوباره‌شماری).
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">تاریخ پرداخت</label>
                <ShamsiDatePicker value={settleDate} onChange={setSettleDate} />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">
                  مبلغ پرداخت (مانده: {formatWithCommas(settleTarget.remainingAmount)} ریال)
                </label>
                <input
                  type="number"
                  min={1}
                  max={settleTarget.remainingAmount}
                  value={settleAmount}
                  onChange={(e) => setSettleAmount(parseNumber(e.target.value))}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white font-mono"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">روش پرداخت</label>
                <select
                  value={settleMethod}
                  onChange={(e) => {
                    const m = e.target.value as 'cash' | 'bank' | 'cheque';
                    setSettleMethod(m);
                    if (m === 'cash' && defaultCashAcc) setSettleAccountId(defaultCashAcc.id);
                    else if (m === 'bank' && defaultBankAcc) setSettleAccountId(defaultBankAcc.id);
                    else if (m === 'cheque' && defaultChequeAcc) setSettleAccountId(defaultChequeAcc.id);
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
                >
                  <option value="bank">بانک / حواله</option>
                  <option value="cash">صندوق / نقدی</option>
                  <option value="cheque">چک پرداختنی</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">حساب بستانکار (نقد/بانک/چک)</label>
                <SearchableSelect
                  options={paymentAccounts.map((a) => ({ value: a.id, label: `${a.code} — ${a.title}` }))}
                  value={settleAccountId}
                  onChange={setSettleAccountId}
                  placeholder="انتخاب حساب..."
                />
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">شماره پیگیری / چک و یادداشت</label>
              <input
                type="text"
                value={settleRef}
                onChange={(e) => setSettleRef(e.target.value)}
                placeholder="شماره پیگیری بانکی یا چک"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white mb-2"
              />
              <input
                type="text"
                value={settleNote}
                onChange={(e) => setSettleNote(e.target.value)}
                placeholder="توضیحات پرداخت"
                className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
              />
            </div>
            <label className="flex items-center gap-2 cursor-pointer text-emerald-200">
              <input
                type="checkbox"
                checked={recordTreasuryOnSettle}
                onChange={(e) => setRecordTreasuryOnSettle(e.target.checked)}
                className="rounded accent-emerald-500"
              />
              <span>ثبت هم‌زمان در لیست پرداخت‌های خزانه‌داری</span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setSettleTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="primary" size="sm" icon={<CreditCard className="w-4 h-4" />} onClick={handleConfirmSettle}>
                ثبت تسویه و صدور سند
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* REJECT / VOID MODAL */}
      {actionTarget && (
        <UnifiedModal
          open={Boolean(actionTarget)}
          onClose={() => setActionTarget(null)}
          title={actionTarget.action === 'reject' ? 'رد سند هزینه' : 'ابطال سند هزینه (با سند برگشتی در دفترکل)'}
          maxWidthClass="max-w-md"
        >
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <textarea
              rows={3}
              value={actionReason}
              onChange={(e) => setActionReason(e.target.value)}
              placeholder="علت رد یا ابطال سند را وارد کنید..."
              className="w-full bg-slate-900 border border-slate-700 rounded-xl px-3 py-2 text-xs text-white"
            />
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setActionTarget(null)}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={handleConfirmRejectOrVoid}>
                تایید عملیات
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}

      {/* DETAIL MODAL */}
      {detailTarget && (
        <UnifiedModal
          open={Boolean(detailTarget)}
          onClose={() => setDetailTarget(null)}
          title={`جزئیات سند هزینه ${detailTarget.expenseNo}`}
          maxWidthClass="max-w-3xl"
        >
          <div className="space-y-4 text-right text-xs" dir="rtl">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 bg-slate-950/70 border border-slate-800 rounded-xl p-3">
              <div>تاریخ: <strong className="text-white">{toPersianDigits(detailTarget.expenseDate)}</strong></div>
              <div>طرف حساب: <strong className="text-white">{detailTarget.counterpartyName}</strong></div>
              <div>سند دفترکل: <strong className="font-mono text-emerald-300">{detailTarget.journalVoucherNo || 'ثبت نشده'}</strong></div>
              <div>وضعیت: <strong className="text-amber-300">{EXPENSE_STATUS_LABELS_FA[detailTarget.status]}</strong></div>
            </div>
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-900 text-slate-400">
                <tr>
                  <th className="p-2">حساب هزینه</th>
                  <th className="p-2">مرکز هزینه</th>
                  <th className="p-2">ناخالص</th>
                  <th className="p-2">تخفیف</th>
                  <th className="p-2">مالیات</th>
                  <th className="p-2">خالص (ریال)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {detailTarget.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="p-2 font-bold text-slate-200">{toPersianDigits(l.accountCode)} — {l.accountTitle}</td>
                    <td className="p-2 text-slate-400">{l.costCenter || '—'}</td>
                    <td className="p-2 font-mono">{formatWithCommas(l.grossAmount)}</td>
                    <td className="p-2 font-mono text-rose-300">{formatWithCommas(l.discountAmount)}</td>
                    <td className="p-2 font-mono text-sky-300">{formatWithCommas(l.taxAmount)}</td>
                    <td className="p-2 font-mono font-bold text-amber-300">{formatWithCommas(l.netAmount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {detailTarget.payments.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-black text-sky-300">سوابق پرداخت تسویه ({toPersianDigits(detailTarget.payments.length)})</div>
                {detailTarget.payments.map((p) => (
                  <div key={p.id} className="bg-slate-900/70 border border-slate-800 rounded-xl px-3 py-2 flex items-center justify-between">
                    <span>{toPersianDigits(p.paymentDate)} — {p.note || p.paymentMethod}</span>
                    <span className="font-mono font-bold text-emerald-300">{formatWithCommas(p.amount)} ریال</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </UnifiedModal>
      )}

      {/* IMPORT RESULT MODAL */}
      {importResult && (
        <UnifiedModal
          open={Boolean(importResult)}
          onClose={() => setImportResult(null)}
          title="گزارش ورود گروهی اسناد هزینه از اکسل"
          maxWidthClass="max-w-lg"
        >
          <div className="space-y-3 text-right text-xs" dir="rtl">
            <div className="flex gap-3">
              <div className="flex-1 bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 text-emerald-300 font-bold">
                موفق: {toPersianDigits(importResult.importedCount)} ردیف
              </div>
              <div className="flex-1 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 text-rose-300 font-bold">
                دارای خطا / تکراری: {toPersianDigits(importResult.errorCount)} ردیف
              </div>
            </div>
            {importResult.errors.length > 0 && (
              <div className="max-h-56 overflow-y-auto space-y-1.5 bg-slate-950 border border-slate-800 rounded-xl p-3">
                {importResult.errors.map((e, i) => (
                  <div key={i} className="text-rose-300 flex items-start gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <span>
                      ردیف {toPersianDigits(e.rowNumber)}: {e.message}
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex justify-end">
              <ErpButton variant="primary" size="sm" onClick={() => setImportResult(null)}>
                بستن
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
    </div>
  );
};
