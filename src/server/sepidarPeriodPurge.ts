/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Global Period-Scoped Purge Engine for Sepidar-Imported ERP Data.
 *
 * Allows Admin users to safely preview and purge Sepidar-originated records
 * within a specific (branchId, periodId) without affecting manual ERP records,
 * formula-linked products, or finalized/locked accounting journal vouchers.
 */

import type { Pool } from 'pg';
import {
  getPgPoolAsync,
  loadCollectionsFromPg,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
  type RecordPatchInput,
} from './pgDb.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { getSepidarAutoSyncJobStatus } from './sepidarAutoSyncEngine.ts';
import { writeSepidarAuditLog } from './sepidarPosRepo.ts';
import { isSepidarTaggedRecord } from '../shared/treasuryReceipt.ts';
import {
  SEPIDAR_DOCUMENT_ENTITY_TYPES,
  type SepidarPeriodPurgeCounts,
  type SepidarPeriodPurgeOptions,
  type SepidarPeriodPurgePreview,
  type SepidarPeriodPurgeResult,
} from '../shared/sepidarPos.ts';
import { DEFAULT_BRANCH_ID } from '../shared/branches.ts';
import type {
  BankAccount,
  CashDrawer,
  CounterpartySettlement,
  Customer,
  CustomerProductionOrder,
  DailyDepartmentOrder,
  Period,
  PosTerminal,
  Product,
  ProductFormula,
  ProductSale,
  PurchaseInvoice,
  SalesTransaction,
  Supplier,
  TreasuryPayment,
  TreasuryReceipt,
} from '../types.ts';

function normalizeCleanString(v: unknown): string {
  return String(v ?? '').trim();
}

function isSepidarIdPrefix(id: unknown, prefixes: string[]): boolean {
  const s = normalizeCleanString(id);
  return prefixes.some((p) => s.startsWith(p));
}

function stripSepidarTags(rec: Record<string, any>): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...rec };
  if (copy.sourceSystem === 'sepidar') delete copy.sourceSystem;
  if (copy.sourceLabel === 'سپیدار') delete copy.sourceLabel;
  delete copy.sepidarSourceId;
  delete copy.sepidarSourceCode;
  return copy;
}

function extractPeriodYearHint(period: Period | undefined): string | null {
  if (!period) return null;
  const fromStart = normalizeCleanString(period.startDate).match(/^(1[34]\d{2})/);
  if (fromStart) return fromStart[1];
  const fromId = normalizeCleanString(period.id).match(/(1[34]\d{2})/);
  if (fromId) return fromId[1];
  const fromName = normalizeCleanString(period.name)
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .match(/(1[34]\d{2})/);
  if (fromName) return fromName[1];
  return null;
}

async function tableExists(pool: Pool, tableName: string): Promise<boolean> {
  const res = await pool.query<{ tbl: string | null }>(`SELECT to_regclass($1) AS tbl`, [tableName]);
  return Boolean(res.rows[0]?.tbl);
}

interface ComputedPurgePlan {
  branchId: string;
  periodId: string;
  periodName: string;
  periodYearHint: string | null;
  options: SepidarPeriodPurgeOptions;
  counts: SepidarPeriodPurgeCounts;
  warnings: string[];
  versions: Record<string, number>;
  recordPatches: Record<string, RecordPatchInput>;
  accountingDraftVoucherIds: string[];
  accountingLinkIdsToDelete: string[];
  sqlTablesPresent: {
    posInvoices: boolean;
    importedDocs: boolean;
    transferHistory: boolean;
    stagingRecords: boolean;
    syncCheckpoints: boolean;
    accJournalVouchers: boolean;
    accExternalPostLinks: boolean;
    erpDocSequences: boolean;
  };
  seqTypesToReset: string[];
}

function resolveSeqTypesToReset(options: SepidarPeriodPurgeOptions): string[] {
  if (!options.resetDocSequences) return [];
  const types: string[] = [];
  if (options.purgeSalesInvoices) types.push('pos_invoice', 'pos_sales_return');
  if (options.purgePurchaseInvoices) types.push('purchase_invoice');
  if (options.purgeTreasuryReceipts) types.push('treasury_receipt');
  if (options.purgeTreasuryPayments) types.push('treasury_payment');
  if (options.purgeSettlements) types.push('treasury_settlement');
  if (options.purgeMasterData) types.push('customer_profile', 'supplier_profile', 'treasury_cash_drawer');
  return Array.from(new Set(types));
}

function sanitizeOptions(raw: Partial<SepidarPeriodPurgeOptions>): SepidarPeriodPurgeOptions {
  const periodId = normalizeCleanString(raw.periodId);
  if (!periodId) {
    throw new Error('انتخاب دوره مالی برای پاک‌سازی الزامی است.');
  }
  return {
    periodId,
    purgeSalesInvoices: raw.purgeSalesInvoices !== false,
    purgePurchaseInvoices: raw.purgePurchaseInvoices !== false,
    purgeTreasuryReceipts: raw.purgeTreasuryReceipts !== false,
    purgeTreasuryPayments: raw.purgeTreasuryPayments !== false,
    purgeSettlements: raw.purgeSettlements !== false,
    purgeImportedArchive: raw.purgeImportedArchive !== false,
    purgeMasterData: Boolean(raw.purgeMasterData),
    purgeAccountingDrafts: Boolean(raw.purgeAccountingDrafts),
    purgeStagingAndCheckpoints: Boolean(raw.purgeStagingAndCheckpoints),
    resetDocSequences: Boolean(raw.resetDocSequences),
  };
}

