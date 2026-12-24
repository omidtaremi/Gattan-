/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { AppDatabase, CashierShiftCloseout } from '../../types';
import {
  Lock, Edit2, Trash2, AlertTriangle, Calculator,
  Save, X, Calendar, Clock, User, CreditCard, Vault, Hash,
  RefreshCw, Sparkles, CheckCircle2, Landmark, Store, Database, Loader2
} from 'lucide-react';
import {
  toPersianDigits, formatWithCommas, parseNumber, printElement, matchPersianString,
  getTodayJalali, getRelativeJalaliDate, isJalaliDateInRange, normalizeJalaliDate,
  jalaliToDayNumber
} from '../../utils/persianUtils';
import TreasuryDateFilterBar from './TreasuryDateFilterBar';
import ShamsiDatePicker from '../ShamsiDatePicker';
import { nextSimpleId, getPrefixForCollection } from '../../utils/simpleId';
import {
  allocateNextDocNumber,
  buildNextDocNumberSync,
  previewNextDocNumber,
  rewindDocSequenceOnDelete,
} from '../../services/documentNumberingClient';
import { getReceiptPaymentLines } from '../../shared/treasuryReceipt';
import { fetchSepidarDailyDashboard } from '../../services/sepidarPosService';
import { normalizeSyncStartDate, SepidarDailyDashboardReport } from '../../shared/sepidarPos';
import {
  KpiStrip,
  UnifiedToolbar,
  UnifiedFilterBar,
  UNIFIED_FILTER_SELECT_CLASS,
  UNIFIED_FILTER_LABEL_CLASS,
} from '../ui/UnifiedErpUi';
import { exportRowsToExcel } from '../../utils/tableIoUtils';
import { useErpFeedback } from '../ui/ToastContext';

interface CashierShiftCloseoutTabProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  askConfirm: (title: string, message: string, action: () => void) => void;
}

type ShiftKey = 'morning' | 'evening' | 'night' | 'full_day';
type EditableStatus = 'closed' | 'open' | 'discrepancy';

const SHIFT_ORDER: Record<ShiftKey, number> = {
  morning: 1,
  evening: 2,
  night: 3,
  full_day: 4,
};

const getShiftLabel = (shift?: string): string => {
  switch (shift) {
    case 'morning': return 'شیفت صبح';
    case 'evening': return 'شیفت عصر';
    case 'night': return 'شیفت شب';
    case 'full_day': return 'تمام وقت';
    default: return 'نامشخص';
  }
};

const getStatusBadgeInfo = (status?: string): { label: string; className: string } => {
  switch (status) {
    case 'closed':
    case 'approved':
      return {
        label: status === 'approved' ? 'تایید نهایی' : 'بسته و تایید',
        className: 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20',
      };
    case 'discrepancy':
    case 'disputed':
      return {
        label: 'دارای مغایرت',
        className: 'bg-rose-500/10 text-rose-400 border border-rose-500/20',
      };
    default:
      return {
        label: 'باز',
        className: 'bg-amber-500/10 text-amber-400 border border-amber-500/20',
      };
  }
};

const computeCloseoutRetained = (c: CashierShiftCloseout): number => {
  if (typeof c.retainedForNextShift === 'number' && Number.isFinite(c.retainedForNextShift)) {
    return c.retainedForNextShift;
  }
  const actual = Number(c.actualCashCount ?? c.physicalCountedCash ?? 0);
  const toSafe = Number(c.transferredToSafe ?? c.handoverToVaultAmount ?? 0);
  const toBank = Number(c.transferredToBank ?? 0);
  return actual - toSafe - toBank;
};

interface OpeningBalanceResult {
  amount: number;
  sourceType: 'closeout' | 'drawer_initial' | 'none';
  closeoutNo?: string;
  closeoutDate?: string;
  closeoutShift?: ShiftKey;
}

