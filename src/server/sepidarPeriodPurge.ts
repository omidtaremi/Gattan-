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
import { computeMonthlyProductSalesFromPosInvoices } from './erpOperationsRepo.ts';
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

interface SequenceResetTarget {
  seqType: string;
  periodKey: string;
  currentLastValue: number;
  targetLastValue: number;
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
  sqlSalesTxDeleteCount: number;
  shouldRecomputeProductSales: boolean;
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
    appCollectionRecords: boolean;
    erpPurchaseInvoices: boolean;
  };
  seqResetTargets: SequenceResetTarget[];
}

function toEnDigitsStr(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

/**
 * Extracts the trailing numeric sequence from a formatted ERP document number
 * (e.g., "POS-1405-0042" -> 42, "RCV-17" -> 17, "0009" -> 9).
 */
function extractTrailingSeqNumber(docNo: unknown): number {
  const s = toEnDigitsStr(docNo).trim();
  if (!s) return 0;
  const m = s.match(/(\d+)$/);
  if (!m) return 0;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n < 10_000_000_000 ? Math.floor(n) : 0;
}

const SEPIDAR_POS_INVOICE_SQL_COND = `(
  source_system = 'sepidar'
  OR source_label = 'سپیدار'
  OR source_key LIKE 'sepidar%'
  OR id LIKE 'sep-%'
)`;

const SEPIDAR_SALES_TX_RECORD_SQL_COND = `(
  data->>'sourceSystem' = 'sepidar'
  OR data->>'sourceLabel' = 'سپیدار'
  OR COALESCE(data->>'sepidarSourceId', '') <> ''
  OR record_id LIKE 'sep-stx-%'
)`;

function resolveSeqTypesToReset(options: SepidarPeriodPurgeOptions): string[] {
  if (!options.resetDocSequences) return [];
  const types: string[] = [];
  if (options.purgeSalesInvoices) {
    types.push('doc_sale_invoice', 'pos_invoice', 'pos_sales_return');
  }
  if (options.purgePurchaseInvoices) {
    types.push('doc_purchase_invoice', 'purchase_invoice');
  }
  if (options.purgeTreasuryReceipts) {
    types.push('doc_treasury_receipt', 'treasury_receipt');
  }
  if (options.purgeTreasuryPayments) {
    types.push('doc_treasury_payment', 'treasury_payment');
  }
  if (options.purgeSettlements) {
    types.push('doc_treasury_settlement', 'treasury_settlement');
  }
  if (options.purgeMasterData) {
    types.push(
      'doc_customer_profile',
      'customer_profile',
      'doc_supplier_profile',
      'supplier_profile',
      'doc_treasury_cash_drawer',
      'treasury_cash_drawer'
    );
  }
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

  // NEVER load `salesTransactions` into Node RAM (can be 100k–350k+ rows and OOM 1 GB VPS).
  // It is counted and purged directly via PostgreSQL SQL on `app_collection_records`.
  const collectionsToLoad = [
    'periods',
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
    hasAppCollectionRecords,
    hasErpPurchaseInvoices,
  ] = await Promise.all([
    tableExists(pool, 'pos_invoices'),
    tableExists(pool, 'sepidar_imported_documents'),
    tableExists(pool, 'sepidar_transfer_history'),
    tableExists(pool, 'sepidar_staging_records'),
    tableExists(pool, 'sepidar_sync_checkpoints'),
    tableExists(pool, 'acc_journal_vouchers'),
    tableExists(pool, 'acc_external_post_links'),
    tableExists(pool, 'erp_doc_sequences'),
    tableExists(pool, 'app_collection_records'),
    tableExists(pool, 'erp_purchase_invoices'),
  ]);

  // Helper lists for small/medium operational collections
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

  const deletedPurchaseIds = new Set<string>();
  const deletedReceiptIds = new Set<string>();
  const deletedPaymentIds = new Set<string>();
  const deletedSettlementIds = new Set<string>();
  let sqlSalesTxDeleteCount = 0;
  let shouldRecomputeProductSales = false;

  // 1) Sales invoices (SQL pos_invoices + SQL salesTransactions + productSales)
  if (options.purgeSalesInvoices) {
    if (hasPosInvoices) {
      const r = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM pos_invoices
         WHERE branch_id = $1 AND period_id = $2 AND ${SEPIDAR_POS_INVOICE_SQL_COND}`,
        [branchId, options.periodId]
      );
      counts.posInvoices = Number(r.rows[0]?.cnt || 0);
      if (counts.posInvoices > 0) {
        shouldRecomputeProductSales = true;
      }
    }

    if (hasAppCollectionRecords) {
      const stxCountRes = await pool.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt
         FROM app_collection_records
         WHERE collection_key = 'salesTransactions'
           AND COALESCE(data->>'periodId', '') = $1
           AND ${SEPIDAR_SALES_TX_RECORD_SQL_COND}`,
        [options.periodId]
      );
      sqlSalesTxDeleteCount = Number(stxCountRes.rows[0]?.cnt || 0);
      counts.salesTransactions = sqlSalesTxDeleteCount;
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
    if (
      productSalesList.some(
        (ps) =>
          String(ps?.periodId || '') === options.periodId &&
          String((ps as any)?.sourceLabel || '').includes('سپیدار')
      )
    ) {
      shouldRecomputeProductSales = true;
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
             OR (
               $3::text IS NOT NULL
               AND (jalali_year_month LIKE ($3::text || '-%') OR jalali_year_month LIKE ($3::text || '/%'))
             )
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
           AND (
             $2::text IS NULL
             OR jalali_year_month IS NULL
             OR jalali_year_month LIKE ($2::text || '-%')
             OR jalali_year_month LIKE ($2::text || '/%')
           )`,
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
    if (hasAppCollectionRecords) {
      const survivingRefsRes = await pool.query<{ product_id: string | null; product_code: string | null }>(
        `SELECT DISTINCT
           NULLIF(TRIM(COALESCE(data->>'productId', '')), '') AS product_id,
           NULLIF(TRIM(COALESCE(data->>'productCode', '')), '') AS product_code
         FROM app_collection_records
         WHERE collection_key = 'salesTransactions'
           AND COALESCE(data->>'periodId', '') = $1
           AND NOT ${SEPIDAR_SALES_TX_RECORD_SQL_COND}`,
        [options.periodId]
      );
      for (const row of survivingRefsRes.rows) {
        if (row.product_id) protectedProductRefs.add(String(row.product_id).trim());
        if (row.product_code) protectedProductRefs.add(String(row.product_code).trim());
      }
    }
    if (hasPosInvoices) {
      const invLineRefsRes = await pool.query<{ product_id: string | null; product_code: string | null }>(
        `SELECT DISTINCT
           NULLIF(TRIM(COALESCE(elem->>'productId', '')), '') AS product_id,
           NULLIF(TRIM(COALESCE(elem->>'productCode', '')), '') AS product_code
         FROM pos_invoices p,
              LATERAL jsonb_array_elements(COALESCE(p.lines_json, '[]'::jsonb)) AS elem
         WHERE p.branch_id = $1
           AND p.period_id = $2
           AND NOT ${SEPIDAR_POS_INVOICE_SQL_COND}`,
        [branchId, options.periodId]
      );
      for (const row of invLineRefsRes.rows) {
        if (row.product_id) protectedProductRefs.add(String(row.product_id).trim());
        if (row.product_code) protectedProductRefs.add(String(row.product_code).trim());
      }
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
    if (hasPosInvoices) {
      const invCustRes = await pool.query<{ customer_id: string }>(
        `SELECT DISTINCT customer_id
         FROM pos_invoices
         WHERE branch_id = $1
           AND period_id = $2
           AND customer_id IS NOT NULL
           AND customer_id <> ''
           AND NOT ${SEPIDAR_POS_INVOICE_SQL_COND}`,
        [branchId, options.periodId]
      );
      for (const row of invCustRes.rows) {
        survivingCustomerIds.add(String(row.customer_id));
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
         AND (jv.source_system = 'sepidar' OR pl.id IS NOT NULL)`,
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

  // 10) Safe document sequence counters rewind for target period:
  //     NEVER alters document numbers of surviving non-Sepidar ERP records!
  //     Rewinds each selected counter ONLY down to the highest numeric sequence still present
  //     among surviving non-Sepidar documents (0 only if zero non-Sepidar docs remain).
  const seqTypesToReset = resolveSeqTypesToReset(options);
  const seqResetTargets: SequenceResetTarget[] = [];
  if (options.resetDocSequences && hasErpDocSequences && seqTypesToReset.length > 0) {
    const existingSeqRes = await pool.query<{ period_id: string; seq_type: string; last_value: string }>(
      `SELECT period_id, seq_type, last_value::text AS last_value
       FROM erp_doc_sequences
       WHERE branch_id = $1
         AND period_id IN ($2, '__global__')
         AND seq_type = ANY($3::text[])
         AND last_value > 0`,
      [branchId, options.periodId, seqTypesToReset]
    );

    // Precompute max surviving non-Sepidar sequence numbers per document category
    let maxSurvivingSaleSeq: number | null = null;
    const getMaxSurvivingSaleSeq = async (): Promise<number> => {
      if (maxSurvivingSaleSeq !== null) return maxSurvivingSaleSeq;
      let mx = 0;
      if (hasPosInvoices) {
        const res = await pool.query<{ invoice_no: string | null }>(
          `SELECT invoice_no
           FROM pos_invoices
           WHERE branch_id = $1
             AND period_id = $2
             AND NOT ${SEPIDAR_POS_INVOICE_SQL_COND}`,
          [branchId, options.periodId]
        );
        for (const row of res.rows) {
          mx = Math.max(mx, extractTrailingSeqNumber(row.invoice_no));
        }
      }
      maxSurvivingSaleSeq = mx;
      return mx;
    };

    let maxSurvivingPurchaseSeq: number | null = null;
    const getMaxSurvivingPurchaseSeq = async (): Promise<number> => {
      if (maxSurvivingPurchaseSeq !== null) return maxSurvivingPurchaseSeq;
      let mx = 0;
      for (const p of purchaseList) {
        if (String(p?.periodId || '') !== options.periodId) continue;
        if (deletedPurchaseIds.has(String(p.id))) continue;
        mx = Math.max(mx, extractTrailingSeqNumber(p.invoiceNumber || (p as any).docNo));
      }
      if (hasErpPurchaseInvoices) {
        const res = await pool.query<{ doc_no: string | null }>(
          `SELECT doc_no
           FROM erp_purchase_invoices
           WHERE branch_id = $1 AND period_id = $2`,
          [branchId, options.periodId]
        );
        for (const row of res.rows) {
          mx = Math.max(mx, extractTrailingSeqNumber(row.doc_no));
        }
      }
      maxSurvivingPurchaseSeq = mx;
      return mx;
    };

    const maxSurvivingReceiptSeq = receiptList.reduce((mx, r) => {
      if (String(r?.periodId || '') !== options.periodId || deletedReceiptIds.has(String(r.id))) return mx;
      return Math.max(mx, extractTrailingSeqNumber(r.receiptNo || (r as any).docNo));
    }, 0);

    const maxSurvivingPaymentSeq = paymentList.reduce((mx, p) => {
      if (String(p?.periodId || '') !== options.periodId || deletedPaymentIds.has(String(p.id))) return mx;
      return Math.max(mx, extractTrailingSeqNumber(p.paymentNo || (p as any).docNo));
    }, 0);

    const maxSurvivingSettlementSeq = settlementList.reduce((mx, s) => {
      if (String(s?.periodId || '') !== options.periodId || deletedSettlementIds.has(String(s.id))) return mx;
      return Math.max(mx, extractTrailingSeqNumber(s.settlementNo || (s as any).docNo));
    }, 0);

    const customersAll: Customer[] = Array.isArray(loaded.collections.customers)
      ? (loaded.collections.customers as Customer[])
      : [];
    const suppliersAll: Supplier[] = Array.isArray(loaded.collections.suppliers)
      ? (loaded.collections.suppliers as Supplier[])
      : [];
    const cashDrawersAll: CashDrawer[] = Array.isArray(loaded.collections.cashDrawers)
      ? (loaded.collections.cashDrawers as CashDrawer[])
      : [];
    const deletedCustSet = new Set(recordPatches.customers?.deletes || []);
    const deletedSupSet = new Set(recordPatches.suppliers?.deletes || []);
    const deletedDrawerSet = new Set(recordPatches.cashDrawers?.deletes || []);

    let hasPreservedErpFloor = false;

    for (const row of existingSeqRes.rows) {
      const seqType = String(row.seq_type);
      const periodKey = String(row.period_id);
      const currentLastValue = Number(row.last_value || 0);
      if (currentLastValue <= 0) continue;

      const isMasterSeq =
        seqType === 'doc_customer_profile' ||
        seqType === 'customer_profile' ||
        seqType === 'doc_supplier_profile' ||
        seqType === 'supplier_profile' ||
        seqType === 'doc_treasury_cash_drawer' ||
        seqType === 'treasury_cash_drawer';

      // Period-scoped operational counters must ONLY touch `options.periodId`, never `__global__`
      if (!isMasterSeq && periodKey !== options.periodId) continue;

      let maxSurviving = 0;
      if (seqType === 'doc_sale_invoice' || seqType === 'pos_invoice' || seqType === 'pos_sales_return') {
        maxSurviving = await getMaxSurvivingSaleSeq();
      } else if (seqType === 'doc_purchase_invoice' || seqType === 'purchase_invoice') {
        maxSurviving = await getMaxSurvivingPurchaseSeq();
      } else if (seqType === 'doc_treasury_receipt' || seqType === 'treasury_receipt') {
        maxSurviving = maxSurvivingReceiptSeq;
      } else if (seqType === 'doc_treasury_payment' || seqType === 'treasury_payment') {
        maxSurviving = maxSurvivingPaymentSeq;
      } else if (seqType === 'doc_treasury_settlement' || seqType === 'treasury_settlement') {
        maxSurviving = maxSurvivingSettlementSeq;
      } else if (seqType === 'doc_customer_profile' || seqType === 'customer_profile') {
        maxSurviving = customersAll.reduce((mx, c) => {
          if (deletedCustSet.has(String(c.id))) return mx;
          if (periodKey !== '__global__' && String(c?.periodId || '') !== periodKey) return mx;
          return Math.max(mx, extractTrailingSeqNumber(c.code));
        }, 0);
      } else if (seqType === 'doc_supplier_profile' || seqType === 'supplier_profile') {
        maxSurviving = suppliersAll.reduce((mx, s) => {
          if (deletedSupSet.has(String(s.id))) return mx;
          if (periodKey !== '__global__' && String(s?.periodId || '') !== periodKey) return mx;
          return Math.max(mx, extractTrailingSeqNumber(s.code));
        }, 0);
      } else if (seqType === 'doc_treasury_cash_drawer' || seqType === 'treasury_cash_drawer') {
        maxSurviving = cashDrawersAll.reduce((mx, d) => {
          if (deletedDrawerSet.has(String(d.id))) return mx;
          if (periodKey !== '__global__' && d?.periodId && String(d.periodId) !== periodKey) return mx;
          return Math.max(mx, extractTrailingSeqNumber(d.code));
        }, 0);
      }

      if (maxSurviving > 0) {
        hasPreservedErpFloor = true;
      }
      if (currentLastValue > maxSurviving) {
        seqResetTargets.push({
          seqType,
          periodKey,
          currentLastValue,
          targetLastValue: maxSurviving,
        });
      }
    }

    counts.docSequencesReset = seqResetTargets.length;
    if (hasPreservedErpFloor) {
      warnings.push(
        'شماره اسناد ثبت‌شده از طریق ERP و سایر بخش‌ها به‌هیچ‌وجه تغییر نمی‌کند؛ شمارنده اسناد فقط تا آخرین شماره سند غیرسپیدار باقی‌مانده در دوره بازگردانده می‌شود تا هیچ تداخل شماره‌گذاری ایجاد نشود.'
      );
    }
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
    sqlSalesTxDeleteCount,
    shouldRecomputeProductSales,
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
      appCollectionRecords: hasAppCollectionRecords,
      erpPurchaseInvoices: hasErpPurchaseInvoices,
    },
    seqResetTargets,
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
  let salesTxNewVersion: number | null = null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    if (plan.options.purgeSalesInvoices && plan.sqlTablesPresent.posInvoices) {
      const delRes = await client.query(
        `DELETE FROM pos_invoices
         WHERE branch_id = $1 AND period_id = $2 AND ${SEPIDAR_POS_INVOICE_SQL_COND}`,
        [branchId, plan.periodId]
      );
      plan.counts.posInvoices = delRes.rowCount || 0;
    }

    // Constant-memory SQL purge of Sepidar `salesTransactions` rows in `app_collection_records`
    if (
      plan.options.purgeSalesInvoices &&
      plan.sqlTablesPresent.appCollectionRecords &&
      plan.sqlSalesTxDeleteCount > 0
    ) {
      const delStxRes = await client.query(
        `DELETE FROM app_collection_records
         WHERE collection_key = 'salesTransactions'
           AND COALESCE(data->>'periodId', '') = $1
           AND ${SEPIDAR_SALES_TX_RECORD_SQL_COND}`,
        [plan.periodId]
      );
      plan.counts.salesTransactions = delStxRes.rowCount || 0;
      if ((delStxRes.rowCount || 0) > 0) {
        const remCountRes = await client.query<{ cnt: string }>(
          `SELECT COUNT(*)::text AS cnt
           FROM app_collection_records
           WHERE collection_key = 'salesTransactions'`
        );
        const remCount = Number(remCountRes.rows[0]?.cnt || 0);
        const verRes = await client.query<{ version: string }>(
          `UPDATE app_collections
           SET item_count = $1,
               version = version + 1,
               updated_by = $2,
               updated_at = NOW()
           WHERE collection_key = 'salesTransactions'
           RETURNING version::text AS version`,
          [remCount, params.actor.username || 'system']
        );
        if (verRes.rows[0]?.version) {
          salesTxNewVersion = Number(verRes.rows[0].version);
          await client.query(
            `UPDATE app_collections
             SET data = $1::jsonb
             WHERE collection_key = 'salesTransactions'`,
            [JSON.stringify({ __recordStore: true, fullResetVersion: salesTxNewVersion })]
          );
        }
      }
    }

    if (plan.options.purgeImportedArchive) {
      if (plan.sqlTablesPresent.importedDocs) {
        const delImp = await client.query(
          `DELETE FROM sepidar_imported_documents
           WHERE branch_id = $1
             AND (
               resolved_refs_json->>'periodId' = $2
               OR (
                 $3::text IS NOT NULL
                 AND (jalali_year_month LIKE ($3::text || '-%') OR jalali_year_month LIKE ($3::text || '/%'))
               )
               OR (resolved_refs_json->>'periodId' IS NULL AND $3::text IS NULL)
             )`,
          [branchId, plan.periodId, plan.periodYearHint]
        );
        plan.counts.importedDocuments = delImp.rowCount || 0;
      }
      if (plan.sqlTablesPresent.transferHistory) {
        await client.query('SAVEPOINT sp_del_trf_hist');
        let delHistCount = 0;
        try {
          const delHist = await client.query(
            `DELETE FROM sepidar_transfer_history
             WHERE branch_id = $1
               AND transfer_scope = 'document'
               AND (
                 COALESCE(payload->>'periodId', '') = $2
                 OR (
                   $3::text IS NOT NULL
                   AND (
                     COALESCE(payload->>'jalaliYearMonth', '') LIKE ($3::text || '-%')
                     OR COALESCE(payload->>'jalaliYearMonth', '') LIKE ($3::text || '/%')
                   )
                 )
               )`,
            [branchId, plan.periodId, plan.periodYearHint]
          );
          delHistCount = delHist.rowCount || 0;
          await client.query('RELEASE SAVEPOINT sp_del_trf_hist');
        } catch (err: any) {
          await client.query('ROLLBACK TO SAVEPOINT sp_del_trf_hist');
          await client.query('RELEASE SAVEPOINT sp_del_trf_hist');
          if (err?.code !== '42703') throw err;
          // Schema fallback when transfer_history lacks payload JSONB: filter by details/created_at year hint only
          const delHistFallback = await client.query(
            `DELETE FROM sepidar_transfer_history
             WHERE branch_id = $1
               AND transfer_scope = 'document'
               AND (
                 source_id = ANY($2::text[])
               )`,
            [branchId, plan.accountingDraftVoucherIds]
          );
          delHistCount = delHistFallback.rowCount || 0;
        }
        plan.counts.transferHistory = delHistCount;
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
             AND (
               $2::text IS NULL
               OR jalali_year_month IS NULL
               OR jalali_year_month LIKE ($2::text || '-%')
               OR jalali_year_month LIKE ($2::text || '/%')
             )`,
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

    // Safe non-destructive rewind of sequence counters:
    // Sets last_value = targetLastValue (max surviving non-Sepidar sequence number; 0 if none)
    // and NEVER alters any surviving ERP / non-Sepidar record document numbers.
    if (plan.options.resetDocSequences && plan.sqlTablesPresent.erpDocSequences && plan.seqResetTargets.length > 0) {
      let updatedSeqCount = 0;
      for (const target of plan.seqResetTargets) {
        const res = await client.query(
          `UPDATE erp_doc_sequences
           SET last_value = $4::bigint, updated_at = NOW()
           WHERE branch_id = $1
             AND period_id = $2
             AND seq_type = $3
             AND last_value > $4::bigint`,
          [branchId, target.periodKey, target.seqType, target.targetLastValue]
        );
        updatedSeqCount += res.rowCount || 0;
      }
      plan.counts.docSequencesReset = updatedSeqCount;
    }

    // 2) Apply ERP collection record patches atomically inside the same PG transaction
    const patchKeysPre = Object.keys(plan.recordPatches);
    var purgePatchVersions: Record<string, number> = {};
    if (patchKeysPre.length > 0) {
      const baseVersions: Record<string, number> = {};
      for (const k of patchKeysPre) {
        baseVersions[k] = Number(plan.versions[k] || 0);
      }
      const syncRes = await syncCollectionsDeltaToPg(
        params.actor,
        {},
        baseVersions,
        params.ipAddress,
        plan.recordPatches,
        branchId,
        { txClient: client }
      );
      if (!syncRes.ok) {
        throw new Error(syncRes.error || 'خطا در اعمال پاک‌سازی روی کالکشن‌های ERP');
      }
      purgePatchVersions = syncRes.versions || {};
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  // Broadcast realtime updates only after atomic COMMIT succeeds
  const touchedCollections: string[] = [];
  if (salesTxNewVersion !== null) {
    touchedCollections.push('salesTransactions');
    broadcastBranchUpdate(branchId, {
      type: 'db_update',
      keys: ['salesTransactions'],
      versions: { salesTransactions: salesTxNewVersion },
      actorUsername: params.actor.username || 'system',
    });
  }

  const patchKeys = Object.keys(plan.recordPatches);
  if (patchKeys.length > 0) {
    touchedCollections.push(...patchKeys);
    broadcastBranchUpdate(branchId, {
      type: 'db_update',
      keys: patchKeys,
      versions: purgePatchVersions,
      actorUsername: params.actor.username || 'system',
    });
  }

  // 3) Recompute `productSales` cleanly from surviving non-Sepidar `pos_invoices`
  //    so mixed unified monthly summaries drop Sepidar sales while keeping ERP & Online sales intact
  if (plan.options.purgeSalesInvoices && plan.shouldRecomputeProductSales) {
    try {
      await computeMonthlyProductSalesFromPosInvoices(branchId, plan.periodId, {
        persist: true,
        actor: params.actor,
      });
      if (!touchedCollections.includes('productSales')) {
        touchedCollections.push('productSales');
      }
    } catch (recompErr: any) {
      console.warn('[SepidarPeriodPurge] Non-fatal productSales recompute warning:', recompErr?.message || recompErr);
    }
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