async function buildSepidarPeriodPurgePlan(
  branchIdInput: string,
  rawOptions: Partial<SepidarPeriodPurgeOptions>,
  actor: PgUserPublic
): Promise<ComputedPurgePlan> {
  const branchId = normalizeCleanString(branchIdInput) || DEFAULT_BRANCH_ID;
  const options = sanitizeOptions(rawOptions);
  const pool = await getPgPoolAsync(branchId);
  if (!pool) {
    throw new Error('پایگاه داده PostgreSQL شعبه در دسترس نیست.');
  }

  const collectionsToLoad = [
    'periods',
    'salesTransactions',
    'productSales',
    'purchaseInvoices',
    'treasuryReceipts',
    'treasuryPayments',
    'counterpartySettlements',
  ];
  if (options.purgeMasterData) {
    collectionsToLoad.push(
      'products',
      'productFormulas',
      'customerProductionOrders',
      'dailyDepartmentOrders',
      'customers',
      'suppliers',
      'bankAccounts',
      'cashDrawers',
      'posTerminals'
    );
  }

  const loaded = await loadCollectionsFromPg(actor, collectionsToLoad, branchId);
  const periods: Period[] = Array.isArray(loaded.collections.periods)
    ? (loaded.collections.periods as Period[])
    : [];
  const targetPeriod = periods.find((p) => String(p?.id || '') === options.periodId);
  if (periods.length > 0 && !targetPeriod) {
    throw new Error(`دوره مالی با شناسه «${options.periodId}» یافت نشد.`);
  }
  const periodName = targetPeriod?.name || options.periodId;
  const periodYearHint = extractPeriodYearHint(targetPeriod);

  const counts: SepidarPeriodPurgeCounts = {
    posInvoices: 0,
    salesTransactions: 0,
    productSales: 0,
    purchaseInvoices: 0,
    treasuryReceipts: 0,
    treasuryPayments: 0,
    counterpartySettlements: 0,
    importedDocuments: 0,
    transferHistory: 0,
    stagingResetToPending: 0,
    productsDeleted: 0,
    productsUnlinked: 0,
    protectedProductsSkipped: 0,
    customersDeleted: 0,
    customersUnlinked: 0,
    suppliersDeleted: 0,
    suppliersUnlinked: 0,
    bankAccountsDeleted: 0,
    bankAccountsUnlinked: 0,
    cashDrawersDeleted: 0,
    cashDrawersUnlinked: 0,
    posTerminalsDeleted: 0,
    posTerminalsUnlinked: 0,
    accountingDraftVouchers: 0,
    accountingPostLinks: 0,
    accountingLockedVouchersSkipped: 0,
    stagingRecordsDeleted: 0,
    syncCheckpointsDeleted: 0,
    docSequencesReset: 0,
    totalOperationalDeleted: 0,
    totalMastersDeleted: 0,
    totalMastersUnlinked: 0,
  };

  const warnings: string[] = [];
  const recordPatches: Record<string, RecordPatchInput> = {};

  // Check SQL table presence
  const [
    hasPosInvoices,
    hasImportedDocs,
    hasTransferHistory,
    hasStagingRecords,
    hasSyncCheckpoints,
    hasAccJournalVouchers,
    hasAccExternalPostLinks,
    hasErpDocSequences,
  ] = await Promise.all([
    tableExists(pool, 'pos_invoices'),
    tableExists(pool, 'sepidar_imported_documents'),
    tableExists(pool, 'sepidar_transfer_history'),
    tableExists(pool, 'sepidar_staging_records'),
    tableExists(pool, 'sepidar_sync_checkpoints'),
    tableExists(pool, 'acc_journal_vouchers'),
    tableExists(pool, 'acc_external_post_links'),
    tableExists(pool, 'erp_doc_sequences'),
  ]);

  // Helper to collect collection deletions for operational records in target period
  const salesTxList: SalesTransaction[] = Array.isArray(loaded.collections.salesTransactions)
    ? (loaded.collections.salesTransactions as SalesTransaction[])
    : [];
  const productSalesList: ProductSale[] = Array.isArray(loaded.collections.productSales)
    ? (loaded.collections.productSales as ProductSale[])
    : [];
  const purchaseList: PurchaseInvoice[] = Array.isArray(loaded.collections.purchaseInvoices)
    ? (loaded.collections.purchaseInvoices as PurchaseInvoice[])
    : [];
  const receiptList: TreasuryReceipt[] = Array.isArray(loaded.collections.treasuryReceipts)
    ? (loaded.collections.treasuryReceipts as TreasuryReceipt[])
    : [];
  const paymentList: TreasuryPayment[] = Array.isArray(loaded.collections.treasuryPayments)
    ? (loaded.collections.treasuryPayments as TreasuryPayment[])
    : [];
  const settlementList: CounterpartySettlement[] = Array.isArray(loaded.collections.counterpartySettlements)
    ? (loaded.collections.counterpartySettlements as CounterpartySettlement[])
    : [];

  const deletedSalesTxIds = new Set<string>();
  const deletedPurchaseIds = new Set<string>();
  const deletedReceiptIds = new Set<string>();
  const deletedPaymentIds = new Set<string>();
  const deletedSettlementIds = new Set<string>();

  // 1) Sales invoices (SQL pos_invoices + salesTransactions + productSales)
  if (options.purgeSalesInvoices) {
    if (hasPosInvoices) {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM pos_invoices
         WHERE branch_id = $1 AND period_id = $2 AND source_system = 'sepidar'`,
        [branchId, options.periodId]
      );
      counts.posInvoices = Number(r.rows[0]?.cnt || 0);
    }

    const stxDeletes = salesTxList
      .filter(
        (tx) =>
          String(tx?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(tx) || isSepidarIdPrefix(tx?.id, ['sep-stx-']))
      )
      .map((tx) => String(tx.id));
    if (stxDeletes.length > 0) {
      counts.salesTransactions = stxDeletes.length;
      stxDeletes.forEach((id) => deletedSalesTxIds.add(id));
      recordPatches.salesTransactions = { deletes: stxDeletes };
    }

    const psDeletes = productSalesList
      .filter(
        (ps) =>
          String(ps?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(ps) || isSepidarIdPrefix(ps?.id, ['sep-ps-']))
      )
      .map((ps) => String(ps.id));
    if (psDeletes.length > 0) {
      counts.productSales = psDeletes.length;
      recordPatches.productSales = { deletes: psDeletes };
    }
  }

  // 2) Purchase invoices
  if (options.purgePurchaseInvoices) {
    const pinvDeletes = purchaseList
      .filter(
        (p) =>
          String(p?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(p) || isSepidarIdPrefix(p?.id, ['sep-pinv-']))
      )
      .map((p) => String(p.id));
    if (pinvDeletes.length > 0) {
      counts.purchaseInvoices = pinvDeletes.length;
      pinvDeletes.forEach((id) => deletedPurchaseIds.add(id));
      recordPatches.purchaseInvoices = { deletes: pinvDeletes };
    }
  }

  // 3) Treasury receipts
  if (options.purgeTreasuryReceipts) {
    const rcptDeletes = receiptList
      .filter(
        (r) =>
          String(r?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(r) || isSepidarIdPrefix(r?.id, ['sep-rcpt-']))
      )
      .map((r) => String(r.id));
    if (rcptDeletes.length > 0) {
      counts.treasuryReceipts = rcptDeletes.length;
      rcptDeletes.forEach((id) => deletedReceiptIds.add(id));
      recordPatches.treasuryReceipts = { deletes: rcptDeletes };
    }
  }

  // 4) Treasury payments
  if (options.purgeTreasuryPayments) {
    const payDeletes = paymentList
      .filter(
        (p) =>
          String(p?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(p) || isSepidarIdPrefix(p?.id, ['sep-pay-']))
      )
      .map((p) => String(p.id));
    if (payDeletes.length > 0) {
      counts.treasuryPayments = payDeletes.length;
      payDeletes.forEach((id) => deletedPaymentIds.add(id));
      recordPatches.treasuryPayments = { deletes: payDeletes };
    }
  }

  // 5) Counterparty settlements (POS.OffSetting)
  if (options.purgeSettlements) {
    const settleDeletes = settlementList
      .filter(
        (s) =>
          String(s?.periodId || '') === options.periodId &&
          (isSepidarTaggedRecord(s) || isSepidarIdPrefix(s?.id, ['sep-settle-']))
      )
      .map((s) => String(s.id));
    if (settleDeletes.length > 0) {
      counts.counterpartySettlements = settleDeletes.length;
      settleDeletes.forEach((id) => deletedSettlementIds.add(id));
      recordPatches.counterpartySettlements = { deletes: settleDeletes };
    }
  }

  // 6) Imported archive & staging reset (for clean re-sync into ERP)
  if (options.purgeImportedArchive) {
    if (hasImportedDocs) {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM sepidar_imported_documents
         WHERE branch_id = $1
           AND (
             resolved_refs_json->>'periodId' = $2
             OR ($3::text IS NOT NULL AND jalali_year_month LIKE ($3::text || '-%'))
             OR (resolved_refs_json->>'periodId' IS NULL AND $3::text IS NULL)
           )`,
        [branchId, options.periodId, periodYearHint]
      );
      counts.importedDocuments = Number(r.rows[0]?.cnt || 0);
    }
    if (hasTransferHistory) {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM sepidar_transfer_history
         WHERE branch_id = $1 AND transfer_scope = 'document'`,
        [branchId]
      );
      counts.transferHistory = Number(r.rows[0]?.cnt || 0);
    }
    if (hasStagingRecords && !options.purgeStagingAndCheckpoints) {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM sepidar_staging_records
         WHERE branch_id = $1
           AND entity_group = 'document'
           AND (
             transferred_at IS NOT NULL
             OR match_status IN ('transferred', 'approved')
             OR erp_record_id IS NOT NULL
           )
           AND ($2::text IS NULL OR jalali_year_month IS NULL OR jalali_year_month LIKE ($2::text || '-%'))`,
        [branchId, periodYearHint]
      );
      counts.stagingResetToPending = Number(r.rows[0]?.cnt || 0);
    }
  }

  // 7) Master data (formula-safe & reference-safe)
  if (options.purgeMasterData) {
    const products: Product[] = Array.isArray(loaded.collections.products)
      ? (loaded.collections.products as Product[])
      : [];
    const productFormulas: ProductFormula[] = Array.isArray(loaded.collections.productFormulas)
      ? (loaded.collections.productFormulas as ProductFormula[])
      : [];
    const customerOrders: CustomerProductionOrder[] = Array.isArray(loaded.collections.customerProductionOrders)
      ? (loaded.collections.customerProductionOrders as CustomerProductionOrder[])
      : [];
    const dailyOrders: DailyDepartmentOrder[] = Array.isArray(loaded.collections.dailyDepartmentOrders)
      ? (loaded.collections.dailyDepartmentOrders as DailyDepartmentOrder[])
      : [];
    const customers: Customer[] = Array.isArray(loaded.collections.customers)
      ? (loaded.collections.customers as Customer[])
      : [];
    const suppliers: Supplier[] = Array.isArray(loaded.collections.suppliers)
      ? (loaded.collections.suppliers as Supplier[])
      : [];
    const bankAccounts: BankAccount[] = Array.isArray(loaded.collections.bankAccounts)
      ? (loaded.collections.bankAccounts as BankAccount[])
      : [];
    const cashDrawers: CashDrawer[] = Array.isArray(loaded.collections.cashDrawers)
      ? (loaded.collections.cashDrawers as CashDrawer[])
      : [];
    const posTerminals: PosTerminal[] = Array.isArray(loaded.collections.posTerminals)
      ? (loaded.collections.posTerminals as PosTerminal[])
      : [];

    // Protected products: referenced by any formula, production order, or surviving manual sales transaction
    const protectedProductRefs = new Set<string>();
    for (const f of productFormulas) {
      if (String(f?.periodId || '') !== options.periodId) continue;
      if (f.productId) protectedProductRefs.add(String(f.productId).trim());
    }
    for (const o of customerOrders) {
      if (String(o?.periodId || '') !== options.periodId) continue;
      for (const it of o.items || []) {
        if (it?.productId) protectedProductRefs.add(String(it.productId).trim());
      }
    }
    for (const d of dailyOrders) {
      if (String(d?.periodId || '') !== options.periodId) continue;
      for (const it of d.items || []) {
        if (it?.productId) protectedProductRefs.add(String(it.productId).trim());
      }
    }
    for (const tx of salesTxList) {
      if (String(tx?.periodId || '') !== options.periodId) continue;
      if (deletedSalesTxIds.has(String(tx.id))) continue;
      if (tx.productId) protectedProductRefs.add(String(tx.productId).trim());
      if (tx.productCode) protectedProductRefs.add(String(tx.productCode).trim());
    }

    const prodDeletes: string[] = [];
    const prodUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const p of products) {
      if (String(p?.periodId || '') !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(p);
      const createdBySepidar = isSepidarIdPrefix(p.id, ['sep-prod-', 'sep-item-']);
      if (!tagged && !createdBySepidar) continue;

      const isProtected =
        protectedProductRefs.has(String(p.id).trim()) ||
        (p.code ? protectedProductRefs.has(String(p.code).trim()) : false) ||
        (p.accountId ? protectedProductRefs.has(String(p.accountId).trim()) : false);

      if (createdBySepidar && !isProtected) {
        prodDeletes.push(String(p.id));
        counts.productsDeleted++;
      } else {
        if (createdBySepidar && isProtected) {
          counts.protectedProductsSkipped++;
        }
        if (tagged) {
          prodUpserts.push({ id: String(p.id), data: stripSepidarTags(p) });
          counts.productsUnlinked++;
        }
      }
    }
    if (prodDeletes.length > 0 || prodUpserts.length > 0) {
      recordPatches.products = {
        deletes: prodDeletes.length > 0 ? prodDeletes : undefined,
        upserts: prodUpserts.length > 0 ? prodUpserts : undefined,
      };
    }

    // Surviving manual references to customers, suppliers, banks, drawers, pos terminals
    const survivingCustomerIds = new Set<string>();
    const survivingSupplierIds = new Set<string>();
    const survivingBankIds = new Set<string>();
    const survivingDrawerIds = new Set<string>();
    const survivingPosIds = new Set<string>();

    for (const o of customerOrders) {
      if (String(o?.periodId || '') === options.periodId && o.customerId) {
        survivingCustomerIds.add(String(o.customerId));
      }
    }
    for (const p of purchaseList) {
      if (String(p?.periodId || '') === options.periodId && !deletedPurchaseIds.has(String(p.id))) {
        if (p.supplierId) survivingSupplierIds.add(String(p.supplierId));
      }
    }
    for (const r of receiptList) {
      if (String(r?.periodId || '') === options.periodId && !deletedReceiptIds.has(String(r.id))) {
        if (r.counterpartyId) {
          if (r.counterpartyType === 'customer') survivingCustomerIds.add(String(r.counterpartyId));
          if (r.counterpartyType === 'supplier') survivingSupplierIds.add(String(r.counterpartyId));
        }
        if (r.bankAccountId) survivingBankIds.add(String(r.bankAccountId));
        if (r.cashDrawerId) survivingDrawerIds.add(String(r.cashDrawerId));
        if (r.posTerminalId) survivingPosIds.add(String(r.posTerminalId));
        for (const ln of r.paymentLines || []) {
          if (ln.bankAccountId) survivingBankIds.add(String(ln.bankAccountId));
          if (ln.cashDrawerId) survivingDrawerIds.add(String(ln.cashDrawerId));
          if (ln.posTerminalId) survivingPosIds.add(String(ln.posTerminalId));
        }
      }
    }
    for (const p of paymentList) {
      if (String(p?.periodId || '') === options.periodId && !deletedPaymentIds.has(String(p.id))) {
        if (p.beneficiaryId) {
          if (p.beneficiaryType === 'supplier') survivingSupplierIds.add(String(p.beneficiaryId));
          if (p.beneficiaryType === 'customer') survivingCustomerIds.add(String(p.beneficiaryId));
        }
        if (p.bankAccountId) survivingBankIds.add(String(p.bankAccountId));
        if (p.cashDrawerId) survivingDrawerIds.add(String(p.cashDrawerId));
      }
    }
    for (const s of settlementList) {
      if (String(s?.periodId || '') === options.periodId && !deletedSettlementIds.has(String(s.id))) {
        if (s.partyId) {
          if (s.partyType === 'customer') survivingCustomerIds.add(String(s.partyId));
          if (s.partyType === 'supplier') survivingSupplierIds.add(String(s.partyId));
        }
        if (s.bankAccountId) survivingBankIds.add(String(s.bankAccountId));
        if (s.cashDrawerId) survivingDrawerIds.add(String(s.cashDrawerId));
        if (s.posTerminalId) survivingPosIds.add(String(s.posTerminalId));
      }
    }

    // Customers
    const custDeletes: string[] = [];
    const custUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const c of customers) {
      if (String(c?.periodId || '') !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(c);
      const createdBySepidar = isSepidarIdPrefix(c.id, ['sep-cust-']);
      if (!tagged && !createdBySepidar) continue;
      if (createdBySepidar && !survivingCustomerIds.has(String(c.id))) {
        custDeletes.push(String(c.id));
        counts.customersDeleted++;
      } else if (tagged) {
        custUpserts.push({ id: String(c.id), data: stripSepidarTags(c) });
        counts.customersUnlinked++;
      }
    }
    if (custDeletes.length > 0 || custUpserts.length > 0) {
      recordPatches.customers = {
        deletes: custDeletes.length > 0 ? custDeletes : undefined,
        upserts: custUpserts.length > 0 ? custUpserts : undefined,
      };
    }

    // Suppliers
    const supDeletes: string[] = [];
    const supUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const s of suppliers) {
      if (String(s?.periodId || '') !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(s);
      const createdBySepidar = isSepidarIdPrefix(s.id, ['sep-sup-']);
      if (!tagged && !createdBySepidar) continue;
      if (createdBySepidar && !survivingSupplierIds.has(String(s.id))) {
        supDeletes.push(String(s.id));
        counts.suppliersDeleted++;
      } else if (tagged) {
        supUpserts.push({ id: String(s.id), data: stripSepidarTags(s) });
        counts.suppliersUnlinked++;
      }
    }
    if (supDeletes.length > 0 || supUpserts.length > 0) {
      recordPatches.suppliers = {
        deletes: supDeletes.length > 0 ? supDeletes : undefined,
        upserts: supUpserts.length > 0 ? supUpserts : undefined,
      };
    }

    // Bank Accounts
    const bankDeletes: string[] = [];
    const bankUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const b of bankAccounts) {
      if (b?.periodId && String(b.periodId) !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(b);
      const createdBySepidar = isSepidarIdPrefix(b.id, ['sep-bank-']);
      if (!tagged && !createdBySepidar) continue;
      if (createdBySepidar && !survivingBankIds.has(String(b.id))) {
        bankDeletes.push(String(b.id));
        counts.bankAccountsDeleted++;
      } else if (tagged) {
        bankUpserts.push({ id: String(b.id), data: stripSepidarTags(b) });
        counts.bankAccountsUnlinked++;
      }
    }
    if (bankDeletes.length > 0 || bankUpserts.length > 0) {
      recordPatches.bankAccounts = {
        deletes: bankDeletes.length > 0 ? bankDeletes : undefined,
        upserts: bankUpserts.length > 0 ? bankUpserts : undefined,
      };
    }

    // Cash Drawers
    const drawerDeletes: string[] = [];
    const drawerUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const d of cashDrawers) {
      if (d?.periodId && String(d.periodId) !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(d);
      const createdBySepidar = isSepidarIdPrefix(d.id, ['sep-cash-']);
      if (!tagged && !createdBySepidar) continue;
      if (createdBySepidar && !survivingDrawerIds.has(String(d.id))) {
        drawerDeletes.push(String(d.id));
        counts.cashDrawersDeleted++;
      } else if (tagged) {
        drawerUpserts.push({ id: String(d.id), data: stripSepidarTags(d) });
        counts.cashDrawersUnlinked++;
      }
    }
    if (drawerDeletes.length > 0 || drawerUpserts.length > 0) {
      recordPatches.cashDrawers = {
        deletes: drawerDeletes.length > 0 ? drawerDeletes : undefined,
        upserts: drawerUpserts.length > 0 ? drawerUpserts : undefined,
      };
    }

    // POS Terminals
    const posDeletes: string[] = [];
    const posUpserts: Array<{ id: string; data: Record<string, unknown> }> = [];
    for (const t of posTerminals) {
      if (t?.periodId && String(t.periodId) !== options.periodId) continue;
      const tagged = isSepidarTaggedRecord(t);
      const createdBySepidar = isSepidarIdPrefix(t.id, ['sep-pos-']);
      if (!tagged && !createdBySepidar) continue;
      if (createdBySepidar && !survivingPosIds.has(String(t.id))) {
        posDeletes.push(String(t.id));
        counts.posTerminalsDeleted++;
      } else if (tagged) {
        posUpserts.push({ id: String(t.id), data: stripSepidarTags(t) });
        counts.posTerminalsUnlinked++;
      }
    }
    if (posDeletes.length > 0 || posUpserts.length > 0) {
      recordPatches.posTerminals = {
        deletes: posDeletes.length > 0 ? posDeletes : undefined,
        upserts: posUpserts.length > 0 ? posUpserts : undefined,
      };
    }

    if (counts.protectedProductsSkipped > 0) {
      warnings.push(
        `${counts.protectedProductsSkipped} محصول ساخته‌شده از سپیدار به‌دلیل اتصال به فرمولاسیون یا سفارش‌های فعال حذف نمی‌شود و صرفاً ارتباط سپیدار آن پاک می‌گردد.`
      );
    }
  }

  // 8) Accounting Draft Vouchers & External Post Links (NEVER deletes finalized/locked vouchers)
  const accountingDraftVoucherIds: string[] = [];
  const accountingLinkIdsToDelete: string[] = [];
  if (options.purgeAccountingDrafts && hasAccJournalVouchers) {
    const voucherRows = await pool.query<{ id: string; status: string }>(
      `SELECT DISTINCT jv.id, jv.status
       FROM acc_journal_vouchers jv
       LEFT JOIN acc_external_post_links pl
         ON pl.branch_id = jv.branch_id
        AND pl.period_id = jv.period_id
        AND pl.journal_voucher_id = jv.id
        AND pl.source_system = 'sepidar'
       WHERE jv.branch_id = $1
         AND jv.period_id = $2
         AND (jv.external_source = 'sepidar' OR pl.id IS NOT NULL)`,
      [branchId, options.periodId]
    );
    const lockedIds = new Set<string>();
    for (const row of voucherRows.rows) {
      if (row.status === 'draft' || row.status === 'rejected') {
        accountingDraftVoucherIds.push(String(row.id));
      } else {
        lockedIds.add(String(row.id));
      }
    }
    counts.accountingDraftVouchers = accountingDraftVoucherIds.length;
    counts.accountingLockedVouchersSkipped = lockedIds.size;

    if (hasAccExternalPostLinks) {
      const linkRows = await pool.query<{ id: string; journal_voucher_id: string | null }>(
        `SELECT id, journal_voucher_id
         FROM acc_external_post_links
         WHERE branch_id = $1 AND period_id = $2 AND source_system = 'sepidar'`,
        [branchId, options.periodId]
      );
      for (const lr of linkRows.rows) {
        const vid = lr.journal_voucher_id ? String(lr.journal_voucher_id) : '';
        if (!vid || !lockedIds.has(vid)) {
          accountingLinkIdsToDelete.push(String(lr.id));
        }
      }
      counts.accountingPostLinks = accountingLinkIdsToDelete.length;
    }

    if (counts.accountingLockedVouchersSkipped > 0) {
      warnings.push(
        `${counts.accountingLockedVouchersSkipped} سند حسابداری قطعی/تأییدشده سپیدار در این دوره برای حفظ یکپارچگی دفاتر دست‌نخورده باقی می‌ماند.`
      );
    }
  }

  // 9) Staging & Sync Checkpoints (optional)
  if (options.purgeStagingAndCheckpoints) {
    if (hasStagingRecords) {
      const r = options.purgeMasterData
        ? await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM sepidar_staging_records WHERE branch_id = $1`,
            [branchId]
          )
        : await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM sepidar_staging_records WHERE branch_id = $1 AND entity_group = 'document'`,
            [branchId]
          );
      counts.stagingRecordsDeleted = Number(r.rows[0]?.cnt || 0);
    }
    if (hasSyncCheckpoints) {
      const r = options.purgeMasterData
        ? await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM sepidar_sync_checkpoints WHERE branch_id = $1`,
            [branchId]
          )
        : await pool.query<{ cnt: string }>(
            `SELECT COUNT(*)::text AS cnt FROM sepidar_sync_checkpoints WHERE branch_id = $1 AND entity_type = ANY($2::text[])`,
            [branchId, SEPIDAR_DOCUMENT_ENTITY_TYPES]
          );
      counts.syncCheckpointsDeleted = Number(r.rows[0]?.cnt || 0);
    }
  }

  // 10) Optional document sequence counters reset for target period
  const seqTypesToReset = resolveSeqTypesToReset(options);
  if (options.resetDocSequences && hasErpDocSequences && seqTypesToReset.length > 0) {
    const seqRes = await pool.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt
       FROM erp_doc_sequences
       WHERE branch_id = $1 AND period_id = $2 AND seq_type = ANY($3::text[]) AND last_value > 0`,
      [branchId, options.periodId, seqTypesToReset]
    );
    counts.docSequencesReset = Number(seqRes.rows[0]?.cnt || 0);
  }

  counts.totalOperationalDeleted =
    counts.posInvoices +
    counts.salesTransactions +
    counts.productSales +
    counts.purchaseInvoices +
    counts.treasuryReceipts +
    counts.treasuryPayments +
    counts.counterpartySettlements;

  counts.totalMastersDeleted =
    counts.productsDeleted +
    counts.customersDeleted +
    counts.suppliersDeleted +
    counts.bankAccountsDeleted +
    counts.cashDrawersDeleted +
    counts.posTerminalsDeleted;

  counts.totalMastersUnlinked =
    counts.productsUnlinked +
    counts.customersUnlinked +
    counts.suppliersUnlinked +
    counts.bankAccountsUnlinked +
    counts.cashDrawersUnlinked +
    counts.posTerminalsUnlinked;

  return {
    branchId,
    periodId: options.periodId,
    periodName,
    periodYearHint,
    options,
    counts,
    warnings,
    versions: loaded.versions || {},
    recordPatches,
    accountingDraftVoucherIds,
    accountingLinkIdsToDelete,
    sqlTablesPresent: {
      posInvoices: hasPosInvoices,
      importedDocs: hasImportedDocs,
      transferHistory: hasTransferHistory,
      stagingRecords: hasStagingRecords,
      syncCheckpoints: hasSyncCheckpoints,
      accJournalVouchers: hasAccJournalVouchers,
      accExternalPostLinks: hasAccExternalPostLinks,
      erpDocSequences: hasErpDocSequences,
    },
    seqTypesToReset,
  };
}