export default function CashierShiftCloseoutTab({ db, onUpdateDb, activePeriodId, askConfirm }: CashierShiftCloseoutTabProps) {
  const feedback = useErpFeedback();

  const [activeSubView, setActiveSubView] = useState<'list' | 'form'>('list');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [shiftFilter, setShiftFilter] = useState<string>('all');
  const [editingCloseout, setEditingCloseout] = useState<CashierShiftCloseout | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Date Filter State for List View
  const [dateFilterMode, setDateFilterMode] = useState<'today' | 'yesterday' | '7days' | '30days' | 'specific' | 'range' | 'all'>('today');
  const [specificDate, setSpecificDate] = useState<string>(getTodayJalali());
  const [fromDate, setFromDate] = useState<string>(getRelativeJalaliDate(-7));
  const [toDate, setToDate] = useState<string>(getTodayJalali());

  // Form State
  const [closeoutNo, setCloseoutNo] = useState('');
  const [date, setDate] = useState(getTodayJalali());
  const [shift, setShift] = useState<ShiftKey>('morning');
  const [cashierId, setCashierId] = useState('');
  const [cashierName, setCashierName] = useState('');
  const [cashDrawerId, setCashDrawerId] = useState('');
  const [openingBalance, setOpeningBalance] = useState<number>(0);
  const [totalCashSales, setTotalCashSales] = useState<number>(0);
  const [totalCashReceipts, setTotalCashReceipts] = useState<number>(0);
  const [totalCashPayments, setTotalCashPayments] = useState<number>(0);
  const [actualCashCount, setActualCashCount] = useState<number>(0);
  const [totalPosReceipts, setTotalPosReceipts] = useState<number>(0);
  const [posTransactionsCount, setPosTransactionsCount] = useState<number>(0);
  const [transferredToSafe, setTransferredToSafe] = useState<number>(0);
  const [transferredToBank, setTransferredToBank] = useState<number>(0);
  const [bankAccountId, setBankAccountId] = useState('');
  const [cashierNotes, setCashierNotes] = useState('');
  const [supervisorNotes, setSupervisorNotes] = useState('');
  const [status, setStatus] = useState<EditableStatus>('closed');
  const [autoCalculatedApplied, setAutoCalculatedApplied] = useState(false);

  // Sepidar daily reference report (live reconciliation only, never double-counted)
  const [sepidarReport, setSepidarReport] = useState<SepidarDailyDashboardReport | null>(null);
  const [sepidarLoading, setSepidarLoading] = useState(false);
  const [sepidarUnavailable, setSepidarUnavailable] = useState<string | null>(null);

  const closeouts = useMemo(() => {
    return (db.cashierShiftCloseouts || []).filter(c => c.periodId === activePeriodId);
  }, [db.cashierShiftCloseouts, activePeriodId]);

  const cashiers = useMemo(() => (db.cashiers || []).filter(c => c.periodId === activePeriodId), [db.cashiers, activePeriodId]);
  const cashDrawers = useMemo(() => (db.cashDrawers || []).filter(d => d.periodId === activePeriodId), [db.cashDrawers, activePeriodId]);
  const posTerminals = useMemo(() => (db.posTerminals || []).filter(t => t.periodId === activePeriodId), [db.posTerminals, activePeriodId]);
  const bankAccounts = useMemo(() => (db.bankAccounts || []).filter(b => b.periodId === activePeriodId), [db.bankAccounts, activePeriodId]);
  const treasuryReceipts = useMemo(() => (db.treasuryReceipts || []).filter(r => r.periodId === activePeriodId), [db.treasuryReceipts, activePeriodId]);
  const treasuryPayments = useMemo(() => (db.treasuryPayments || []).filter(p => p.periodId === activePeriodId), [db.treasuryPayments, activePeriodId]);
  const salesTransactions = useMemo(() => (db.salesTransactions || []).filter(s => s.periodId === activePeriodId), [db.salesTransactions, activePeriodId]);

  const cashDrawerMap = useMemo(() => {
    const map: Record<string, string> = {};
    cashDrawers.forEach(d => { map[d.id] = `${d.name} (${d.code})`; });
    return map;
  }, [cashDrawers]);

  const terminalDrawerMap = useMemo(() => {
    const map: Record<string, string> = {};
    posTerminals.forEach(t => {
      if (t.cashDrawerId) map[t.id] = t.cashDrawerId;
    });
    return map;
  }, [posTerminals]);

  // Compute opening balance from latest prior closeout's retainedForNextShift, fallback to drawer.initialBalance
  const getLatestPriorRetainedBalance = useCallback((
    targetDrawerId: string,
    targetDate: string,
    targetShift: ShiftKey,
    excludeId?: string
  ): OpeningBalanceResult => {
    if (!targetDrawerId) {
      return { amount: 0, sourceType: 'none' };
    }
    const targetDay = jalaliToDayNumber(normalizeJalaliDate(targetDate));
    const targetShiftRank = SHIFT_ORDER[targetShift] || 1;

    const priorCloseouts = closeouts
      .filter(c => {
        if (excludeId && c.id === excludeId) return false;
        if (c.cashDrawerId !== targetDrawerId) return false;
        if (c.status !== 'closed' && c.status !== 'discrepancy' && c.status !== 'approved') return false;
        const cDay = jalaliToDayNumber(normalizeJalaliDate(c.date));
        if (!Number.isFinite(cDay) || cDay <= 0) return false;
        if (targetDay > 0) {
          if (cDay < targetDay) return true;
          if (cDay === targetDay) {
            const cRank = SHIFT_ORDER[(c.shift || 'morning') as ShiftKey] || 1;
            return cRank < targetShiftRank;
          }
          return false;
        }
        return true;
      })
      .sort((a, b) => {
        const dayDiff = jalaliToDayNumber(normalizeJalaliDate(b.date)) - jalaliToDayNumber(normalizeJalaliDate(a.date));
        if (dayDiff !== 0) return dayDiff;
        const rankDiff = (SHIFT_ORDER[(b.shift || 'morning') as ShiftKey] || 1) - (SHIFT_ORDER[(a.shift || 'morning') as ShiftKey] || 1);
        if (rankDiff !== 0) return rankDiff;
        return String(b.closedAt || b.createdAt || b.id).localeCompare(String(a.closedAt || a.createdAt || a.id));
      });

    if (priorCloseouts.length > 0) {
      const latest = priorCloseouts[0];
      return {
        amount: Math.max(0, computeCloseoutRetained(latest)),
        sourceType: 'closeout',
        closeoutNo: latest.closeoutNo,
        closeoutDate: latest.date,
        closeoutShift: latest.shift,
      };
    }

    const drawer = cashDrawers.find(d => d.id === targetDrawerId);
    return {
      amount: Number(drawer?.initialBalance || 0),
      sourceType: 'drawer_initial',
    };
  }, [closeouts, cashDrawers]);

  // Helper to compute treasury-confirmed cash/POS figures for a given date/cashier/drawer
  const computeTreasuryFigures = useCallback((
    targetDateRaw: string,
    targetCashierId: string,
    targetDrawerId: string
  ) => {
    const targetDate = normalizeJalaliDate(targetDateRaw);

    const matchedReceipts = treasuryReceipts.filter(r => {
      if (normalizeJalaliDate(r.date) !== targetDate) return false;
      if (r.status !== 'confirmed') return false;
      if (targetCashierId && r.cashierId && r.cashierId !== targetCashierId) return false;
      return true;
    });

    const draftOrPendingReceiptsCount = treasuryReceipts.filter(r => {
      if (normalizeJalaliDate(r.date) !== targetDate) return false;
      if (r.status === 'confirmed' || r.status === 'cancelled') return false;
      if (targetCashierId && r.cashierId && r.cashierId !== targetCashierId) return false;
      return true;
    }).length;

    let cashSales = 0;
    let otherReceipts = 0;
    let posAmount = 0;
    let posCount = 0;

    matchedReceipts.forEach(r => {
      const isSales = r.category === 'فروش نقدی روزانه' || r.category === 'تسویه فاکتور فروش' || !r.category;
      const lines = getReceiptPaymentLines(r);
      lines.forEach(ln => {
        if (ln.method === 'cash') {
          const lineDrawer = ln.cashDrawerId || r.cashDrawerId;
          if (targetDrawerId && lineDrawer && lineDrawer !== targetDrawerId) return;
          if (isSales) cashSales += Number(ln.amount || 0);
          else otherReceipts += Number(ln.amount || 0);
        } else if (ln.method === 'pos') {
          const terminalId = ln.posTerminalId || r.posTerminalId || '';
          const posDrawer = ln.cashDrawerId || r.cashDrawerId || (terminalId ? terminalDrawerMap[terminalId] : undefined);
          if (targetDrawerId && posDrawer && posDrawer !== targetDrawerId) return;
          posAmount += Number(ln.amount || 0);
          posCount += 1;
        }
      });
    });

    const matchedPayments = treasuryPayments.filter(p => {
      if (normalizeJalaliDate(p.date) !== targetDate) return false;
      if (p.status !== 'confirmed') return false;
      if (p.paymentMethod !== 'cash') return false;
      if (targetDrawerId && p.cashDrawerId && p.cashDrawerId !== targetDrawerId) return false;
      return true;
    });

    const draftOrPendingPaymentsCount = treasuryPayments.filter(p => {
      if (normalizeJalaliDate(p.date) !== targetDate) return false;
      if (p.status === 'confirmed' || p.status === 'cancelled') return false;
      if (p.paymentMethod !== 'cash') return false;
      if (targetDrawerId && p.cashDrawerId && p.cashDrawerId !== targetDrawerId) return false;
      return true;
    }).length;

    const cashPayments = matchedPayments.reduce((sum, p) => sum + Number(p.amount || 0), 0);

    return {
      cashSales,
      otherReceipts,
      cashPayments,
      posAmount,
      posCount,
      receiptsCount: matchedReceipts.length,
      paymentsCount: matchedPayments.length,
      draftOrPendingReceiptsCount,
      draftOrPendingPaymentsCount,
    };
  }, [treasuryReceipts, treasuryPayments, terminalDrawerMap]);

  // System Calculation Engine (Confirmed Treasury + Opening from prior retainedForNextShift)
  const systemCalculations = useMemo(() => {
    const figures = computeTreasuryFigures(date, cashierId, cashDrawerId);
    const openingInfo = getLatestPriorRetainedBalance(cashDrawerId, date, shift, editingCloseout?.id);
    const expectedCash = openingInfo.amount + figures.cashSales + figures.otherReceipts - figures.cashPayments;
    return {
      ...figures,
      openingInfo,
      openingBalance: openingInfo.amount,
      expectedCash,
    };
  }, [computeTreasuryFigures, getLatestPriorRetainedBalance, date, cashierId, cashDrawerId, shift, editingCloseout?.id]);

  // POS / ERP sales transactions reference summary for the selected date (never double-counted into expectedCash)
  const erpSalesSummary = useMemo(() => {
    const targetDate = normalizeJalaliDate(date);
    const matched = salesTransactions.filter(s => normalizeJalaliDate(s.dateStr) === targetDate);
    let grossSales = 0;
    let returnsAmount = 0;
    const invoiceIds = new Set<string>();
    const returnInvoiceIds = new Set<string>();

    matched.forEach(s => {
      const amt = Math.abs(Number(s.salesAmount || 0));
      const invKey = s.invoiceNumber || s.posInvoiceId || s.id;
      if (s.isReturn || Number(s.salesAmount || 0) < 0) {
        returnsAmount += amt;
        returnInvoiceIds.add(invKey);
      } else {
        grossSales += amt;
        invoiceIds.add(invKey);
      }
    });

    return {
      rowCount: matched.length,
      invoiceCount: invoiceIds.size,
      returnInvoiceCount: returnInvoiceIds.size,
      grossSales,
      returnsAmount,
      netSales: grossSales - returnsAmount,
    };
  }, [salesTransactions, date]);

  // Fetch Sepidar daily sales dashboard when form is open and date changes
  useEffect(() => {
    if (activeSubView !== 'form') return;
    let isoDate: string | null = null;
    try {
      isoDate = normalizeSyncStartDate(normalizeJalaliDate(date));
    } catch {
      isoDate = null;
    }
    if (!isoDate) {
      setSepidarReport(null);
      setSepidarUnavailable('فرمت تاریخ برای استعلام سپیدار معتبر نیست.');
      return;
    }

    let cancelled = false;
    setSepidarLoading(true);
    setSepidarUnavailable(null);

    fetchSepidarDailyDashboard({ date: isoDate })
      .then(res => {
        if (cancelled) return;
        setSepidarReport(res.report || null);
        setSepidarUnavailable(null);
      })
      .catch(() => {
        if (cancelled) return;
        setSepidarReport(null);
        setSepidarUnavailable('داده زنده سپیدار برای این تاریخ در دسترس نیست.');
      })
      .finally(() => {
        if (!cancelled) setSepidarLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSubView, date]);

  // Auto-sync form values on date/cashier/drawer/shift change ONLY for new closeouts while auto mode is active
  useEffect(() => {
    if (activeSubView !== 'form' || editingCloseout || !autoCalculatedApplied) return;
    setOpeningBalance(systemCalculations.openingBalance);
    setTotalCashSales(systemCalculations.cashSales);
    setTotalCashReceipts(systemCalculations.otherReceipts);
    setTotalCashPayments(systemCalculations.cashPayments);
    setTotalPosReceipts(systemCalculations.posAmount);
    setPosTransactionsCount(systemCalculations.posCount);
    setActualCashCount(systemCalculations.expectedCash);
    setTransferredToSafe(Math.max(0, systemCalculations.expectedCash - systemCalculations.openingBalance));
    setTransferredToBank(0);
  }, [activeSubView, editingCloseout, autoCalculatedApplied, systemCalculations]);

  // Duplicate closeout detection for same date + shift + drawer
  const duplicateCloseout = useMemo(() => {
    if (editingCloseout || !cashDrawerId) return undefined;
    const targetDate = normalizeJalaliDate(date);
    return closeouts.find(
      c =>
        normalizeJalaliDate(c.date) === targetDate &&
        c.shift === shift &&
        c.cashDrawerId === cashDrawerId
    );
  }, [closeouts, editingCloseout, date, shift, cashDrawerId]);

  // Method to sync system-calculated figures into form on demand
  const applySystemCalculations = () => {
    setOpeningBalance(systemCalculations.openingBalance);
    setTotalCashSales(systemCalculations.cashSales);
    setTotalCashReceipts(systemCalculations.otherReceipts);
    setTotalCashPayments(systemCalculations.cashPayments);
    setTotalPosReceipts(systemCalculations.posAmount);
    setPosTransactionsCount(systemCalculations.posCount);
    if (!editingCloseout) {
      setActualCashCount(systemCalculations.expectedCash);
      setTransferredToSafe(Math.max(0, systemCalculations.expectedCash - systemCalculations.openingBalance));
      setTransferredToBank(0);
    }
    setAutoCalculatedApplied(true);
    feedback.info('مقادیر از اسناد تاییدشده خزانه و مانده شیفت قبل به‌روزرسانی شد.');
  };

  // Expected cash calculated
  const expectedCash = useMemo(() => {
    return (Number(openingBalance) || 0) + (Number(totalCashSales) || 0) + (Number(totalCashReceipts) || 0) - (Number(totalCashPayments) || 0);
  }, [openingBalance, totalCashSales, totalCashReceipts, totalCashPayments]);

  // Difference calculated
  const cashDifference = useMemo(() => {
    return (Number(actualCashCount) || 0) - expectedCash;
  }, [actualCashCount, expectedCash]);

  // Retained cash for next shift
  const retainedForNextShift = useMemo(() => {
    return (Number(actualCashCount) || 0) - (Number(transferredToSafe) || 0) - (Number(transferredToBank) || 0);
  }, [actualCashCount, transferredToSafe, transferredToBank]);

  // Reconciliation comparison numbers (no double-counting)
  const treasurySalesTotal = systemCalculations.cashSales + systemCalculations.posAmount;
  const erpSalesDiff = erpSalesSummary.rowCount > 0 ? treasurySalesTotal - erpSalesSummary.netSales : null;
  const sepidarSalesDiff = sepidarReport ? treasurySalesTotal - sepidarReport.salesSummary.netSalesRial : null;

  const stats = useMemo(() => {
    const totalCount = closeouts.length;
    const closedCount = closeouts.filter(c => c.status === 'closed' || c.status === 'approved').length;
    const totalPos = closeouts.reduce((sum, c) => sum + Number(c.totalPosReceipts ?? c.systemPosReceipts ?? 0), 0);
    const totalCashTurnover = closeouts.reduce((sum, c) => sum + Number(c.totalCashSales ?? c.systemCashReceipts ?? 0) + Number(c.totalCashReceipts ?? 0), 0);
    const totalDiscrepancy = closeouts.reduce((sum, c) => sum + Number(c.cashDifference ?? c.cashDiscrepancy ?? 0), 0);
    return { totalCount, closedCount, totalPos, totalCashTurnover, totalDiscrepancy };
  }, [closeouts]);

  const filteredCloseouts = useMemo(() => {
    const today = getTodayJalali();
    const yesterday = getRelativeJalaliDate(-1);
    const sevenDaysAgo = getRelativeJalaliDate(-7);
    const thirtyDaysAgo = getRelativeJalaliDate(-30);

    return closeouts.filter(c => {
      if (dateFilterMode === 'today') {
        if (normalizeJalaliDate(c.date) !== normalizeJalaliDate(today)) return false;
      } else if (dateFilterMode === 'yesterday') {
        if (normalizeJalaliDate(c.date) !== normalizeJalaliDate(yesterday)) return false;
      } else if (dateFilterMode === '7days') {
        if (!isJalaliDateInRange(c.date, sevenDaysAgo, today)) return false;
      } else if (dateFilterMode === '30days') {
        if (!isJalaliDateInRange(c.date, thirtyDaysAgo, today)) return false;
      } else if (dateFilterMode === 'specific') {
        if (normalizeJalaliDate(c.date) !== normalizeJalaliDate(specificDate)) return false;
      } else if (dateFilterMode === 'range') {
        if (!isJalaliDateInRange(c.date, fromDate, toDate)) return false;
      }

      if (searchQuery) {
        const dName = c.cashDrawerName || cashDrawerMap[c.cashDrawerId] || '';
        const matches =
          matchPersianString(c.cashierName, searchQuery) ||
          matchPersianString(dName, searchQuery) ||
          c.closeoutNo.includes(searchQuery) ||
          matchPersianString(c.cashierNotes || '', searchQuery) ||
          matchPersianString(c.supervisorNotes || '', searchQuery);
        if (!matches) return false;
      }
      if (statusFilter !== 'all' && c.status !== statusFilter) return false;
      if (shiftFilter !== 'all' && c.shift !== shiftFilter) return false;
      return true;
    });
  }, [closeouts, dateFilterMode, specificDate, fromDate, toDate, searchQuery, statusFilter, shiftFilter, cashDrawerMap]);

  const handleOpenNew = () => {
    setEditingCloseout(null);
    setFormError(null);
    const existingNos = (db.cashierShiftCloseouts || []).map((c) => c.closeoutNo);
    const initialNo = buildNextDocNumberSync('treasury_shift_closeout', activePeriodId, existingNos);
    setCloseoutNo(initialNo);
    void previewNextDocNumber('treasury_shift_closeout', activePeriodId, existingNos).then((previewNo) => {
      setCloseoutNo((prev) => (prev === initialNo ? previewNo : prev));
    });
    const today = getTodayJalali();
    setDate(today);
    setShift('morning');
    const initialCashier = cashiers.find(c => c.isActive) || cashiers[0];
    const initialCashierId = initialCashier?.id || '';
    setCashierId(initialCashierId);
    setCashierName(initialCashier?.fullName || '');

    const initialDrawerId = initialCashier?.defaultCashDrawerId || cashDrawers[0]?.id || '';
    setCashDrawerId(initialDrawerId);

    const openingInfo = getLatestPriorRetainedBalance(initialDrawerId, today, 'morning');
    const figures = computeTreasuryFigures(today, initialCashierId, initialDrawerId);
    const expected = openingInfo.amount + figures.cashSales + figures.otherReceipts - figures.cashPayments;

    setOpeningBalance(openingInfo.amount);
    setTotalCashSales(figures.cashSales);
    setTotalCashReceipts(figures.otherReceipts);
    setTotalCashPayments(figures.cashPayments);
    setTotalPosReceipts(figures.posAmount);
    setPosTransactionsCount(figures.posCount);
    setActualCashCount(expected);
    setTransferredToSafe(Math.max(0, expected - openingInfo.amount));
    setTransferredToBank(0);
    setBankAccountId(bankAccounts[0]?.id || '');
    setCashierNotes('');
    setSupervisorNotes('');
    setStatus('closed');
    setAutoCalculatedApplied(true);
    setActiveSubView('form');
  };

  const handleOpenEdit = (c: CashierShiftCloseout) => {
    setEditingCloseout(c);
    setFormError(null);
    setCloseoutNo(c.closeoutNo);
    setDate(c.date);
    setShift((c.shift || 'morning') as ShiftKey);
    setCashierId(c.cashierId);
    setCashierName(c.cashierName);
    setCashDrawerId(c.cashDrawerId);
    setOpeningBalance(Number(c.openingBalance ?? c.openingCashBalance ?? 0));
    setTotalCashSales(Number(c.totalCashSales ?? c.systemCashReceipts ?? 0));
    setTotalCashReceipts(Number(c.totalCashReceipts ?? 0));
    setTotalCashPayments(Number(c.totalCashPayments ?? c.systemCashPayments ?? 0));
    setActualCashCount(Number(c.actualCashCount ?? c.physicalCountedCash ?? 0));
    setTotalPosReceipts(Number(c.totalPosReceipts ?? c.systemPosReceipts ?? 0));
    setPosTransactionsCount(Number(c.posTransactionsCount ?? 0));
    setTransferredToSafe(Number(c.transferredToSafe ?? c.handoverToVaultAmount ?? 0));
    setTransferredToBank(Number(c.transferredToBank ?? 0));
    setBankAccountId(c.bankAccountId || bankAccounts[0]?.id || '');
    setCashierNotes(c.cashierNotes || '');
    setSupervisorNotes(c.supervisorNotes || '');
    const mappedStatus: EditableStatus =
      c.status === 'discrepancy' || c.status === 'disputed'
        ? 'discrepancy'
        : c.status === 'open'
        ? 'open'
        : 'closed';
    setStatus(mappedStatus);
    setAutoCalculatedApplied(false);
    setActiveSubView('form');
  };

  const handleCashierSelect = (id: string) => {
    setCashierId(id);
    const found = cashiers.find(c => c.id === id);
    if (found) {
      setCashierName(found.fullName);
      if (found.defaultCashDrawerId) {
        setCashDrawerId(found.defaultCashDrawerId);
      }
    } else {
      setCashierName('');
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!cashierId || !cashierName.trim()) {
      setFormError('لطفاً صندوق‌دار تحویل‌دهنده را انتخاب فرمایید.');
      return;
    }
    if (!cashDrawerId) {
      setFormError('لطفاً صندوق تحویلی را انتخاب فرمایید.');
      return;
    }
    if (retainedForNextShift < 0) {
      setFormError('جمع مبلغ تحویلی به گاوصندوق و واریزی به بانک نمی‌تواند بیشتر از موجودی فیزیکی شمارش‌شده باشد.');
      return;
    }
    if (Number(transferredToBank) > 0 && !bankAccountId) {
      setFormError('در صورت ثبت واریز به بانک، لطفاً حساب بانکی مقصد را انتخاب فرمایید.');
      return;
    }

    const currentList = db.cashierShiftCloseouts || [];
    let finalCloseoutNo = closeoutNo.trim();
    if (!editingCloseout) {
      const existingNos = currentList.map((c) => c.closeoutNo);
      const expectedAuto = buildNextDocNumberSync('treasury_shift_closeout', activePeriodId, existingNos);
      if (!finalCloseoutNo || finalCloseoutNo === expectedAuto || existingNos.includes(finalCloseoutNo)) {
        finalCloseoutNo = await allocateNextDocNumber('treasury_shift_closeout', activePeriodId, existingNos);
      }
    }

    const finalDiff = (Number(actualCashCount) || 0) - expectedCash;
    let finalStatus: EditableStatus = status;
    let autoDiscrepancyApplied = false;
    if (finalDiff !== 0 && status === 'closed') {
      finalStatus = 'discrepancy';
      autoDiscrepancyApplied = true;
    }

    const selectedDrawer = cashDrawers.find(d => d.id === cashDrawerId);
    const numOpening = Number(openingBalance) || 0;
    const numCashSales = Number(totalCashSales) || 0;
    const numCashReceipts = Number(totalCashReceipts) || 0;
    const numCashPayments = Number(totalCashPayments) || 0;
    const numActual = Number(actualCashCount) || 0;
    const numPos = Number(totalPosReceipts) || 0;
    const numPosCount = Number(posTransactionsCount) || 0;
    const numToSafe = Number(transferredToSafe) || 0;
    const numToBank = Number(transferredToBank) || 0;

    const closeoutObj: CashierShiftCloseout = {
      id: editingCloseout ? editingCloseout.id : nextSimpleId(currentList, getPrefixForCollection('cashierShiftCloseouts')),
      periodId: activePeriodId,
      closeoutNo: finalCloseoutNo,
      date: normalizeJalaliDate(date),
      shift,
      cashierId,
      cashierName: cashierName.trim(),
      cashDrawerId,
      cashDrawerName: selectedDrawer ? selectedDrawer.name : (editingCloseout?.cashDrawerName || ''),
      openingBalance: numOpening,
      openingCashBalance: numOpening,
      totalCashSales: numCashSales,
      totalCashReceipts: numCashReceipts,
      systemCashReceipts: numCashSales + numCashReceipts,
      totalCashPayments: numCashPayments,
      systemCashPayments: numCashPayments,
      expectedCash,
      systemExpectedCash: expectedCash,
      actualCashCount: numActual,
      physicalCountedCash: numActual,
      cashDifference: finalDiff,
      cashDiscrepancy: finalDiff,
      totalPosReceipts: numPos,
      systemPosReceipts: numPos,
      posTransactionsCount: numPosCount,
      transferredToSafe: numToSafe,
      handoverToVaultAmount: numToSafe,
      transferredToBank: numToBank,
      bankAccountId: numToBank > 0 ? (bankAccountId || undefined) : (bankAccountId || undefined),
      retainedForNextShift,
      cashierNotes: cashierNotes.trim(),
      supervisorNotes: supervisorNotes.trim(),
      status: finalStatus,
      closedAt: new Date().toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' }),
      approvedBy: 'سرپرست خزانه',
      createdAt: editingCloseout?.createdAt || new Date().toISOString(),
    };

    const updatedList = editingCloseout
      ? currentList.map(c => c.id === editingCloseout.id ? closeoutObj : c)
      : [closeoutObj, ...currentList];

    onUpdateDb({
      ...db,
      cashierShiftCloseouts: updatedList
    });

    if (autoDiscrepancyApplied) {
      feedback.warning('سند به دلیل وجود مغایرت نقدی با وضعیت «دارای مغایرت» ذخیره شد.');
    } else {
      feedback.success(editingCloseout ? 'برگه تسویه شیفت به‌روزرسانی شد.' : 'حساب روزانه و تسویه شیفت با موفقیت ثبت شد.');
    }

    setActiveSubView('list');
    setEditingCloseout(null);
  };

  const handleDelete = (c: CashierShiftCloseout) => {
    askConfirm(
      'حذف بستن حساب شیفت',
      `آیا از حذف برگه تسویه حساب شیفت شماره "${c.closeoutNo}" مربوط به صندوق‌دار "${c.cashierName}" اطمینان دارید؟`,
      () => {
        const updated = (db.cashierShiftCloseouts || []).filter(item => item.id !== c.id);
        onUpdateDb({
          ...db,
          cashierShiftCloseouts: updated
        });
        const remainingPeriodNos = updated
          .filter(item => item.periodId === activePeriodId)
          .map(item => item.closeoutNo);
        void rewindDocSequenceOnDelete('treasury_shift_closeout', activePeriodId, c.closeoutNo, remainingPeriodNos);
      }
    );
  };

  const handleExportExcel = () => {
    const rows = filteredCloseouts.map(c => ({
      'شماره برگه': c.closeoutNo,
      'تاریخ': c.date,
      'شیفت': getShiftLabel(c.shift).replace('شیفت ', ''),
      'صندوق‌دار': c.cashierName,
      'نام صندوق': c.cashDrawerName || cashDrawerMap[c.cashDrawerId] || '',
      'موجودی اول شیفت (ریال)': Number(c.openingBalance ?? c.openingCashBalance ?? 0),
      'موجودی دفتری (ریال)': Number(c.expectedCash ?? c.systemExpectedCash ?? 0),
      'شمارش فیزیکی (ریال)': Number(c.actualCashCount ?? c.physicalCountedCash ?? 0),
      'مغایرت (ریال)': Number(c.cashDifference ?? c.cashDiscrepancy ?? 0),
      'رسیدهای کارتخوان (ریال)': Number(c.totalPosReceipts ?? c.systemPosReceipts ?? 0),
      'تحویلی به گاوصندوق (ریال)': Number(c.transferredToSafe ?? c.handoverToVaultAmount ?? 0),
      'واریز به بانک (ریال)': Number(c.transferredToBank ?? 0),
      'تنخواه باقی‌مانده (ریال)': computeCloseoutRetained(c),
      'وضعیت': getStatusBadgeInfo(c.status).label,
    }));
    exportRowsToExcel(rows, 'بستن حساب شیفت‌ها', 'گزارش_بستن_حساب_صندوقداران');
  };

  const hasActiveFilters = Boolean(searchQuery.trim() || statusFilter !== 'all' || shiftFilter !== 'all');
  const handleClearFilters = () => {
    setSearchQuery('');
    setStatusFilter('all');
    setShiftFilter('all');
  };

  const hasUnconfirmedDocs = systemCalculations.draftOrPendingReceiptsCount > 0 || systemCalculations.draftOrPendingPaymentsCount > 0;

  return (
    <div className="space-y-6">
      {/* Unified KPI Strip */}
      <KpiStrip
        items={[
          { label: 'کل شیفت‌های بسته‌شده', value: stats.totalCount, sublabel: 'شیفت' },
          { label: 'مجموع گردش نقدینگی شیفت‌ها', value: toPersianDigits(formatWithCommas(stats.totalCashTurnover)), sublabel: 'ریال', tone: 'success' },
          { label: 'تراکنش‌های کارتخوان POS', value: toPersianDigits(formatWithCommas(stats.totalPos)), sublabel: 'ریال', tone: 'info' },
          { label: 'مجموع مغایرت‌های صندوق', value: toPersianDigits(formatWithCommas(stats.totalDiscrepancy)), sublabel: 'ریال', tone: stats.totalDiscrepancy < 0 ? 'danger' : 'warning' },
        ]}
      />

      {/* Main Container */}
      {activeSubView === 'form' ? (
        /* Form View */
        <div className="bg-slate-900/95 border border-slate-800 rounded-3xl p-6 shadow-2xl space-y-6">
          <div className="flex items-center justify-between border-b border-slate-800 pb-4">
            <div className="flex items-center gap-3">
              <div className="p-2.5 bg-amber-500/10 border border-amber-500/20 rounded-xl text-amber-400">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-white">
                  {editingCloseout ? 'ویرایش فرم بستن حساب صندوق‌دار' : 'فرم بستن حساب روزانه و تسویه شیفت صندوق‌دار'}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5">
                  محاسبه بر مبنای اسناد تاییدشده خزانه و مانده شیفت قبل همراه با تطبیق فروش POS و سپیدار (بدون دوباره‌شماری)
                </p>
              </div>
            </div>
            <button
              onClick={() => setActiveSubView('list')}
              className="p-2 hover:bg-slate-800 rounded-xl text-slate-400 hover:text-white transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {formError && (
            <div className="flex items-center gap-2 p-3.5 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs font-medium">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          {duplicateCloseout && (
            <div className="flex items-center gap-2 p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>
                هشدار: برای تاریخ <span className="font-mono font-bold">{toPersianDigits(date)}</span>،{' '}
                {getShiftLabel(shift)} و این صندوق، قبلاً برگه تسویه شماره{' '}
                <span className="font-mono font-bold">{duplicateCloseout.closeoutNo}</span> توسط «{duplicateCloseout.cashierName}» ثبت شده است.
              </span>
            </div>
          )}

          <form onSubmit={handleSave} className="space-y-6">
            {/* System Calculation Auto-Sync Banner */}
            <div className="bg-gradient-to-r from-amber-500/10 via-slate-900 to-amber-500/5 border border-amber-500/30 p-4 rounded-2xl flex flex-col md:flex-row items-start md:items-center justify-between gap-4 shadow-lg">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-amber-500/20 rounded-xl text-amber-400">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-black text-amber-300">استعلام هوشمند اسناد خزانه، POS و سپیدار</span>
                    {autoCalculatedApplied ? (
                      <span className="bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 text-[10px] px-2 py-0.5 rounded-full flex items-center gap-1 font-bold">
                        <CheckCircle2 className="w-3 h-3" /> همگام با اسناد تاییدشده خزانه
                      </span>
                    ) : (
                      <span className="bg-slate-800 text-slate-400 text-[10px] px-2 py-0.5 rounded-full font-medium">
                        ویرایش دستی / سفارشی
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-0.5">
                    موجودی دفتری فقط از <strong className="text-slate-200">اسناد تاییدشده خزانه</strong> تاریخ{' '}
                    <span className="text-white font-bold font-mono">{toPersianDigits(date)}</span> محاسبه می‌شود و فروش POS / سپیدار به عنوان مرجع تطبیق (بدون دوباره‌شماری) نمایش داده می‌شوند.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={applySystemCalculations}
                  className="px-3.5 py-2 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 rounded-xl text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-sm"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>اعمال مقادیر سیستمی در فرم</span>
                </button>
              </div>
            </div>

            {hasUnconfirmedDocs && (
              <div className="flex items-center gap-2 p-3 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-200 text-[11px]">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-400" />
                <span>
                  در این تاریخ{' '}
                  {systemCalculations.draftOrPendingReceiptsCount > 0 && (
                    <>{toPersianDigits(systemCalculations.draftOrPendingReceiptsCount)} سند دریافت </>
                  )}
                  {systemCalculations.draftOrPendingReceiptsCount > 0 && systemCalculations.draftOrPendingPaymentsCount > 0 && 'و '}
                  {systemCalculations.draftOrPendingPaymentsCount > 0 && (
                    <>{toPersianDigits(systemCalculations.draftOrPendingPaymentsCount)} سند پرداخت </>
                  )}
                  تاییدنشده (پیش‌نویس/در انتظار) وجود دارد که در محاسبه لحاظ نشده است.
                </span>
              </div>
            )}

            {/* 3-Source Reconciliation Reference Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
              {/* Source 1: Confirmed Treasury Documents */}
              <div className="bg-slate-950/70 p-3.5 rounded-2xl border border-emerald-500/25 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-300 flex items-center gap-1.5">
                    <Vault className="w-3.5 h-3.5" />
                    اسناد تاییدشده خزانه (مبنای دفتری)
                  </span>
                  <span className="text-[10px] text-slate-400">
                    {toPersianDigits(systemCalculations.receiptsCount)} دریافت / {toPersianDigits(systemCalculations.paymentsCount)} پرداخت
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">فروش نقدی</span>
                    <span className="text-emerald-400 font-bold font-mono">{toPersianDigits(formatWithCommas(systemCalculations.cashSales))}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">سایر دریافتی‌ها</span>
                    <span className="text-cyan-300 font-bold font-mono">{toPersianDigits(formatWithCommas(systemCalculations.otherReceipts))}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">پرداختی نقدی</span>
                    <span className="text-rose-400 font-bold font-mono">{toPersianDigits(formatWithCommas(systemCalculations.cashPayments))}</span>
                  </div>
                  <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                    <span className="text-[10px] text-slate-400 block">POS ({toPersianDigits(systemCalculations.posCount)} تراکنش)</span>
                    <span className="text-cyan-400 font-bold font-mono">{toPersianDigits(formatWithCommas(systemCalculations.posAmount))}</span>
                  </div>
                </div>
              </div>

              {/* Source 2: POS / ERP Sales Transactions */}
              <div className="bg-slate-950/70 p-3.5 rounded-2xl border border-cyan-500/25 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-cyan-300 flex items-center gap-1.5">
                    <Store className="w-3.5 h-3.5" />
                    فروش سیستم / POS (مرجع تطبیق)
                  </span>
                  <span className="text-[10px] text-slate-400">
                    {toPersianDigits(erpSalesSummary.invoiceCount)} فاکتور
                  </span>
                </div>
                {erpSalesSummary.rowCount === 0 ? (
                  <div className="bg-slate-900/60 p-4 rounded-xl border border-slate-800 text-slate-500 text-[11px] text-center">
                    فروشی در این تاریخ در جدول فروش ثبت نشده است.
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">فروش خالص (ریال)</span>
                        <span className="text-white font-bold font-mono">{toPersianDigits(formatWithCommas(erpSalesSummary.netSales))}</span>
                      </div>
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">برگشت از فروش ({toPersianDigits(erpSalesSummary.returnInvoiceCount)})</span>
                        <span className="text-rose-300 font-bold font-mono">{toPersianDigits(formatWithCommas(erpSalesSummary.returnsAmount))}</span>
                      </div>
                    </div>
                    <div className={`px-2.5 py-1.5 rounded-lg text-[10px] font-medium flex items-center justify-between ${
                      erpSalesDiff === 0
                        ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
                    }`}>
                      <span>اختلاف با (نقدی+POS خزانه):</span>
                      <span className="font-mono font-bold">
                        {erpSalesDiff === 0 ? 'مطابق' : `${toPersianDigits(formatWithCommas(erpSalesDiff || 0))} ریال`}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              {/* Source 3: Sepidar Daily Dashboard */}
              <div className="bg-slate-950/70 p-3.5 rounded-2xl border border-purple-500/25 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-purple-300 flex items-center gap-1.5">
                    <Database className="w-3.5 h-3.5" />
                    فروش روزانه سپیدار (مرجع تطبیق)
                  </span>
                  {sepidarLoading ? (
                    <Loader2 className="w-3.5 h-3.5 text-purple-400 animate-spin" />
                  ) : sepidarReport ? (
                    <span className="text-[10px] text-slate-400">
                      {toPersianDigits(sepidarReport.salesSummary.confirmedInvoiceCount)} فاکتور
                    </span>
                  ) : null}
                </div>
                {sepidarLoading ? (
                  <div className="bg-slate-900/60 p-4 rounded-xl border border-slate-800 text-slate-400 text-[11px] text-center">
                    در حال استعلام فروش روزانه سپیدار...
                  </div>
                ) : !sepidarReport ? (
                  <div className="bg-slate-900/60 p-4 rounded-xl border border-slate-800 text-slate-500 text-[11px] text-center">
                    {sepidarUnavailable || 'داده سپیدار در دسترس نیست.'}
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">فروش خالص سپیدار</span>
                        <span className="text-white font-bold font-mono">{toPersianDigits(formatWithCommas(sepidarReport.salesSummary.netSalesRial))}</span>
                      </div>
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">برگشتی ({toPersianDigits(sepidarReport.salesSummary.returnsCount)})</span>
                        <span className="text-rose-300 font-bold font-mono">{toPersianDigits(formatWithCommas(sepidarReport.salesSummary.returnsRial))}</span>
                      </div>
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">دریافت نقدی سپیدار</span>
                        <span className="text-emerald-300 font-bold font-mono">{toPersianDigits(formatWithCommas(sepidarReport.receiptsSummary.cashRial))}</span>
                      </div>
                      <div className="bg-slate-900/80 p-2 rounded-xl border border-slate-800">
                        <span className="text-[10px] text-slate-400 block">دریافت POS سپیدار</span>
                        <span className="text-cyan-300 font-bold font-mono">{toPersianDigits(formatWithCommas(sepidarReport.receiptsSummary.posTotalRial))}</span>
                      </div>
                    </div>
                    <div className={`px-2.5 py-1.5 rounded-lg text-[10px] font-medium flex items-center justify-between ${
                      sepidarSalesDiff === 0
                        ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/20'
                        : 'bg-amber-500/10 text-amber-300 border border-amber-500/20'
                    }`}>
                      <span>اختلاف خزانه با فروش خالص سپیدار:</span>
                      <span className="font-mono font-bold">
                        {sepidarSalesDiff === 0 ? 'مطابق' : `${toPersianDigits(formatWithCommas(sepidarSalesDiff || 0))} ریال`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5 text-xs">
              {/* Closeout No */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Hash className="w-3.5 h-3.5 text-amber-400" />
                  شماره برگه بستن حساب <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  value={closeoutNo}
                  onChange={(e) => setCloseoutNo(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors font-mono"
                  required
                />
              </div>

              {/* Date (ShamsiDatePicker) */}
              <div className="space-y-1.5">
                <ShamsiDatePicker
                  label={
                    <span className="flex items-center gap-1.5 text-slate-300 font-bold text-xs">
                      <Calendar className="w-3.5 h-3.5 text-amber-400" />
                      تاریخ تسویه شیفت <span className="text-rose-400">*</span>
                    </span>
                  }
                  value={date}
                  onChange={(val) => {
                    setDate(val);
                    if (editingCloseout) setAutoCalculatedApplied(false);
                  }}
                  buttonClassName="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white hover:border-amber-500/60 focus:border-amber-500 outline-none transition-colors font-mono text-xs flex items-center justify-between"
                />
              </div>

              {/* Shift */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-400" />
                  شیفت کاری
                </label>
                <select
                  value={shift}
                  onChange={(e) => setShift(e.target.value as ShiftKey)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors"
                >
                  <option value="morning">شیفت صبح (۰۸:۰۰ الی ۱۶:۰۰)</option>
                  <option value="evening">شیفت عصر (۱۶:۰۰ الی ۲۳:۰۰)</option>
                  <option value="night">شیفت شب</option>
                  <option value="full_day">تمام وقت / کامل روزانه</option>
                </select>
              </div>

              {/* Cashier Select */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <User className="w-3.5 h-3.5 text-amber-400" />
                  صندوق‌دار تحویل‌دهنده <span className="text-rose-400">*</span>
                </label>
                <select
                  value={cashierId}
                  onChange={(e) => handleCashierSelect(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors"
                  required
                >
                  <option value="">-- انتخاب صندوق‌دار --</option>
                  {cashiers.map(c => (
                    <option key={c.id} value={c.id}>
                      {c.fullName} ({c.code}){c.employeeCode ? ` — پرسنلی ${c.employeeCode}` : ''}
                    </option>
                  ))}
                </select>
              </div>

              {/* Cash Drawer */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <Vault className="w-3.5 h-3.5 text-amber-400" />
                  صندوق تحویلی <span className="text-rose-400">*</span>
                </label>
                <select
                  value={cashDrawerId}
                  onChange={(e) => setCashDrawerId(e.target.value)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors"
                  required
                >
                  <option value="">-- انتخاب صندوق --</option>
                  {cashDrawers.map(d => (
                    <option key={d.id} value={d.id}>{d.name} ({d.code})</option>
                  ))}
                </select>
              </div>

              {/* Opening Balance */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">موجودی تنخواه اول شیفت (ریال)</label>
                <input
                  type="text"
                  value={formatWithCommas(openingBalance)}
                  onChange={(e) => {
                    setOpeningBalance(parseNumber(e.target.value));
                    setAutoCalculatedApplied(false);
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-slate-200 font-bold text-left focus:border-amber-500 outline-none transition-colors font-mono"
                />
                {systemCalculations.openingInfo.sourceType === 'closeout' ? (
                  <p className="text-[10px] text-emerald-400/90">
                    منبع: مانده شیفت قبل ({systemCalculations.openingInfo.closeoutNo} — {toPersianDigits(systemCalculations.openingInfo.closeoutDate || '')})
                  </p>
                ) : systemCalculations.openingInfo.sourceType === 'drawer_initial' ? (
                  <p className="text-[10px] text-slate-400">
                    منبع: موجودی اولیه صندوق (تسویه قبلی ثبت نشده)
                  </p>
                ) : null}
              </div>

              {/* Cash Flow Panel */}
              <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-950/80 p-4 rounded-2xl border border-slate-800">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-emerald-400">جمع فروش نقدی شیفت (ریال)</label>
                    <span className="text-[10px] text-emerald-500/80 bg-emerald-500/10 px-1.5 py-0.5 rounded">خزانه تاییدشده</span>
                  </div>
                  <input
                    type="text"
                    value={formatWithCommas(totalCashSales)}
                    onChange={(e) => {
                      setTotalCashSales(parseNumber(e.target.value));
                      setAutoCalculatedApplied(false);
                    }}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-emerald-400 font-mono text-left font-bold focus:border-emerald-500 outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-cyan-300">سایر دریافتی‌های نقدی (ریال)</label>
                    <span className="text-[10px] text-cyan-400/80 bg-cyan-500/10 px-1.5 py-0.5 rounded">خزانه تاییدشده</span>
                  </div>
                  <input
                    type="text"
                    value={formatWithCommas(totalCashReceipts)}
                    onChange={(e) => {
                      setTotalCashReceipts(parseNumber(e.target.value));
                      setAutoCalculatedApplied(false);
                    }}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-cyan-300 font-mono text-left font-bold focus:border-cyan-500 outline-none"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="font-bold text-rose-400">پرداختی‌ها و هزینه‌های نقدی (ریال)</label>
                    <span className="text-[10px] text-rose-400/80 bg-rose-500/10 px-1.5 py-0.5 rounded">خزانه تاییدشده</span>
                  </div>
                  <input
                    type="text"
                    value={formatWithCommas(totalCashPayments)}
                    onChange={(e) => {
                      setTotalCashPayments(parseNumber(e.target.value));
                      setAutoCalculatedApplied(false);
                    }}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-rose-400 font-mono text-left font-bold focus:border-rose-500 outline-none"
                  />
                </div>
              </div>

              {/* Physical Count & Difference Panel */}
              <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-3 gap-4 bg-slate-950 p-4 rounded-2xl border border-amber-500/30">
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">موجودی دفتری مورد انتظار (ریال)</label>
                  <div className="w-full bg-slate-900 border border-slate-800 rounded-xl p-3 text-slate-300 font-black text-sm text-left font-mono">
                    {toPersianDigits(formatWithCommas(expectedCash))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-amber-400 font-bold flex items-center gap-1.5">
                    <Calculator className="w-3.5 h-3.5" />
                    موجودی فیزیکی شمارش‌شده (ریال) <span className="text-rose-400">*</span>
                  </label>
                  <input
                    type="text"
                    value={formatWithCommas(actualCashCount)}
                    onChange={(e) => {
                      setActualCashCount(parseNumber(e.target.value));
                      setAutoCalculatedApplied(false);
                    }}
                    className="w-full bg-slate-900 border border-amber-500/50 rounded-xl p-3 text-amber-300 font-black text-sm text-left font-mono focus:border-amber-400 outline-none"
                    required
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">وضعیت مغایرت (کسری / مازاد)</label>
                  <div className={`w-full bg-slate-900 border rounded-xl p-3 font-black text-sm text-left font-mono ${
                    cashDifference === 0
                      ? 'border-emerald-500/40 text-emerald-400'
                      : cashDifference > 0
                      ? 'border-cyan-500/40 text-cyan-300'
                      : 'border-rose-500/40 text-rose-400'
                  }`}>
                    {cashDifference === 0 ? 'تراز دقیق (بدون مغایرت)' : `${toPersianDigits(formatWithCommas(cashDifference))} ریال ${cashDifference > 0 ? '(مازاد)' : '(کسری)'}`}
                  </div>
                </div>
              </div>

              {/* POS Summary + Status */}
              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold flex items-center gap-1.5">
                  <CreditCard className="w-3.5 h-3.5 text-cyan-400" />
                  مجموع تراکنش‌های کارتخوان (ریال)
                </label>
                <input
                  type="text"
                  value={formatWithCommas(totalPosReceipts)}
                  onChange={(e) => {
                    setTotalPosReceipts(parseNumber(e.target.value));
                    setAutoCalculatedApplied(false);
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-cyan-300 font-bold text-left focus:border-amber-500 outline-none transition-colors font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">تعداد کل تراکنش‌های کارتخوان</label>
                <input
                  type="number"
                  min={0}
                  value={posTransactionsCount}
                  onChange={(e) => {
                    setPosTransactionsCount(parseInt(e.target.value, 10) || 0);
                    setAutoCalculatedApplied(false);
                  }}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors font-mono"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-slate-300 font-bold">وضعیت برگه تسویه</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as EditableStatus)}
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors"
                >
                  <option value="closed">بسته و تایید شده</option>
                  <option value="open">باز (در حال بررسی)</option>
                  <option value="discrepancy">دارای مغایرت</option>
                </select>
                {cashDifference !== 0 && status === 'closed' && (
                  <p className="text-[10px] text-amber-400">در زمان ذخیره، به دلیل وجود مغایرت، وضعیت به «دارای مغایرت» تغییر می‌یابد.</p>
                )}
              </div>

              {/* Cash Handover & Retained Panel */}
              <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-4 gap-4 bg-slate-950/80 p-4 rounded-2xl border border-slate-800">
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold flex items-center gap-1.5">
                    <Vault className="w-3.5 h-3.5 text-emerald-400" />
                    تحویلی به گاوصندوق (ریال)
                  </label>
                  <input
                    type="text"
                    value={formatWithCommas(transferredToSafe)}
                    onChange={(e) => setTransferredToSafe(parseNumber(e.target.value))}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-emerald-400 font-bold text-left focus:border-emerald-500 outline-none font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold flex items-center gap-1.5">
                    <Landmark className="w-3.5 h-3.5 text-cyan-400" />
                    واریزی به بانک (ریال)
                  </label>
                  <input
                    type="text"
                    value={formatWithCommas(transferredToBank)}
                    onChange={(e) => setTransferredToBank(parseNumber(e.target.value))}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-cyan-300 font-bold text-left focus:border-cyan-500 outline-none font-mono"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">
                    حساب بانکی مقصد {Number(transferredToBank) > 0 && <span className="text-rose-400">*</span>}
                  </label>
                  <select
                    value={bankAccountId}
                    onChange={(e) => setBankAccountId(e.target.value)}
                    className="w-full bg-slate-900 border border-slate-800 rounded-xl p-2.5 text-white focus:border-cyan-500 outline-none"
                  >
                    <option value="">-- انتخاب حساب بانکی --</option>
                    {bankAccounts.map(b => (
                      <option key={b.id} value={b.id}>
                        {b.bankName} — {b.accountNumber || b.title || b.id}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">تنخواه باقی‌مانده برای شیفت بعد</label>
                  <div className={`w-full bg-slate-900 border rounded-xl p-2.5 font-black text-left font-mono ${
                    retainedForNextShift < 0
                      ? 'border-rose-500/50 text-rose-400'
                      : 'border-emerald-500/30 text-amber-300'
                  }`}>
                    {toPersianDigits(formatWithCommas(retainedForNextShift))} ریال
                  </div>
                  {retainedForNextShift < 0 && (
                    <p className="text-[10px] text-rose-400">مبلغ تحویلی و واریزی بیشتر از موجودی شمارش‌شده است!</p>
                  )}
                </div>
              </div>

              {/* Notes */}
              <div className="md:col-span-3 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">یادداشت صندوق‌دار</label>
                  <textarea
                    rows={2}
                    placeholder="توضیحات در خصوص مغایرت، اسکناس‌های فرسوده، چک‌های دریافتی..."
                    value={cashierNotes}
                    onChange={(e) => setCashierNotes(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors text-xs"
                  />
                </div>
                <div className="space-y-1.5">
                  <label className="text-slate-300 font-bold">تایید و یادداشت سرپرست خزانه</label>
                  <textarea
                    rows={2}
                    placeholder="توضیحات سرپرست، تحویل وجه و تایید تراز نهایی..."
                    value={supervisorNotes}
                    onChange={(e) => setSupervisorNotes(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3 text-white focus:border-amber-500 outline-none transition-colors text-xs"
                  />
                </div>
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
                {editingCloseout ? 'ذخیره تغییرات' : 'تایید نهایی و بستن حساب شیفت'}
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
            title="فیلتر زمانی تسویه شیفت‌ها:"
            colorScheme="amber"
          />

          {/* Unified Toolbar & Filter Bar */}
          <UnifiedToolbar
            searchValue={searchQuery}
            onSearchChange={setSearchQuery}
            searchPlaceholder="جستجو با شماره برگه، نام صندوق‌دار، نام صندوق، یادداشت‌ها..."
            hasActiveFilters={hasActiveFilters}
            onClearFilters={handleClearFilters}
            onExportExcel={handleExportExcel}
            onPrint={() => printElement('closeouts-table-print', 'فهرست بستن حساب شیفت صندوقداران')}
            onAdd={handleOpenNew}
            addLabel="ثبت بستن حساب شیفت"
          />

          <UnifiedFilterBar columnsClass="grid-cols-1 sm:grid-cols-2">
            <div>
              <label className={UNIFIED_FILTER_LABEL_CLASS}>نوبت کاری (شیفت)</label>
              <select
                value={shiftFilter}
                onChange={(e) => setShiftFilter(e.target.value)}
                className={UNIFIED_FILTER_SELECT_CLASS}
              >
                <option value="all">همه شیفت‌ها</option>
                <option value="morning">شیفت صبح</option>
                <option value="evening">شیفت عصر</option>
                <option value="night">شیفت شب</option>
                <option value="full_day">تمام وقت</option>
              </select>
            </div>
            <div>
              <label className={UNIFIED_FILTER_LABEL_CLASS}>وضعیت بستن حساب</label>
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className={UNIFIED_FILTER_SELECT_CLASS}
              >
                <option value="all">همه وضعیت‌ها</option>
                <option value="closed">بسته و تایید شده</option>
                <option value="discrepancy">دارای مغایرت</option>
                <option value="open">باز</option>
              </select>
            </div>
          </UnifiedFilterBar>

          {/* Closeouts Table */}
          <div id="closeouts-table-print" className="overflow-x-auto rounded-2xl border border-slate-800 bg-slate-950/60">
            <table className="w-full text-right text-xs text-slate-300">
              <thead className="bg-slate-900/90 text-slate-400 border-b border-slate-800 font-bold select-none">
                <tr>
                  <th className="p-3.5">#</th>
                  <th className="p-3.5">شماره برگه / تاریخ</th>
                  <th className="p-3.5">صندوق‌دار / صندوق / شیفت</th>
                  <th className="p-3.5 text-left">موجودی دفتری</th>
                  <th className="p-3.5 text-left">شمارش فیزیکی</th>
                  <th className="p-3.5 text-center">مغایرت</th>
                  <th className="p-3.5 text-left">مانده شیفت بعد</th>
                  <th className="p-3.5 text-left">کارتخوان POS</th>
                  <th className="p-3.5 text-center">وضعیت</th>
                  <th className="p-3.5 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {filteredCloseouts.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-500">
                      هیچ برگه بستن حساب صندوق‌داری یافت نشد.
                    </td>
                  </tr>
                ) : (
                  filteredCloseouts.map((c, index) => {
                    const expectedVal = Number(c.expectedCash ?? c.systemExpectedCash ?? 0);
                    const actualVal = Number(c.actualCashCount ?? c.physicalCountedCash ?? 0);
                    const diffVal = Number(c.cashDifference ?? c.cashDiscrepancy ?? 0);
                    const posVal = Number(c.totalPosReceipts ?? c.systemPosReceipts ?? 0);
                    const retainedVal = computeCloseoutRetained(c);
                    const drawerTitle = c.cashDrawerName || cashDrawerMap[c.cashDrawerId] || '-';
                    const badge = getStatusBadgeInfo(c.status);

                    return (
                      <tr key={c.id} className="hover:bg-slate-900/50 transition-colors">
                        <td className="p-3.5 text-slate-500 font-mono">{toPersianDigits(index + 1)}</td>
                        <td className="p-3.5">
                          <div className="font-mono font-bold text-amber-400">{c.closeoutNo}</div>
                          <span className="font-mono text-[10px] text-slate-400 block mt-0.5">
                            {toPersianDigits(c.date)}
                          </span>
                        </td>
                        <td className="p-3.5">
                          <div className="font-bold text-white flex items-center gap-1">
                            <User className="w-3.5 h-3.5 text-slate-400" />
                            {c.cashierName}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5 text-[10px]">
                            <span className="text-amber-400">{getShiftLabel(c.shift)}</span>
                            <span className="text-slate-500">|</span>
                            <span className="text-slate-300">{drawerTitle}</span>
                          </div>
                        </td>
                        <td className="p-3.5 text-left font-mono text-slate-300">
                          {toPersianDigits(formatWithCommas(expectedVal))}
                        </td>
                        <td className="p-3.5 text-left font-mono font-bold text-emerald-400">
                          {toPersianDigits(formatWithCommas(actualVal))}
                        </td>
                        <td className="p-3.5 text-center font-mono">
                          {diffVal === 0 ? (
                            <span className="text-emerald-400 text-[11px] font-bold">تراز دقیق</span>
                          ) : (
                            <span className={`text-[11px] font-bold ${diffVal > 0 ? 'text-cyan-300' : 'text-rose-400'}`}>
                              {toPersianDigits(formatWithCommas(diffVal))} {diffVal > 0 ? '+' : ''}
                            </span>
                          )}
                        </td>
                        <td className="p-3.5 text-left font-mono text-amber-300">
                          {toPersianDigits(formatWithCommas(retainedVal))}
                        </td>
                        <td className="p-3.5 text-left font-mono text-cyan-300">
                          {toPersianDigits(formatWithCommas(posVal))}
                        </td>
                        <td className="p-3.5 text-center">
                          <span className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold ${badge.className}`}>
                            {badge.label}
                          </span>
                        </td>
                        <td className="p-3.5 text-center">
                          <div className="flex items-center justify-center gap-1.5">
                            <button
                              onClick={() => handleOpenEdit(c)}
                              className="p-1.5 hover:bg-slate-800 rounded-lg text-slate-400 hover:text-amber-400 transition-colors cursor-pointer"
                              title="ویرایش سند"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDelete(c)}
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
