/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo, useEffect } from 'react';
import { AppDatabase } from '../types';
import {
  Landmark, Vault, CreditCard, UserCheck, ArrowDownLeft,
  ArrowUpRight, Repeat, Receipt, Lock, Coins, Copy, SlidersHorizontal,
} from 'lucide-react';
import BankAccountsTab from './treasury/BankAccountsTab';
import CashDrawersTab from './treasury/CashDrawersTab';
import PosTerminalsTab from './treasury/PosTerminalsTab';
import CashiersTab from './treasury/CashiersTab';
import ReceiptsTab from './treasury/ReceiptsTab';
import PaymentsTab from './treasury/PaymentsTab';
import BarterTab from './treasury/BarterTab';
import CounterpartySettlementTab from './treasury/CounterpartySettlementTab';
import CashierShiftCloseoutTab from './treasury/CashierShiftCloseoutTab';
import ChequeBooksTab from './treasury/ChequeBooksTab';
import { CopySectionKey } from '../utils/periodCopyEngine';
import CopyFromPeriodModal from './ui/CopyFromPeriodModal';
import {
  ModuleHeader,
  ModulePrimaryTabs,
  ErpButton,
  ERP_BUTTON_LABELS,
  useRbacModuleContext,
} from './ui/UnifiedErpUi';
import { canAccessSubTab } from '../shared/rbac';

interface TreasuryManagementProps {
  db: AppDatabase;
  onUpdateDb: (updated: AppDatabase) => void;
  activePeriodId: string;
  askConfirm: (title: string, message: string, action: () => void) => void;
}

export type TreasurySubTab =
  | 'bank_accounts'
  | 'cash_drawers'
  | 'pos_terminals'
  | 'cashiers'
  | 'cheque_books'
  | 'receipts'
  | 'payments'
  | 'barter'
  | 'settlement'
  | 'closeout';

type TreasuryPrimaryTab =
  | 'receipts'
  | 'payments'
  | 'barter'
  | 'settlement'
  | 'closeout'
  | 'master_setup';

type TreasuryMasterSubTab =
  | 'bank_accounts'
  | 'cheque_books'
  | 'cash_drawers'
  | 'pos_terminals'
  | 'cashiers';

const MASTER_SUB_TABS: TreasuryMasterSubTab[] = [
  'bank_accounts',
  'cheque_books',
  'cash_drawers',
  'pos_terminals',
  'cashiers',
];

const TREASURY_COPY_MAP: Record<TreasurySubTab, CopySectionKey> = {
  receipts: 'treasuryReceipts',
  payments: 'treasuryPayments',
  barter: 'barterTransactions',
  settlement: 'counterpartySettlements',
  closeout: 'cashierShiftCloseouts',
  bank_accounts: 'bankAccounts',
  cheque_books: 'chequeBooks',
  cash_drawers: 'cashDrawers',
  pos_terminals: 'posTerminals',
  cashiers: 'cashiers',
};