function hasAnyPurgeTarget(c: SepidarPeriodPurgeCounts): boolean {
  return (
    c.totalOperationalDeleted > 0 ||
    c.totalMastersDeleted > 0 ||
    c.totalMastersUnlinked > 0 ||
    c.importedDocuments > 0 ||
    c.transferHistory > 0 ||
    c.stagingResetToPending > 0 ||
    c.accountingDraftVouchers > 0 ||
    c.accountingPostLinks > 0 ||
    c.stagingRecordsDeleted > 0 ||
    c.syncCheckpointsDeleted > 0 ||
    (c.docSequencesReset || 0) > 0
  );
}

export async function previewSepidarPeriodPurge(params: {
  branchId: string;
  options: Partial<SepidarPeriodPurgeOptions>;
  actor: PgUserPublic;
}): Promise<SepidarPeriodPurgePreview> {
  const plan = await buildSepidarPeriodPurgePlan(params.branchId, params.options, params.actor);
  return {
    branchId: plan.branchId,
    periodId: plan.periodId,
    periodName: plan.periodName,
    options: plan.options,
    counts: plan.counts,
    warnings: plan.warnings,
    hasAnyTarget: hasAnyPurgeTarget(plan.counts),
  };
}

export async function executeSepidarPeriodPurge(params: {
  branchId: string;
  options: Partial<SepidarPeriodPurgeOptions>;
  confirmPurge: boolean;
  confirmPhrase?: string;
  actor: PgUserPublic;
  ipAddress?: string;
}): Promise<SepidarPeriodPurgeResult> {
  if (!params.confirmPurge) {
    throw new Error('تأیید صریح پاک‌سازی سراسری الزامی است.');
  }

  const branchId = normalizeCleanString(params.branchId) || DEFAULT_BRANCH_ID;
  const runningJob = await getSepidarAutoSyncJobStatus(branchId);
  if (runningJob?.status === 'running') {
    throw new Error(
      'همگام‌سازی خودکار صندوق سپیدار در حال اجراست. لطفاً تا پایان آن صبر کنید و سپس پاک‌سازی را انجام دهید.'
    );
  }

  const plan = await buildSepidarPeriodPurgePlan(branchId, params.options, params.actor);
  const pool = await getPgPoolAsync(branchId);
  if (!pool) {
    throw new Error('پایگاه داده PostgreSQL شعبه در دسترس نیست.');
  }

  // 1) Execute SQL deletes/resets atomically inside a transaction
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (plan.options.purgeSalesInvoices && plan.sqlTablesPresent.posInvoices) {
      const delRes = await client.query(
        `DELETE FROM pos_invoices
         WHERE branch_id = $1 AND period_id = $2 AND source_system = 'sepidar'`,
        [branchId, plan.periodId]
      );
      plan.counts.posInvoices = delRes.rowCount || 0;
    }

    if (plan.options.purgeImportedArchive) {
      if (plan.sqlTablesPresent.importedDocs) {
        const delImp = await client.query(
          `DELETE FROM sepidar_imported_documents
           WHERE branch_id = $1
             AND (
               resolved_refs_json->>'periodId' = $2
               OR ($3::text IS NOT NULL AND jalali_year_month LIKE ($3::text || '-%'))
               OR (resolved_refs_json->>'periodId' IS NULL AND $3::text IS NULL)
             )`,
          [branchId, plan.periodId, plan.periodYearHint]
        );
        plan.counts.importedDocuments = delImp.rowCount || 0;
      }
      if (plan.sqlTablesPresent.transferHistory) {
        const delHist = await client.query(
          `DELETE FROM sepidar_transfer_history
           WHERE branch_id = $1 AND transfer_scope = 'document'`,
          [branchId]
        );
        plan.counts.transferHistory = delHist.rowCount || 0;
      }
      if (plan.sqlTablesPresent.stagingRecords && !plan.options.purgeStagingAndCheckpoints) {
        const resetDocs = await client.query(
          `UPDATE sepidar_staging_records
           SET match_status = 'new',
               erp_record_id = NULL,
               erp_entity_type = NULL,
               transferred_at = NULL,
               transferred_by = NULL,
               transfer_result = NULL,
               updated_at = NOW()
           WHERE branch_id = $1
             AND entity_group = 'document'
             AND (
               transferred_at IS NOT NULL
               OR match_status IN ('transferred', 'approved')
               OR erp_record_id IS NOT NULL
             )
             AND ($2::text IS NULL OR jalali_year_month IS NULL OR jalali_year_month LIKE ($2::text || '-%'))`,
          [branchId, plan.periodYearHint]
        );
        plan.counts.stagingResetToPending = resetDocs.rowCount || 0;
      }
    }

    if (
      plan.options.purgeMasterData &&
      plan.sqlTablesPresent.stagingRecords &&
      !plan.options.purgeStagingAndCheckpoints
    ) {
      await client.query(
        `UPDATE sepidar_staging_records
         SET match_status = 'new',
             erp_record_id = NULL,
             erp_entity_type = NULL,
             approved_at = NULL,
             approved_by = NULL,
             transferred_at = NULL,
             transferred_by = NULL,
             transfer_result = NULL,
             updated_at = NOW()
         WHERE branch_id = $1 AND entity_group = 'master'`,
        [branchId]
      );
    }

    if (plan.options.purgeAccountingDrafts && plan.sqlTablesPresent.accJournalVouchers) {
      if (plan.accountingLinkIdsToDelete.length > 0 && plan.sqlTablesPresent.accExternalPostLinks) {
        const delLinks = await client.query(
          `DELETE FROM acc_external_post_links
           WHERE branch_id = $1 AND period_id = $2 AND id = ANY($3::text[])`,
          [branchId, plan.periodId, plan.accountingLinkIdsToDelete]
        );
        plan.counts.accountingPostLinks = delLinks.rowCount || 0;
      }
      if (plan.accountingDraftVoucherIds.length > 0) {
        await client.query(
          `DELETE FROM acc_journal_lines WHERE voucher_id = ANY($1::text[])`,
          [plan.accountingDraftVoucherIds]
        );
        const delVouchers = await client.query(
          `DELETE FROM acc_journal_vouchers
           WHERE branch_id = $1
             AND period_id = $2
             AND status IN ('draft', 'rejected')
             AND id = ANY($3::text[])`,
          [branchId, plan.periodId, plan.accountingDraftVoucherIds]
        );
        plan.counts.accountingDraftVouchers = delVouchers.rowCount || 0;
      }
    }

    if (plan.options.purgeStagingAndCheckpoints) {
      if (plan.sqlTablesPresent.stagingRecords) {
        const delStg = plan.options.purgeMasterData
          ? await client.query(`DELETE FROM sepidar_staging_records WHERE branch_id = $1`, [branchId])
          : await client.query(
              `DELETE FROM sepidar_staging_records WHERE branch_id = $1 AND entity_group = 'document'`,
              [branchId]
            );
        plan.counts.stagingRecordsDeleted = delStg.rowCount || 0;
      }
      if (plan.sqlTablesPresent.syncCheckpoints) {
        const delCp = plan.options.purgeMasterData
          ? await client.query(`DELETE FROM sepidar_sync_checkpoints WHERE branch_id = $1`, [branchId])
          : await client.query(
              `DELETE FROM sepidar_sync_checkpoints WHERE branch_id = $1 AND entity_type = ANY($2::text[])`,
              [branchId, SEPIDAR_DOCUMENT_ENTITY_TYPES]
            );
        plan.counts.syncCheckpointsDeleted = delCp.rowCount || 0;
      }
    }

    if (plan.options.resetDocSequences && plan.sqlTablesPresent.erpDocSequences && plan.seqTypesToReset.length > 0) {
      const resetSeqRes = await client.query(
        `UPDATE erp_doc_sequences
         SET last_value = 0, updated_at = NOW()
         WHERE branch_id = $1 AND period_id = $2 AND seq_type = ANY($3::text[]) AND last_value > 0`,
        [branchId, plan.periodId, plan.seqTypesToReset]
      );
      plan.counts.docSequencesReset = resetSeqRes.rowCount || 0;
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // 2) Apply ERP collection record patches (deletes + master tag unlinks) & broadcast realtime update
  const touchedCollections: string[] = [];
  const patchKeys = Object.keys(plan.recordPatches);
  if (patchKeys.length > 0) {
    const baseVersions: Record<string, number> = {};
    for (const k of patchKeys) {
      baseVersions[k] = Number(plan.versions[k] || 0);
    }
    const syncRes = await syncCollectionsDeltaToPg(
      params.actor,
      {},
      baseVersions,
      params.ipAddress,
      plan.recordPatches,
      branchId
    );
    if (!syncRes.ok) {
      throw new Error(syncRes.error || 'خطا در اعمال پاک‌سازی روی کالکشن‌های ERP');
    }
    touchedCollections.push(...patchKeys);
    broadcastBranchUpdate(branchId, {
      type: 'db_update',
      keys: patchKeys,
      versions: syncRes.versions || {},
      actorUsername: params.actor.username || 'system',
    });
  }

  // Recompute summary totals with actual deleted counts
  plan.counts.totalOperationalDeleted =
    plan.counts.posInvoices +
    plan.counts.salesTransactions +
    plan.counts.productSales +
    plan.counts.purchaseInvoices +
    plan.counts.treasuryReceipts +
    plan.counts.treasuryPayments +
    plan.counts.counterpartySettlements;

  const executedAt = new Date().toISOString();

  await writeSepidarAuditLog({
    branchId,
    agentId: null,
    actorUserId: params.actor.id,
    actorUsername: params.actor.username,
    action: 'sepidar_period_purge_executed',
    entityType: 'period_purge',
    targetId: plan.periodId,
    details: {
      branchId,
      periodId: plan.periodId,
      periodName: plan.periodName,
      options: plan.options,
      counts: plan.counts,
      touchedCollections,
    },
    ipAddress: params.ipAddress,
  });

  const parts: string[] = [];
  if (plan.counts.totalOperationalDeleted > 0) {
    parts.push(`${plan.counts.totalOperationalDeleted} سند عملیاتی`);
  }
  if (plan.counts.totalMastersDeleted > 0) {
    parts.push(`${plan.counts.totalMastersDeleted} رکورد پایه`);
  }
  if (plan.counts.totalMastersUnlinked > 0) {
    parts.push(`${plan.counts.totalMastersUnlinked} رکورد پایه (فقط حذف ارتباط سپیدار)`);
  }
  if (plan.counts.accountingDraftVouchers > 0) {
    parts.push(`${plan.counts.accountingDraftVouchers} سند حسابداری پیش‌نویس`);
  }
  if (plan.counts.stagingResetToPending > 0) {
    parts.push(`${plan.counts.stagingResetToPending} رکورد Staging آماده همگام‌سازی مجدد`);
  }
  if (plan.counts.stagingRecordsDeleted > 0) {
    parts.push(`${plan.counts.stagingRecordsDeleted} رکورد Staging حذف‌شده`);
  }
  if ((plan.counts.docSequencesReset || 0) > 0) {
    parts.push(`${plan.counts.docSequencesReset} شمارنده اسناد دوره بازنشانی شد`);
  }

  const message =
    parts.length > 0
      ? `پاک‌سازی سراسری اطلاعات سپیدار در دوره «${plan.periodName}» با موفقیت انجام شد (${parts.join(' · ')}).`
      : `هیچ رکوردی از سپیدار در دوره «${plan.periodName}» مطابق بخش‌های انتخاب‌شده یافت نشد.`;

  return {
    branchId,
    periodId: plan.periodId,
    periodName: plan.periodName,
    options: plan.options,
    counts: plan.counts,
    warnings: plan.warnings,
    hasAnyTarget: hasAnyPurgeTarget(plan.counts),
    executedAt,
    touchedCollections,
    message,
  };
}