export default function TreasuryManagement({ db, onUpdateDb, activePeriodId, askConfirm }: TreasuryManagementProps) {
  const rbacCtx = useRbacModuleContext();
  const [activeSubTab, setActiveSubTab] = useState<TreasurySubTab>('receipts');
  const [lastMasterTab, setLastMasterTab] = useState<TreasuryMasterSubTab>('bank_accounts');
  const [showCopyModal, setShowCopyModal] = useState(false);

  const activePeriod = useMemo(
    () => (db.periods || []).find(p => p.id === activePeriodId),
    [db.periods, activePeriodId]
  );

  const counts = useMemo(() => {
    const inPeriod = <T extends { periodId?: string }>(arr?: T[]) =>
      (arr || []).filter(item => item.periodId === activePeriodId);
    const receiptsArr = inPeriod(db.treasuryReceipts);
    const paymentsArr = inPeriod(db.treasuryPayments);
    const totalReceipts = receiptsArr.reduce((s, r) => s + (Number((r as any).totalAmount ?? (r as any).amount) || 0), 0);
    const totalPayments = paymentsArr.reduce((s, p) => s + (Number((p as any).totalAmount ?? (p as any).amount) || 0), 0);
    return {
      receipts: receiptsArr.length,
      payments: paymentsArr.length,
      barter: inPeriod(db.barterTransactions).length,
      settlement: inPeriod(db.counterpartySettlements).length,
      closeout: inPeriod(db.cashierShiftCloseouts).length,
      bank_accounts: inPeriod(db.bankAccounts).length,
      cheque_books: inPeriod(db.chequeBooks).length,
      cash_drawers: inPeriod(db.cashDrawers).length,
      pos_terminals: inPeriod(db.posTerminals).length,
      cashiers: inPeriod(db.cashiers).length,
      totalReceipts,
      totalPayments,
    };
  }, [db, activePeriodId]);

  const masterSubTabItems = useMemo(() => {
    const all: Array<{ id: TreasuryMasterSubTab; label: string; icon: React.ReactNode; count: number }> = [
      { id: 'bank_accounts', label: 'حساب‌های بانکی', icon: <Landmark className="w-3.5 h-3.5" />, count: counts.bank_accounts },
      { id: 'cheque_books', label: 'دسته‌چک و برگه‌ها', icon: <CreditCard className="w-3.5 h-3.5" />, count: counts.cheque_books },
      { id: 'cash_drawers', label: 'صندوق‌ها', icon: <Vault className="w-3.5 h-3.5" />, count: counts.cash_drawers },
      { id: 'pos_terminals', label: 'کارتخوان‌ها (POS)', icon: <CreditCard className="w-3.5 h-3.5" />, count: counts.pos_terminals },
      { id: 'cashiers', label: 'صندوق‌داران', icon: <UserCheck className="w-3.5 h-3.5" />, count: counts.cashiers },
    ];
    if (!rbacCtx.user) return all;
    const allowed = all.filter((item) => canAccessSubTab(rbacCtx.user, 'treasury', item.id));
    return allowed.length > 0 ? allowed : all;
  }, [counts, rbacCtx.user]);

  const isMasterActive = (MASTER_SUB_TABS as string[]).includes(activeSubTab);
  const activePrimaryTab: TreasuryPrimaryTab = isMasterActive ? 'master_setup' : (activeSubTab as TreasuryPrimaryTab);

  // If current master sub-tab isn't accessible to user, switch to first allowed master sub-tab
  useEffect(() => {
    if (isMasterActive && !masterSubTabItems.some((m) => m.id === activeSubTab) && masterSubTabItems.length > 0) {
      setActiveSubTab(masterSubTabItems[0].id);
      setLastMasterTab(masterSubTabItems[0].id);
    }
  }, [isMasterActive, masterSubTabItems, activeSubTab]);

  const handlePrimaryTabChange = (tabId: TreasuryPrimaryTab) => {
    if (tabId === 'master_setup') {
      const target = masterSubTabItems.some((m) => m.id === lastMasterTab)
        ? lastMasterTab
        : (masterSubTabItems[0]?.id || 'bank_accounts');
      setActiveSubTab(target);
      setLastMasterTab(target);
    } else {
      setActiveSubTab(tabId);
    }
  };

  const totalDocs = counts.receipts + counts.payments + counts.barter + counts.settlement + counts.closeout;
  const masterTotalCount = masterSubTabItems.reduce((sum, item) => sum + item.count, 0);

  return (
    <div className="space-y-6 animate-fadeIn pb-12 text-right font-sans" dir="rtl">
      <div className="bg-white dark:bg-slate-900 p-4 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <ModuleHeader
          icon={<Coins className="w-5 h-5" />}
          title="مدیریت وجوه نقد و بانک (خزانه‌داری)"
          subtitle="کنترل یکپارچه نقدینگی، حساب‌های بانکی، کارتخوان‌ها، صندوق‌داران، اسناد دریافت و پرداخت، تهاتر و تسویه روزانه (ایزوله در دوره فعال)"
          periodName={activePeriod?.name}
          recordCount={totalDocs}
          recordLabel="سند خزانه"
          actions={
            <ErpButton variant="secondary" size="sm" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => setShowCopyModal(true)}>
              {ERP_BUTTON_LABELS.copyFromPeriod}
            </ErpButton>
          }
        />

        <ModulePrimaryTabs
          activeTab={activePrimaryTab}
          onChange={(id) => handlePrimaryTabChange(id as TreasuryPrimaryTab)}
          tabs={[
            { id: 'receipts', label: 'دریافت وجه', icon: <ArrowDownLeft className="w-4 h-4" />, count: counts.receipts },
            { id: 'payments', label: 'پرداخت وجه', icon: <ArrowUpRight className="w-4 h-4" />, count: counts.payments },
            { id: 'barter', label: 'تهاتر کالا و خدمات', icon: <Repeat className="w-4 h-4" />, count: counts.barter },
            { id: 'settlement', label: 'تسویه طرف مقابل', icon: <Receipt className="w-4 h-4" />, count: counts.settlement },
            { id: 'closeout', label: 'تأیید و تحویل وجوه شیفت (خزانه‌دار)', icon: <Lock className="w-4 h-4" />, count: counts.closeout },
            { id: 'master_setup', label: 'پایه‌ها و حساب‌های خزانه', icon: <SlidersHorizontal className="w-4 h-4" />, count: masterTotalCount },
          ]}
        />
      </div>

      {/* Tab Contents (Each tab renders its own KpiStrip -> UnifiedToolbar -> UnifiedFilterBar -> Table) */}
      <div className="bg-slate-900 border border-slate-800 text-slate-100 rounded-2xl sm:rounded-3xl shadow-xl p-3.5 sm:p-6 space-y-5 transition-all duration-300">
        {isMasterActive && (
          <div className="flex flex-wrap items-center gap-2 p-2 rounded-2xl bg-slate-950/70 border border-slate-800">
            {masterSubTabItems.map((item) => {
              const active = activeSubTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveSubTab(item.id);
                    setLastMasterTab(item.id);
                  }}
                  className={`px-3 py-2 rounded-xl text-xs font-black flex items-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'bg-slate-900 text-slate-300 border border-slate-800 hover:bg-slate-800'
                  }`}
                >
                  {item.icon}
                  <span>{item.label}</span>
                  <span
                    className={`text-[10px] tabular-nums px-1.5 py-0.5 rounded-md ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-800 text-slate-400'
                    }`}
                  >
                    {item.count.toLocaleString('fa-IR')}
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {activeSubTab === 'bank_accounts' && (
          <BankAccountsTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'cash_drawers' && (
          <CashDrawersTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'pos_terminals' && (
          <PosTerminalsTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'cashiers' && (
          <CashiersTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'receipts' && (
          <ReceiptsTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'payments' && (
          <PaymentsTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'cheque_books' && (
          <ChequeBooksTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'barter' && (
          <BarterTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'settlement' && (
          <CounterpartySettlementTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
        {activeSubTab === 'closeout' && (
          <CashierShiftCloseoutTab db={db} onUpdateDb={onUpdateDb} activePeriodId={activePeriodId} askConfirm={askConfirm} />
        )}
      </div>

      <CopyFromPeriodModal
        isOpen={showCopyModal}
        onClose={() => setShowCopyModal(false)}
        db={db}
        activePeriodId={activePeriodId}
        sectionKey={TREASURY_COPY_MAP[activeSubTab]}
        onUpdateDb={onUpdateDb}
      />
    </div>
  );
}
