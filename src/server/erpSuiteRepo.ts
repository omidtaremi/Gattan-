/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Enterprise ERP Operations Suite Repository (Phases 1-10):
 * - Configurable Atomic Document Numbering Engine (10 series)
 * - Official Purchase Invoices & Partial/Multi-Stage Goods Receipts
 * - Enhanced Kardex, FIFO Layer Viewer/Recalculation, Unit-Aware Stock Count & Bulk Ops
 * - Real Production Orders, Material Issue/Return, Completion, Sales-Based Draft Suggestions,
 *   Production GL Batches (per_order / daily / monthly), Period-End COGS Adj & Inventory-GL Recon
 * - Counterparty (Customer & Supplier) Subledger & Control-Account Policies + Audit
 * - Daily Surplus / Returns / Waste Expandable Tree Report
 */

import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AuthUserLike } from '../shared/rbac.ts';
import { canApproveAccountingVouchers, isAdminUser } from '../shared/rbac.ts';
import {
  ACCOUNT_LEVEL_LABELS_FA,
  DEFAULT_IRANIAN_COA_SEED,
  SUBLEDGER_TYPE_LABELS_FA,
  normalizeAccountingJalaliDate,
  roundRial,
} from '../shared/accounting.ts';
import type {
  AccInventoryMovement,
  AccWasteSurplusEntry,
  InventoryMovementType,
  WasteSurplusCategory,
} from '../shared/erpOperations.ts';
import {
  DEFAULT_DOC_SEQUENCE_CONFIGS,
  calculatePurchaseInvoiceLines,
  computeDailyWasteSurplusTree,
  computeSalesBasedProductionSuggestions,
  createDefaultCoaNumberingConfig,
  formatCoaAccountCode,
  formatCoaSubledgerCode,
  formatDocumentNumber,
  getCoaRuleForLevel,
  getEffectiveSubledgerRule,
  normalizeCoaNumberingConfig,
  roundQtyPrecision,
  suggestNextCoaSubledgerCode,
  type AccInventoryFifoLayer,
  type BulkOperationReport,
  type CoaResequenceResult,
  type CoaResequenceSample,
  type CoaResequenceTarget,
  type CounterpartyAuditItem,
  type CounterpartySubledgerAuditReport,
  type DailyWasteSurplusTreeReport,
  type ErpCoaNumberingConfig,
  type ErpCounterpartyAccountPolicy,
  type ErpDocSequenceConfig,
  type ErpDocumentType,
  type ErpProductionGlBatchRecord,
  type ErpProductionOrderRecord,
  type ErpPurchaseInvoiceRecord,
  type ErpPurchaseReceiptLine,
  type ErpPurchaseReceiptRecord,
  type ErpResequenceResult,
  type ErpResequenceSample,
  type InventoryGlReconciliationSummary,
  type InventoryKardexRow,
  type ProductionBomLineSnapshot,
  type ProductionMaterialConsumptionLine,
  type ProductionOrderStatus,
  type ProductionSuggestionLine,
  type PurchaseAncillaryAllocationBasis,
  type PurchaseAncillaryCostLine,
  type PurchaseInvoiceLineInput,
  type PurchaseWorkflowMode,
} from '../shared/erpSuite.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  getTrialBalance,
  listAccounts,
  listSubledgers,
  logAccountingAudit,
  reversePostedVoucher,
  upsertAccount,
  upsertSubledger,
} from './accountingRepo.ts';
import { getTaxSettings } from './accountingStage2Repo.ts';
import {
  assertDateInActiveFiscalPeriod,
  ensureAccountsForBranch,
  ensureAutoSubledger,
  findAccountByCodeOrId,
  getInventoryBalances,
  getInventorySettings,
  getOpsPool,
  listInventoryMovements,
  listPosInvoices,
  listWasteSurplusEntries,
  localOps,
  nextAtomicDocSeq,
  postInventoryMovement,
  recordPurchaseVatSnapshot,
  voidOrReturnPosInvoice,
} from './erpOperationsRepo.ts';

const ALL_DOC_TYPES: ErpDocumentType[] = [
  'sale_invoice',
  'purchase_invoice',
  'purchase_receipt',
  'inventory_issue',
  'warehouse_transfer',
  'journal_voucher',
  'production_order',
  'production_receipt',
  'stock_count',
  'waste_surplus',
  'waste_sale_invoice',
  'expense_voucher',
  'online_order',
  'item_catalog',
  'product_catalog',
  'customer_profile',
  'supplier_profile',
  'customer_order',
  'daily_production_order',
  'procurement_order',
  'treasury_receipt',
  'treasury_payment',
  'treasury_barter',
  'treasury_barter_contract',
  'treasury_settlement',
  'treasury_shift_closeout',
  'treasury_cash_drawer',
  'treasury_cashier',
  'personnel_code',
  'personnel_settlement',
  'stock_count_audit',
  'monthly_cogs_closeout',
];

interface LocalSuiteStore {
  docConfigs: ErpDocSequenceConfig[];
  purchaseInvoices: ErpPurchaseInvoiceRecord[];
  purchaseReceipts: ErpPurchaseReceiptRecord[];
  productionOrders: ErpProductionOrderRecord[];
  productionGlBatches: ErpProductionGlBatchRecord[];
  productionSuggestions: Array<{
    id: string;
    branchId: string;
    periodId: string;
    targetDate: string;
    sourceSalesDate: string;
    algoVersion: string;
    lines: ProductionSuggestionLine[];
    createdOrderIds: string[];
    createdBy: string;
    createdAt: string;
  }>;
  counterpartyPolicies: ErpCounterpartyAccountPolicy[];
  coaNumberingConfigs: Map<string, ErpCoaNumberingConfig>;
}

const localSuite: LocalSuiteStore = {
  docConfigs: [],
  purchaseInvoices: [],
  purchaseReceipts: [],
  productionOrders: [],
  productionGlBatches: [],
  productionSuggestions: [],
  counterpartyPolicies: [],
  coaNumberingConfigs: new Map(),
};

function genId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 12)}`;
}

function clampStr(val: unknown, maxLen: number): string {
  const s = String(val ?? '').trim();
  return s.length > maxLen ? s.slice(0, maxLen) : s;
}

function actorName(actor: AuthUserLike | null | undefined): string {
  return clampStr(actor?.username || actor?.fullName || actor?.name || 'system', 120);
}

// ============================================================================
// 1. CONFIGURABLE ATOMIC DOCUMENT NUMBERING ENGINE (Phase 2)
// ============================================================================

export async function listDocSequenceConfigs(
  branchId: string,
  periodId: string
): Promise<ErpDocSequenceConfig[]> {
  const { pg, pool } = await getOpsPool(branchId);
  const savedMap = new Map<ErpDocumentType, any>();
  const lastValMap = new Map<string, number>();

  if (!pg || !pool) {
    for (const c of localSuite.docConfigs) {
      if (c.branchId === branchId && c.periodId === periodId) {
        savedMap.set(c.docType, c);
      }
    }
    for (const [k, v] of localOps.seq.entries()) {
      lastValMap.set(k, v);
    }
  } else {
    const cfgRes = await pool.query(
      `SELECT branch_id, period_id, doc_type, prefix, separator, pad_length, start_number, scope_mode, updated_by, updated_at
       FROM erp_doc_sequence_configs
       WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    for (const r of cfgRes.rows) {
      savedMap.set(r.doc_type as ErpDocumentType, {
        prefix: String(r.prefix),
        separator: String(r.separator ?? '-'),
        padLength: 1,
        startNumber: Number(r.start_number || 1),
        scopeMode: r.scope_mode === 'branch_global' ? 'branch_global' : 'branch_period',
        updatedBy: String(r.updated_by || 'system'),
        updatedAt: new Date(r.updated_at).toISOString(),
      });
    }
    const seqRes = await pool.query(
      `SELECT period_id, seq_type, last_value
       FROM erp_doc_sequences
       WHERE branch_id = $1 AND period_id IN ($2, '__global__')`,
      [branchId, periodId]
    );
    for (const r of seqRes.rows) {
      lastValMap.set(`${r.seq_type}:${branchId}:${r.period_id}`, Number(r.last_value || 0));
    }
  }

  return ALL_DOC_TYPES.map((docType) => {
    const def = DEFAULT_DOC_SEQUENCE_CONFIGS[docType];
    const saved = savedMap.get(docType);
    const prefix = saved?.prefix || def.prefix;
    const separator = saved?.separator ?? def.separator;
    const padLength = 1;
    const startNumber = saved?.startNumber || def.startNumber;
    const scopeMode: 'branch_period' | 'branch_global' = saved?.scopeMode || def.scopeMode;
    const effectivePeriodKey = scopeMode === 'branch_global' ? '__global__' : periodId;
    const lastValue = lastValMap.get(`doc_${docType}:${branchId}:${effectivePeriodKey}`) || 0;
    const nextNum = Math.max(lastValue + 1, startNumber);

    return {
      branchId,
      periodId,
      docType,
      prefix,
      separator,
      padLength,
      startNumber,
      scopeMode,
      lastValue,
      nextPreview: formatDocumentNumber({ prefix, separator, padLength, sequenceNumber: nextNum }),
      updatedBy: saved?.updatedBy || 'system',
      updatedAt: saved?.updatedAt || new Date().toISOString(),
    };
  });
}

export async function saveDocSequenceConfig(
  branchId: string,
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    prefix: string;
    separator?: string;
    padLength: number;
    startNumber: number;
    scopeMode: 'branch_period' | 'branch_global';
    allowReset?: boolean;
  },
  actor: AuthUserLike
): Promise<ErpDocSequenceConfig> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('تغییر تنظیمات شماره‌گذاری اسناد فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  if (!ALL_DOC_TYPES.includes(payload.docType)) {
    throw new Error('نوع سند انتخاب‌شده برای شماره‌گذاری معتبر نیست.');
  }
  const prefix = clampStr(payload.prefix, 24).replace(/[^A-Za-z0-9\u0600-\u06FF_{}-]/g, '');
  if (!prefix) throw new Error('پیشوند شماره سند نمی‌تواند خالی باشد.');
  const separator = clampStr(payload.separator ?? '-', 3);
  const padLength = 1;
  const startNumber = Math.max(1, Math.floor(Number(payload.startNumber || 1)));
  const scopeMode = payload.scopeMode === 'branch_global' ? 'branch_global' : 'branch_period';

  const prevList = await listDocSequenceConfigs(branchId, periodId);
  const prev = prevList.find((x) => x.docType === payload.docType);
  if (!payload.allowReset && prev && prev.lastValue > 0 && startNumber <= prev.lastValue && startNumber !== prev.startNumber) {
    throw new Error(
      `شماره شروع جدید (${startNumber}) نمی‌تواند کوچکتر یا مساوی آخرین شماره صادرشده (${prev.lastValue}) باشد؛ بازیافت شماره سند مجاز نیست.`
    );
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const { pg, pool } = await getOpsPool(branchId);

  if (!pg || !pool) {
    const idx = localSuite.docConfigs.findIndex(
      (c) => c.branchId === branchId && c.periodId === periodId && c.docType === payload.docType
    );
    const rec: ErpDocSequenceConfig = {
      branchId,
      periodId,
      docType: payload.docType,
      prefix,
      separator,
      padLength,
      startNumber,
      scopeMode,
      lastValue: prev?.lastValue || 0,
      nextPreview: formatDocumentNumber({
        prefix,
        separator,
        padLength,
        sequenceNumber: Math.max((prev?.lastValue || 0) + 1, startNumber),
      }),
      updatedBy: actorStr,
      updatedAt: nowIso,
    };
    if (idx >= 0) localSuite.docConfigs[idx] = rec;
    else localSuite.docConfigs.push(rec);
  } else {
    await pool.query(
      `INSERT INTO erp_doc_sequence_configs (
         branch_id, period_id, doc_type, prefix, separator, pad_length, start_number, scope_mode, updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
       ON CONFLICT (branch_id, period_id, doc_type) DO UPDATE SET
         prefix = EXCLUDED.prefix,
         separator = EXCLUDED.separator,
         pad_length = EXCLUDED.pad_length,
         start_number = EXCLUDED.start_number,
         scope_mode = EXCLUDED.scope_mode,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [branchId, periodId, payload.docType, prefix, separator, padLength, startNumber, scopeMode, actorStr]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'doc_sequence_config',
    entityId: `${branchId}:${periodId}:${payload.docType}`,
    action: 'save_doc_sequence_config',
    actor,
    details: { before: prev || null, after: { docType: payload.docType, prefix, separator, padLength, startNumber, scopeMode } },
  });

  const updated = await listDocSequenceConfigs(branchId, periodId);
  return updated.find((x) => x.docType === payload.docType)!;
}

export async function allocateFormattedDocumentNumber(
  branchId: string,
  periodId: string,
  docType: ErpDocumentType,
  txClient?: PoolClient,
  minFloor?: number
): Promise<{ docNo: string; seqNumber: number }> {
  const configs = await listDocSequenceConfigs(branchId, periodId);
  const cfg = configs.find((c) => c.docType === docType);
  if (!cfg) {
    throw new Error(`نوع سند نامعتبر برای شماره‌گذاری: ${docType}`);
  }
  const seqPeriod = cfg.scopeMode === 'branch_global' ? '__global__' : periodId;
  const floor = Math.max(0, cfg.startNumber - 1, minFloor || 0);
  const seqNumber = await nextAtomicDocSeq(branchId, seqPeriod, `doc_${docType}`, floor, txClient);
  const docNo = formatDocumentNumber({
    prefix: cfg.prefix,
    separator: cfg.separator,
    padLength: cfg.padLength,
    sequenceNumber: seqNumber,
  });
  return { docNo, seqNumber };
}

/**
 * Atomically reserves `count` consecutive formatted document numbers in a single DB query.
 * Ideal for bulk imports (e.g. Sepidar POS auto-sync) so thousands of invoices/receipts/payments
 * receive unique formatted numbers in O(1) DB round-trips without N+1 queries.
 */
export async function allocateFormattedDocumentNumbersBatch(
  branchId: string,
  periodId: string,
  docType: ErpDocumentType,
  count: number,
  txClient?: PoolClient,
  minFloor?: number
): Promise<{ docNos: string[]; startSeq: number; endSeq: number }> {
  const safeCount = Math.max(0, Math.floor(count || 0));
  if (safeCount === 0) return { docNos: [], startSeq: 0, endSeq: 0 };

  const configs = await listDocSequenceConfigs(branchId, periodId);
  const cfg = configs.find((c) => c.docType === docType);
  if (!cfg) {
    throw new Error(`نوع سند نامعتبر برای شماره‌گذاری: ${docType}`);
  }
  const seqPeriod = cfg.scopeMode === 'branch_global' ? '__global__' : periodId;
  const floor = Math.max(0, cfg.startNumber - 1, minFloor || 0);

  let endSeq = 0;
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const key = `doc_${docType}:${branchId}:${seqPeriod}`;
    const cur = Math.max(localOps.seq.get(key) || 0, floor);
    endSeq = cur + safeCount;
    localOps.seq.set(key, endSeq);
  } else {
    const executor = txClient || pool;
    const res = await executor.query<{ last_value: string }>(
      `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
       VALUES ($1, $2, $3, $4::bigint + $5::bigint, NOW())
       ON CONFLICT (branch_id, period_id, seq_type)
       DO UPDATE SET last_value = GREATEST(erp_doc_sequences.last_value, $4::bigint) + $5::bigint, updated_at = NOW()
       RETURNING last_value`,
      [branchId, seqPeriod, `doc_${docType}`, floor, safeCount]
    );
    endSeq = Number(res.rows[0]?.last_value || floor + safeCount);
  }

  const startSeq = endSeq - safeCount + 1;
  const docNos: string[] = new Array(safeCount);
  for (let i = 0; i < safeCount; i++) {
    docNos[i] = formatDocumentNumber({
      prefix: cfg.prefix,
      separator: cfg.separator,
      padLength: cfg.padLength,
      sequenceNumber: startSeq + i,
    });
  }
  return { docNos, startSeq, endSeq };
}

// ============================================================================
// 2. OFFICIAL PURCHASE INVOICES & PHYSICAL GOODS RECEIPTS (Phase 1)
// ============================================================================

function mapPurchaseInvoiceRow(r: any): ErpPurchaseInvoiceRecord {
  return {
    id: r.id,
    docNo: r.doc_no,
    vendorInvoiceNo: r.vendor_invoice_no || null,
    branchId: r.branch_id,
    periodId: r.period_id,
    effectiveDate: r.effective_date,
    supplierId: r.supplier_id || null,
    supplierName: r.supplier_name,
    supplierSubledgerId: r.supplier_subledger_id || null,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name || '',
    workflowMode: r.workflow_mode,
    status: r.status,
    receiptStatus: r.receipt_status,
    description: r.description || '',
    autoSummary: r.auto_summary || '',
    lines: Array.isArray(r.lines_json) ? r.lines_json : [],
    ancillaryCosts: Array.isArray(r.ancillary_costs_json) ? r.ancillary_costs_json : [],
    ancillaryAllocationBasis: r.ancillary_allocation_basis || 'amount',
    grossTotalRial: roundRial(r.gross_total_rial),
    discountTotalRial: roundRial(r.discount_total_rial),
    taxableTotalRial: roundRial(r.taxable_total_rial),
    exemptTotalRial: roundRial(r.exempt_total_rial),
    creditableVatRial: roundRial(r.creditable_vat_rial),
    nonCreditableVatRial: roundRial(r.non_creditable_vat_rial),
    ancillaryTotalRial: roundRial(r.ancillary_total_rial),
    netPayableRial: roundRial(r.net_payable_rial),
    inventoryCostTotalRial: roundRial(r.inventory_cost_total_rial),
    updateCatalogPrice: Boolean(r.update_catalog_price),
    journalVoucherId: r.journal_voucher_id || null,
    journalVoucherNo: r.journal_voucher_no || null,
    reversalVoucherId: r.reversal_voucher_id || null,
    reversalVoucherNo: r.reversal_voucher_no || null,
    reversalReason: r.reversal_reason || null,
    sourceKey: r.source_key,
    legacyPurchaseId: r.legacy_purchase_id || null,
    createdBy: r.created_by,
    finalizedBy: r.finalized_by || null,
    finalizedAt: r.finalized_at ? new Date(r.finalized_at).toISOString() : null,
    reversedBy: r.reversed_by || null,
    reversedAt: r.reversed_at ? new Date(r.reversed_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapPurchaseReceiptRow(r: any): ErpPurchaseReceiptRecord {
  return {
    id: r.id,
    receiptNo: r.receipt_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    purchaseInvoiceId: r.purchase_invoice_id || null,
    purchaseInvoiceNo: r.purchase_invoice_no || null,
    effectiveDate: r.effective_date,
    supplierId: r.supplier_id || null,
    supplierName: r.supplier_name,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name || '',
    status: r.status,
    description: r.description || '',
    lines: Array.isArray(r.lines_json) ? r.lines_json : [],
    totalInventoryCostRial: roundRial(r.total_inventory_cost_rial),
    movementIds: Array.isArray(r.movement_ids_json) ? r.movement_ids_json : [],
    journalVoucherId: r.journal_voucher_id || null,
    journalVoucherNo: r.journal_voucher_no || null,
    reversalVoucherId: r.reversal_voucher_id || null,
    reversalVoucherNo: r.reversal_voucher_no || null,
    sourceKey: r.source_key,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  };
}

export async function listPurchaseInvoices(
  branchId: string,
  periodId: string,
  filters?: { status?: string; supplierId?: string; dateFrom?: string; dateTo?: string; search?: string }
): Promise<ErpPurchaseInvoiceRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: ErpPurchaseInvoiceRecord[];
  if (!pg || !pool) {
    rows = localSuite.purchaseInvoices
      .filter((x) => x.branchId === branchId && x.periodId === periodId)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.createdAt.localeCompare(a.createdAt));
  } else {
    const res = await pool.query(
      `SELECT * FROM erp_purchase_invoices
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY effective_date DESC, created_at DESC`,
      [branchId, periodId]
    );
    rows = res.rows.map(mapPurchaseInvoiceRow);
  }
  if (filters?.status) rows = rows.filter((x) => x.status === filters.status);
  if (filters?.supplierId) rows = rows.filter((x) => x.supplierId === filters.supplierId);
  if (filters?.dateFrom) rows = rows.filter((x) => x.effectiveDate >= filters.dateFrom!);
  if (filters?.dateTo) rows = rows.filter((x) => x.effectiveDate <= filters.dateTo!);
  if (filters?.search) {
    const q = filters.search.trim().toLowerCase();
    rows = rows.filter(
      (x) =>
        x.docNo.toLowerCase().includes(q) ||
        String(x.vendorInvoiceNo || '').toLowerCase().includes(q) ||
        x.supplierName.toLowerCase().includes(q) ||
        x.description.toLowerCase().includes(q) ||
        x.autoSummary.toLowerCase().includes(q)
    );
  }
  return rows;
}

export async function listPurchaseReceipts(
  branchId: string,
  periodId: string,
  purchaseInvoiceId?: string
): Promise<ErpPurchaseReceiptRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: ErpPurchaseReceiptRecord[];
  if (!pg || !pool) {
    rows = localSuite.purchaseReceipts
      .filter((x) => x.branchId === branchId && x.periodId === periodId)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate) || b.createdAt.localeCompare(a.createdAt));
  } else {
    const res = await pool.query(
      `SELECT * FROM erp_purchase_receipts
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY effective_date DESC, created_at DESC`,
      [branchId, periodId]
    );
    rows = res.rows.map(mapPurchaseReceiptRow);
  }
  if (purchaseInvoiceId) rows = rows.filter((x) => x.purchaseInvoiceId === purchaseInvoiceId);
  return rows;
}

export async function createPurchaseInvoice(
  branchId: string,
  periodId: string,
  payload: {
    vendorInvoiceNo?: string | null;
    effectiveDate: string;
    supplierId?: string | null;
    supplierName: string;
    supplierGroupKey?: string | null;
    supplierNationalId?: string | null;
    warehouseId?: string;
    warehouseName?: string;
    workflowMode?: PurchaseWorkflowMode;
    finalizeImmediately?: boolean;
    description?: string;
    autoSummary?: string;
    lines: PurchaseInvoiceLineInput[];
    ancillaryCosts?: PurchaseAncillaryCostLine[];
    ancillaryAllocationBasis?: PurchaseAncillaryAllocationBasis;
    updateCatalogPrice?: boolean;
    sourceKey?: string;
    legacyPurchaseId?: string | null;
  },
  actor: AuthUserLike
): Promise<{
  invoice: ErpPurchaseInvoiceRecord;
  receipt?: ErpPurchaseReceiptRecord | null;
  alreadyExisted: boolean;
}> {
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ مؤثر فاکتور خرید'
  );
  const supplierName = clampStr(payload.supplierName, 200);
  if (!supplierName) throw new Error('انتخاب یا ثبت نام تأمین‌کننده الزامی است.');
  const warehouseId = clampStr(payload.warehouseId || '0', 120) || '0';
  const resolvedHeaderWarehouseName =
    clampStr(payload.warehouseName || (warehouseId === '0' ? 'انبار عمومی' : warehouseId), 160) || 'انبار عمومی';

  const sourceKey = clampStr(payload.sourceKey || `pi:${branchId}:${periodId}:${crypto.randomUUID()}`, 200);
  const existingList = await listPurchaseInvoices(branchId, periodId);
  const dup = existingList.find((x) => x.sourceKey === sourceKey);
  if (dup) return { invoice: dup, receipt: null, alreadyExisted: true };

  const taxSettings = await getTaxSettings(branchId, periodId);
  const invSettings = await getInventorySettings(branchId, periodId);
  const accounts = await ensureAccountsForBranch(branchId, actor);
  const purchaseVatAcc = findAccountByCodeOrId(
    accounts,
    (invSettings as any).purchaseVatAccountId || (taxSettings as any).vatInputAccountId || (taxSettings as any).vatPurchaseAccountId,
    ['1401', '1402']
  );

  const calc = calculatePurchaseInvoiceLines({
    lines: payload.lines || [],
    ancillaryCosts: payload.ancillaryCosts || [],
    ancillaryAllocationBasis: payload.ancillaryAllocationBasis || 'amount',
    periodVatApproved: Boolean(taxSettings.isApproved),
    periodVatRatePercent: taxSettings.vatRatePercent ?? null,
    hasPurchaseVatAccount: Boolean(purchaseVatAcc),
  });
  if (calc.blockers.length > 0) {
    throw new Error(calc.blockers[0]);
  }

  const workflowMode: PurchaseWorkflowMode = payload.workflowMode || 'combined';
  const finalizeNow = payload.finalizeImmediately !== false;
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  // Resolve or auto-create Supplier Subledger (Phase 6)
  let supplierSubledgerId: string | null = null;
  if (payload.supplierId || supplierName) {
    const subRes = await ensureCounterpartySubledger(
      branchId,
      {
        counterpartyType: 'supplier',
        counterpartyId: payload.supplierId || supplierName,
        name: supplierName,
        nationalId: payload.supplierNationalId || null,
        groupKey: payload.supplierGroupKey || '__default__',
      },
      actor
    );
    supplierSubledgerId = subRes.subledgerId;
  }

  const { docNo } = await allocateFormattedDocumentNumber(branchId, periodId, 'purchase_invoice');
  const invoiceId = genId('pinv');
  const finalDesc =
    clampStr(payload.description, 500) ||
    `فاکتور خرید ${docNo}${payload.vendorInvoiceNo ? ` (شماره فروشنده: ${payload.vendorInvoiceNo})` : ''} — ${supplierName}`;
  const finalSummary = clampStr(payload.autoSummary || calc.autoSummary, 500);

  let journalVoucherId: string | null = null;
  let journalVoucherNo: string | null = null;
  let receiptStatus: 'pending' | 'partial' | 'received' = 'pending';
  let createdReceipt: ErpPurchaseReceiptRecord | null = null;

  const linesSnapshot = calc.lines.map((l) => ({ ...l }));

  if (finalizeNow) {
    // Resolve GL Accounts
    const rawInvAcc = findAccountByCodeOrId(accounts, invSettings.inventoryRawAccountId, ['1301', '1303']);
    const gitAcc = findAccountByCodeOrId(accounts, invSettings.goodsInTransitAccountId, ['1304', '1301', '1303']);
    const apAcc = await resolveCounterpartyControlAccount(
      branchId,
      'supplier',
      payload.supplierGroupKey || '__default__',
      accounts,
      ['2101', '2102']
    );
    const freightExpAcc = findAccountByCodeOrId(accounts, invSettings.purchaseFreightAccountId, ['6103', '7101', '6101']);

    if (!rawInvAcc || !apAcc) {
      throw new Error('حساب‌های کلیدی خرید (موجودی کالا / حساب‌های پرداختنی) در کدینگ شعبه تعریف یا فعال نیستند.');
    }

    const debitAssetAcc = workflowMode === 'invoice_only' ? gitAcc || rawInvAcc : rawInvAcc;
    const glLines: Array<{
      accountId: string;
      subledgerId?: string | null;
      warehouseId?: string | null;
      description: string;
      debit: number;
      credit: number;
    }> = [];

    if (calc.inventoryCostTotalRial > 0) {
      glLines.push({
        accountId: debitAssetAcc.id,
        warehouseId,
        description: `${workflowMode === 'invoice_only' ? 'کالای در راه / تعهد دریافت خرید' : 'ورود خرید به انبار'} — ${docNo} (${supplierName})`,
        debit: calc.inventoryCostTotalRial,
        credit: 0,
      });
    }
    if (calc.creditableVatRial > 0) {
      if (!purchaseVatAcc) {
        throw new Error('حساب مالیات بر ارزش افزوده خرید برای ثبت مالیات قابل اعتبار تعیین نشده است.');
      }
      glLines.push({
        accountId: purchaseVatAcc.id,
        description: `مالیات بر ارزش افزوده قابل اعتبار خرید — ${docNo}`,
        debit: calc.creditableVatRial,
        credit: 0,
      });
    }
    if (calc.nonAllocatableAncillaryRial > 0 && freightExpAcc) {
      glLines.push({
        accountId: freightExpAcc.id,
        description: `هزینه‌های جانبی غیرقابل‌تخصیص خرید — ${docNo}`,
        debit: calc.nonAllocatableAncillaryRial,
        credit: 0,
      });
    }
    const totalDebit = glLines.reduce((s, l) => s + l.debit, 0);
    if (totalDebit > 0) {
      glLines.push({
        accountId: apAcc.id,
        subledgerId: supplierSubledgerId,
        description: `بستانکار تأمین‌کننده ${supplierName} — ${docNo}`,
        debit: 0,
        credit: totalDebit,
      });

      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: effDate,
          effectiveDate: effDate,
          voucherType: 'normal',
          description: `${finalDesc} | ${finalSummary}`.slice(0, 480),
          referenceNo: payload.vendorInvoiceNo || docNo,
          sourceSystem: 'erp',
          sourceType: 'purchase_invoice',
          sourceDocumentId: invoiceId,
          sourceKey: `pi_gl:${sourceKey}`,
          lines: glLines,
        },
        actor
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      journalVoucherId = posted.id;
      journalVoucherNo = String(posted.voucherNo);
    }

    // Record Purchase VAT ledger snapshot for VAT reports
    if (calc.taxableTotalRial > 0 || calc.exemptTotalRial > 0 || calc.creditableVatRial + calc.nonCreditableVatRial > 0) {
      const totalVat = calc.creditableVatRial + calc.nonCreditableVatRial;
      const effectiveRate =
        calc.taxableTotalRial > 0 ? Number(((totalVat * 100) / calc.taxableTotalRial).toFixed(2)) : 0;
      await recordPurchaseVatSnapshot(
        branchId,
        periodId,
        {
          purchaseDocId: invoiceId,
          purchaseDocNo: docNo,
          supplierName,
          docDate: effDate,
          taxableBaseRial: calc.taxableTotalRial,
          exemptBaseRial: calc.exemptTotalRial,
          vatRatePercent: effectiveRate,
          isCreditable: calc.creditableVatRial >= calc.nonCreditableVatRial,
          notes: finalSummary,
        },
        actor
      );
    }
  }

  const record: ErpPurchaseInvoiceRecord = {
    id: invoiceId,
    docNo,
    vendorInvoiceNo: payload.vendorInvoiceNo ? clampStr(payload.vendorInvoiceNo, 80) : null,
    branchId,
    periodId,
    effectiveDate: effDate,
    supplierId: payload.supplierId ? clampStr(payload.supplierId, 120) : null,
    supplierName,
    supplierSubledgerId,
    warehouseId,
    warehouseName: resolvedHeaderWarehouseName,
    workflowMode,
    status: finalizeNow ? 'finalized' : 'draft',
    receiptStatus,
    description: finalDesc,
    autoSummary: finalSummary,
    lines: linesSnapshot,
    ancillaryCosts: payload.ancillaryCosts || [],
    ancillaryAllocationBasis: payload.ancillaryAllocationBasis || 'amount',
    grossTotalRial: calc.grossTotalRial,
    discountTotalRial: calc.discountTotalRial,
    taxableTotalRial: calc.taxableTotalRial,
    exemptTotalRial: calc.exemptTotalRial,
    creditableVatRial: calc.creditableVatRial,
    nonCreditableVatRial: calc.nonCreditableVatRial,
    ancillaryTotalRial: calc.ancillaryTotalRial,
    netPayableRial: calc.netPayableRial,
    inventoryCostTotalRial: calc.inventoryCostTotalRial,
    updateCatalogPrice:
      payload.updateCatalogPrice !== undefined
        ? Boolean(payload.updateCatalogPrice)
        : Boolean(invSettings.autoUpdateCatalogPriceOnPurchase),
    journalVoucherId,
    journalVoucherNo,
    reversalVoucherId: null,
    reversalVoucherNo: null,
    reversalReason: null,
    sourceKey,
    legacyPurchaseId: payload.legacyPurchaseId ? clampStr(payload.legacyPurchaseId, 120) : null,
    createdBy: actorStr,
    finalizedBy: finalizeNow ? actorStr : null,
    finalizedAt: finalizeNow ? nowIso : null,
    reversedBy: null,
    reversedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await savePurchaseInvoiceRecord(branchId, record);

  // In combined finalized mode, immediately generate the physical goods receipt and enter stock into inventory
  if (finalizeNow && workflowMode === 'combined') {
    const recRes = await recordPurchaseReceipt(
      branchId,
      periodId,
      {
        purchaseInvoiceId: record.id,
        effectiveDate: effDate,
        warehouseId,
        warehouseName: record.warehouseName,
        supplierId: record.supplierId,
        supplierName: record.supplierName,
        description: `رسید هم‌زمان فاکتور خرید ${docNo}`,
        postTransitClearanceGl: false, // Combined workflow already debited Inventory directly
        sourceKey: `grn_combined:${sourceKey}`,
        lines: record.lines.map((ln) => ({
          invoiceLineId: ln.lineId,
          itemKind: ln.itemKind,
          itemId: ln.itemId,
          itemCode: ln.itemCode,
          itemName: ln.itemName,
          warehouseId: ln.warehouseId || warehouseId,
          warehouseName: ln.warehouseName || record.warehouseName,
          enteredUnit: ln.enteredUnit,
          enteredQty: ln.enteredQty,
          conversionFactor: ln.conversionFactor,
          baseUnit: ln.baseUnit,
          unitCostRial: ln.landedBaseUnitCostRial,
        })),
      },
      actor
    );
    createdReceipt = recRes.receipt;
    record.receiptStatus = 'received';
    record.lines = record.lines.map((l) => ({ ...l, receivedBaseQty: l.baseQty }));
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'purchase_invoice',
    entityId: record.id,
    action: finalizeNow ? 'finalize_purchase_invoice' : 'create_draft_purchase_invoice',
    actor,
    details: {
      docNo: record.docNo,
      vendorInvoiceNo: record.vendorInvoiceNo,
      supplierName: record.supplierName,
      netPayableRial: record.netPayableRial,
      inventoryCostTotalRial: record.inventoryCostTotalRial,
      workflowMode,
      journalVoucherNo: record.journalVoucherNo,
    },
  });

  return { invoice: record, receipt: createdReceipt, alreadyExisted: false };
}

async function savePurchaseInvoiceRecord(branchId: string, rec: ErpPurchaseInvoiceRecord): Promise<void> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localSuite.purchaseInvoices.findIndex((x) => x.id === rec.id);
    if (idx >= 0) localSuite.purchaseInvoices[idx] = rec;
    else localSuite.purchaseInvoices.push(rec);
    return;
  }
  await pool.query(
    `INSERT INTO erp_purchase_invoices (
       id, doc_no, vendor_invoice_no, branch_id, period_id, effective_date, supplier_id,
       supplier_name, supplier_subledger_id, warehouse_id, warehouse_name, workflow_mode,
       status, receipt_status, description, auto_summary, lines_json, ancillary_costs_json,
       ancillary_allocation_basis, gross_total_rial, discount_total_rial, taxable_total_rial,
       exempt_total_rial, creditable_vat_rial, non_creditable_vat_rial, ancillary_total_rial,
       net_payable_rial, inventory_cost_total_rial, update_catalog_price, journal_voucher_id,
       journal_voucher_no, reversal_voucher_id, reversal_voucher_no, reversal_reason,
       source_key, legacy_purchase_id, created_by, finalized_by, finalized_at, reversed_by,
       reversed_at, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17::jsonb,$18::jsonb,$19,
       $20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,NOW(),NOW()
     )
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       receipt_status = EXCLUDED.receipt_status,
       lines_json = EXCLUDED.lines_json,
       journal_voucher_id = EXCLUDED.journal_voucher_id,
       journal_voucher_no = EXCLUDED.journal_voucher_no,
       reversal_voucher_id = EXCLUDED.reversal_voucher_id,
       reversal_voucher_no = EXCLUDED.reversal_voucher_no,
       reversal_reason = EXCLUDED.reversal_reason,
       finalized_by = EXCLUDED.finalized_by,
       finalized_at = EXCLUDED.finalized_at,
       reversed_by = EXCLUDED.reversed_by,
       reversed_at = EXCLUDED.reversed_at,
       updated_at = NOW()`,
    [
      rec.id,
      rec.docNo,
      rec.vendorInvoiceNo,
      rec.branchId,
      rec.periodId,
      rec.effectiveDate,
      rec.supplierId,
      rec.supplierName,
      rec.supplierSubledgerId,
      rec.warehouseId,
      rec.warehouseName,
      rec.workflowMode,
      rec.status,
      rec.receiptStatus,
      rec.description,
      rec.autoSummary,
      JSON.stringify(rec.lines),
      JSON.stringify(rec.ancillaryCosts),
      rec.ancillaryAllocationBasis,
      rec.grossTotalRial,
      rec.discountTotalRial,
      rec.taxableTotalRial,
      rec.exemptTotalRial,
      rec.creditableVatRial,
      rec.nonCreditableVatRial,
      rec.ancillaryTotalRial,
      rec.netPayableRial,
      rec.inventoryCostTotalRial,
      rec.updateCatalogPrice,
      rec.journalVoucherId,
      rec.journalVoucherNo,
      rec.reversalVoucherId,
      rec.reversalVoucherNo,
      rec.reversalReason,
      rec.sourceKey,
      rec.legacyPurchaseId,
      rec.createdBy,
      rec.finalizedBy,
      rec.finalizedAt,
      rec.reversedBy,
      rec.reversedAt,
    ]
  );
}

/**
 * Physical Goods Receipt (supports standalone, simultaneous, and partial/multi-stage receipts).
 * Only actually received baseQty enters inventory.
 */
export async function recordPurchaseReceipt(
  branchId: string,
  periodId: string,
  payload: {
    purchaseInvoiceId?: string | null;
    effectiveDate: string;
    supplierId?: string | null;
    supplierName: string;
    warehouseId?: string;
    warehouseName?: string;
    description?: string;
    postTransitClearanceGl?: boolean;
    sourceKey?: string;
    lines: Array<{
      invoiceLineId?: string | null;
      itemKind?: 'item' | 'product';
      itemId: string;
      itemCode?: string;
      itemName: string;
      warehouseId?: string;
      warehouseName?: string;
      enteredUnit: string;
      enteredQty: number;
      conversionFactor?: number;
      baseUnit: string;
      unitCostRial: number; // per baseUnit
      note?: string;
    }>;
  },
  actor: AuthUserLike
): Promise<{ receipt: ErpPurchaseReceiptRecord; alreadyExisted: boolean }> {
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ مؤثر رسید انبار'
  );
  const sourceKey = clampStr(payload.sourceKey || `grn:${branchId}:${periodId}:${crypto.randomUUID()}`, 200);
  const existingRecs = await listPurchaseReceipts(branchId, periodId);
  const dup = existingRecs.find((x) => x.sourceKey === sourceKey);
  if (dup) return { receipt: dup, alreadyExisted: true };

  if (!payload.lines || payload.lines.length === 0) {
    throw new Error('رسید انبار باید حداقل یک ردیف کالای تحویل‌شده داشته باشد.');
  }

  let linkedInvoice: ErpPurchaseInvoiceRecord | null = null;
  if (payload.purchaseInvoiceId) {
    const invs = await listPurchaseInvoices(branchId, periodId);
    linkedInvoice = invs.find((x) => x.id === payload.purchaseInvoiceId) || null;
    if (!linkedInvoice) throw new Error('فاکتور خرید مرتبط با این رسید یافت نشد.');
    if (linkedInvoice.status === 'reversed') {
      throw new Error('برای فاکتور خرید برگشت‌خورده امکان ثبت رسید انبار جدید وجود ندارد.');
    }
  }

  const { docNo: receiptNo } = await allocateFormattedDocumentNumber(branchId, periodId, 'purchase_receipt');
  const receiptId = genId('grn');
  const receiptLines: ErpPurchaseReceiptLine[] = [];
  const movementIds: string[] = [];

  for (let i = 0; i < payload.lines.length; i++) {
    const ln = payload.lines[i];
    const enteredQty = roundQtyPrecision(Number(ln.enteredQty || 0), 4);
    const factor = roundQtyPrecision(Number(ln.conversionFactor || 1), 6);
    if (!(enteredQty > 0) || !(factor > 0)) {
      throw new Error(`ردیف ${i + 1} (${ln.itemName}): مقدار و ضریب تبدیل باید بزرگ‌تر از صفر باشد.`);
    }
    const baseQty = roundQtyPrecision(enteredQty * factor, 4);
    let unitCost = Math.max(0, roundRial(ln.unitCostRial || 0));

    if (linkedInvoice && ln.invoiceLineId) {
      const invLine = linkedInvoice.lines.find((il) => il.lineId === ln.invoiceLineId);
      if (invLine) {
        const remainingAllowed = roundQtyPrecision(invLine.baseQty - (invLine.receivedBaseQty || 0), 4);
        if (baseQty - remainingAllowed > 0.0005) {
          throw new Error(
            `مقدار رسید برای «${ln.itemName}» (${baseQty} ${invLine.baseUnit}) بیشتر از مانده تحویل‌نشده فاکتور (${remainingAllowed} ${invLine.baseUnit}) است.`
          );
        }
        if (unitCost === 0) unitCost = invLine.landedBaseUnitCostRial;
      }
    }

    const lineWarehouseId = clampStr(ln.warehouseId || payload.warehouseId || '0', 120) || '0';
    const lineWarehouseName =
      clampStr(
        ln.warehouseName ||
          (ln.warehouseId ? ln.warehouseId : payload.warehouseName) ||
          (lineWarehouseId === '0' ? 'انبار عمومی' : lineWarehouseId),
        160
      ) || 'انبار عمومی';
    const totalCostRial = roundRial(baseQty * unitCost);
    const movRes = await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'purchase_receipt',
        itemKind: ln.itemKind || 'item',
        itemId: ln.itemId,
        itemCode: ln.itemCode || '',
        itemName: ln.itemName,
        warehouseId: lineWarehouseId,
        warehouseName: lineWarehouseName,
        qty: baseQty,
        unit: ln.baseUnit || ln.enteredUnit,
        enteredUnit: ln.enteredUnit,
        enteredQty,
        conversionFactor: factor,
        unitCostRial: unitCost,
        effectiveDate: effDate,
        sourceType: 'purchase_receipt',
        sourceId: receiptId,
        sourceKey: `grn_mov:${sourceKey}:${i}`,
        reason: payload.description || `رسید انبار ${receiptNo}`,
        postToGl: false,
        customMovementNo: `${receiptNo}-${i + 1}`,
      },
      actor
    );

    movementIds.push(movRes.movement.id);
    receiptLines.push({
      lineId: genId('grnln'),
      invoiceLineId: ln.invoiceLineId || null,
      itemKind: ln.itemKind || 'item',
      itemId: ln.itemId,
      itemCode: ln.itemCode || '',
      itemName: ln.itemName,
      enteredUnit: ln.enteredUnit,
      enteredQty,
      conversionFactor: factor,
      baseUnit: ln.baseUnit,
      baseQty,
      unitCostRial: unitCost,
      totalCostRial,
      movementId: movRes.movement.id,
      note: ln.note,
    });
  }

  const totalInventoryCostRial = receiptLines.reduce((s, l) => s + l.totalCostRial, 0);
  let journalVoucherId: string | null = null;
  let journalVoucherNo: string | null = null;

  // If separate physical receipt clears Goods-in-Transit (invoice_only workflow)
  const shouldPostClearance =
    payload.postTransitClearanceGl !== false &&
    linkedInvoice &&
    linkedInvoice.workflowMode === 'invoice_only' &&
    totalInventoryCostRial > 0;

  const receiptWarehouseId = clampStr(payload.warehouseId || '0', 120) || '0';
  const receiptWarehouseName =
    clampStr(
      payload.warehouseName || (receiptWarehouseId === '0' ? 'انبار عمومی' : receiptWarehouseId),
      160
    ) || 'انبار عمومی';

  if (shouldPostClearance) {
    const accounts = await ensureAccountsForBranch(branchId, actor);
    const invSettings = await getInventorySettings(branchId, periodId);
    const rawInvAcc = findAccountByCodeOrId(accounts, invSettings.inventoryRawAccountId, ['1301', '1303']);
    const gitAcc = findAccountByCodeOrId(accounts, invSettings.goodsInTransitAccountId, ['1304', '2101']);
    if (rawInvAcc && gitAcc && rawInvAcc.id !== gitAcc.id) {
      const desc = `تحویل فیزیکی رسید انبار ${receiptNo} بابت فاکتور ${linkedInvoice!.docNo}`;
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: effDate,
          effectiveDate: effDate,
          voucherType: 'normal',
          description: desc,
          referenceNo: receiptNo,
          sourceSystem: 'erp',
          sourceType: 'purchase_receipt',
          sourceDocumentId: receiptId,
          sourceKey: `grn_gl:${sourceKey}`,
          lines: [
            {
              accountId: rawInvAcc.id,
              warehouseId: receiptWarehouseId,
              debit: totalInventoryCostRial,
              credit: 0,
              description: desc,
            },
            {
              accountId: gitAcc.id,
              warehouseId: receiptWarehouseId,
              debit: 0,
              credit: totalInventoryCostRial,
              description: desc,
            },
          ],
        },
        actor
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      journalVoucherId = posted.id;
      journalVoucherNo = String(posted.voucherNo);
    }
  }

  const receipt: ErpPurchaseReceiptRecord = {
    id: receiptId,
    receiptNo,
    branchId,
    periodId,
    purchaseInvoiceId: linkedInvoice?.id || null,
    purchaseInvoiceNo: linkedInvoice?.docNo || null,
    effectiveDate: effDate,
    supplierId: payload.supplierId || linkedInvoice?.supplierId || null,
    supplierName: clampStr(payload.supplierName || linkedInvoice?.supplierName || 'تأمین‌کننده', 200),
    warehouseId: receiptWarehouseId,
    warehouseName: receiptWarehouseName,
    status: 'posted',
    description: clampStr(payload.description || `رسید انبار ${receiptNo}`, 400),
    lines: receiptLines,
    totalInventoryCostRial,
    movementIds,
    journalVoucherId,
    journalVoucherNo,
    reversalVoucherId: null,
    reversalVoucherNo: null,
    sourceKey,
    createdBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localSuite.purchaseReceipts.push(receipt);
  } else {
    await pool.query(
      `INSERT INTO erp_purchase_receipts (
         id, receipt_no, branch_id, period_id, purchase_invoice_id, purchase_invoice_no,
         effective_date, supplier_id, supplier_name, warehouse_id, warehouse_name, status,
         description, lines_json, total_inventory_cost_rial, movement_ids_json,
         journal_voucher_id, journal_voucher_no, source_key, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'posted',$12,$13::jsonb,$14,$15::jsonb,$16,$17,$18,$19,NOW())`,
      [
        receipt.id,
        receipt.receiptNo,
        branchId,
        periodId,
        receipt.purchaseInvoiceId,
        receipt.purchaseInvoiceNo,
        receipt.effectiveDate,
        receipt.supplierId,
        receipt.supplierName,
        receipt.warehouseId,
        receipt.warehouseName,
        receipt.description,
        JSON.stringify(receipt.lines),
        receipt.totalInventoryCostRial,
        JSON.stringify(receipt.movementIds),
        receipt.journalVoucherId,
        receipt.journalVoucherNo,
        receipt.sourceKey,
        receipt.createdBy,
      ]
    );
  }

  // Update linked invoice received quantities & receiptStatus
  if (linkedInvoice) {
    for (const rl of receiptLines) {
      if (!rl.invoiceLineId) continue;
      const target = linkedInvoice.lines.find((il) => il.lineId === rl.invoiceLineId);
      if (target) {
        target.receivedBaseQty = roundQtyPrecision((target.receivedBaseQty || 0) + rl.baseQty, 4);
      }
    }
    const allReceived = linkedInvoice.lines.every((l) => (l.receivedBaseQty || 0) >= l.baseQty - 0.0005);
    const anyReceived = linkedInvoice.lines.some((l) => (l.receivedBaseQty || 0) > 0.0005);
    linkedInvoice.receiptStatus = allReceived ? 'received' : anyReceived ? 'partial' : 'pending';
    linkedInvoice.updatedAt = new Date().toISOString();
    await savePurchaseInvoiceRecord(branchId, linkedInvoice);
  }

  return { receipt, alreadyExisted: false };
}

export async function deleteDraftPurchaseInvoice(
  branchId: string,
  periodId: string,
  invoiceId: string,
  actor: AuthUserLike
): Promise<{ deletedId: string; docNo: string }> {
  const list = await listPurchaseInvoices(branchId, periodId);
  const inv = list.find((x) => x.id === invoiceId);
  if (!inv) throw new Error('فاکتور خرید یافت نشد.');
  if (inv.status !== 'draft') {
    throw new Error('فاکتور خرید قطعی هرگز حذف فیزیکی نمی‌شود؛ برای اصلاح باید «سند برگشتی / ابطال مستند» ثبت کنید.');
  }
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localSuite.purchaseInvoices.findIndex((x) => x.id === invoiceId);
    if (idx >= 0) localSuite.purchaseInvoices.splice(idx, 1);
  } else {
    await pool.query(
      `DELETE FROM erp_purchase_invoices WHERE id = $1 AND branch_id = $2 AND period_id = $3 AND status = 'draft'`,
      [invoiceId, branchId, periodId]
    );
  }
  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'purchase_invoice',
    entityId: invoiceId,
    action: 'delete_draft_purchase_invoice',
    actor,
    details: { docNo: inv.docNo },
  });
  return { deletedId: invoiceId, docNo: inv.docNo };
}

export async function reversePurchaseInvoice(
  branchId: string,
  periodId: string,
  invoiceId: string,
  reason: string,
  reversalDate: string | undefined,
  actor: AuthUserLike
): Promise<ErpPurchaseInvoiceRecord> {
  const cleanReason = clampStr(reason, 400);
  if (!cleanReason) throw new Error('ثبت علت برگشت فاکتور خرید الزامی است.');
  const list = await listPurchaseInvoices(branchId, periodId);
  const inv = list.find((x) => x.id === invoiceId);
  if (!inv) throw new Error('فاکتور خرید یافت نشد.');
  if (inv.status !== 'finalized') {
    throw new Error('فقط فاکتورهای خرید قطعی قابل ثبت برگشت هستند.');
  }
  const effRevDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    reversalDate || inv.effectiveDate,
    'تاریخ برگشت فاکتور خرید'
  );

  // Post inventory return movements for any received quantities
  for (let i = 0; i < inv.lines.length; i++) {
    const ln = inv.lines[i];
    if ((ln.receivedBaseQty || 0) > 0.0005) {
      const targetWhId = ln.warehouseId || inv.warehouseId;
      await postInventoryMovement(
        branchId,
        periodId,
        {
          movementType: 'purchase_return',
          itemKind: ln.itemKind,
          itemId: ln.itemId,
          itemCode: ln.itemCode,
          itemName: ln.itemName,
          warehouseId: targetWhId,
          warehouseName: targetWhId === inv.warehouseId ? inv.warehouseName : targetWhId,
          qty: ln.receivedBaseQty,
          unit: ln.baseUnit,
          unitCostRial: ln.landedBaseUnitCostRial,
          effectiveDate: effRevDate,
          sourceType: 'purchase_invoice_reversal',
          sourceId: inv.id,
          sourceKey: `pi_rev_mov:${inv.id}:${i}`,
          reason: `برگشت فاکتور خرید ${inv.docNo}: ${cleanReason}`,
          postToGl: false,
        },
        actor
      );
    }
  }

  // Reverse the GL voucher if one was posted
  if (inv.journalVoucherId) {
    const rev = await reversePostedVoucher(
      branchId,
      periodId,
      inv.journalVoucherId,
      `برگشت فاکتور خرید ${inv.docNo}: ${cleanReason}`,
      effRevDate,
      actor
    );
    inv.reversalVoucherId = rev.reversal.id;
    inv.reversalVoucherNo = String(rev.reversal.voucherNo);
  }

  // Remove purchase VAT ledger snapshot linked to this reversed invoice so VAT totals remain accurate
  const { pg: vatPg, pool: vatPool } = await getOpsPool(branchId);
  let reversedVatLedgerRows = 0;
  if (vatPg && vatPool) {
    const delVat = await vatPool
      .query(
        `DELETE FROM acc_purchase_vat_ledger
         WHERE branch_id = $1 AND period_id = $2 AND purchase_doc_id = $3`,
        [branchId, periodId, inv.id]
      )
      .catch((err: any) => {
        if (err?.code === '42P01') return { rowCount: 0 };
        throw err;
      });
    reversedVatLedgerRows = delVat.rowCount || 0;
  }

  inv.status = 'reversed';
  inv.reversalReason = cleanReason;
  inv.reversedBy = actorName(actor);
  inv.reversedAt = new Date().toISOString();
  inv.updatedAt = new Date().toISOString();
  await savePurchaseInvoiceRecord(branchId, inv);

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'purchase_invoice',
    entityId: inv.id,
    action: 'reverse_purchase_invoice',
    actor,
    details: {
      docNo: inv.docNo,
      reason: cleanReason,
      reversalVoucherNo: inv.reversalVoucherNo,
      reversedVatLedgerRows,
    },
  });
  return inv;
}

// ============================================================================
// 3. ENHANCED KARDEX, FIFO LAYERS, UNIT-AWARE STOCK COUNT & BULK MOVEMENTS
// ============================================================================

export async function listFifoLayers(
  branchId: string,
  periodId: string,
  filters?: { itemKind?: 'item' | 'product'; itemId?: string; warehouseId?: string; onlyOpen?: boolean }
): Promise<AccInventoryFifoLayer[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: AccInventoryFifoLayer[];
  if (!pg || !pool) {
    rows = localOps.fifoLayers.filter((l) => l.branchId === branchId && l.periodId === periodId);
  } else {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, item_kind, item_id, item_code, item_name,
              warehouse_id, warehouse_name, effective_date, source_movement_id, source_type,
              source_id, source_doc_no, initial_qty, remaining_qty, unit, unit_cost_rial,
              total_initial_cost_rial, status, created_at, updated_at
       FROM acc_inventory_fifo_layers
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY effective_date ASC, created_at ASC`,
      [branchId, periodId]
    );
    rows = res.rows.map((r: any) => ({
      id: r.id,
      branchId: r.branch_id,
      periodId: r.period_id,
      itemKind: r.item_kind,
      itemId: r.item_id,
      itemCode: r.item_code || '',
      itemName: r.item_name || '',
      warehouseId: r.warehouse_id,
      warehouseName: r.warehouse_name || '',
      effectiveDate: r.effective_date,
      sourceMovementId: r.source_movement_id,
      sourceType: r.source_type,
      sourceId: r.source_id,
      sourceDocNo: r.source_doc_no || '',
      initialQty: Number(r.initial_qty || 0),
      remainingQty: Number(r.remaining_qty || 0),
      unit: r.unit || 'عدد',
      unitCostRial: roundRial(r.unit_cost_rial),
      totalInitialCostRial: roundRial(r.total_initial_cost_rial),
      status: r.status,
      createdAt: new Date(r.created_at).toISOString(),
      updatedAt: new Date(r.updated_at).toISOString(),
    }));
  }
  if (filters?.itemKind) rows = rows.filter((l) => l.itemKind === filters.itemKind);
  if (filters?.itemId) rows = rows.filter((l) => l.itemId === filters.itemId);
  if (filters?.warehouseId) rows = rows.filter((l) => l.warehouseId === filters.warehouseId);
  if (filters?.onlyOpen) rows = rows.filter((l) => l.status === 'open' && l.remainingQty > 0);
  return rows;
}

export async function recalculateFifoForItem(
  branchId: string,
  periodId: string,
  payload: { itemKind: 'item' | 'product'; itemId: string; warehouseId: string; reason: string },
  actor: AuthUserLike
): Promise<{
  rebuiltLayers: number;
  rebuiltAllocations: number;
  beforeTotalOutCostRial: number;
  afterTotalOutCostRial: number;
  costDeltaRial: number;
}> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('بازمحاسبه لایه‌های FIFO فقط توسط مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  const cleanReason = clampStr(payload.reason, 400);
  if (!cleanReason) throw new Error('ثبت علت بازمحاسبه FIFO الزامی است.');

  const movs = (
    await listInventoryMovements(branchId, periodId, {
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      warehouseId: payload.warehouseId,
    })
  )
    .filter((m) => m.status === 'posted')
    .sort((a, b) =>
      a.effectiveDate !== b.effectiveDate
        ? a.effectiveDate.localeCompare(b.effectiveDate)
        : a.createdAt.localeCompare(b.createdAt)
    );

  const beforeTotalOutCostRial = movs.filter((m) => m.qtyDelta < 0).reduce((s, m) => s + m.totalCostRial, 0);

  // Replay FIFO chronologically
  type SimLayer = {
    id: string;
    m: AccInventoryMovement;
    remaining: number;
  };
  const simLayers: SimLayer[] = [];
  const simAllocs: Array<{
    id: string;
    outboundMovementId: string;
    layerId: string;
    qty: number;
    unitCost: number;
    totalCost: number;
  }> = [];
  const updatedOutMovs: Array<{
    movementId: string;
    movement: AccInventoryMovement;
    unitCostRial: number;
    totalCostRial: number;
    allocs: NonNullable<AccInventoryMovement['fifoAllocations']>;
  }> = [];

  let lastKnownUnitCostRial = 0;
  for (const m of movs) {
    if (m.qtyDelta > 0) {
      if (m.unitCostRial > 0) lastKnownUnitCostRial = roundRial(m.unitCostRial);
      simLayers.push({ id: genId('fifolay'), m, remaining: m.qtyDelta });
    } else if (m.qtyDelta < 0) {
      let need = Math.abs(m.qtyDelta);
      let cost = 0;
      const allocList: NonNullable<AccInventoryMovement['fifoAllocations']> = [];
      for (const l of simLayers) {
        if (need <= 0.00001) break;
        if (l.remaining <= 0.00001) continue;
        const take = roundQtyPrecision(Math.min(l.remaining, need), 4);
        const lineCost = roundRial(take * l.m.unitCostRial);
        l.remaining = roundQtyPrecision(l.remaining - take, 4);
        need = roundQtyPrecision(need - take, 4);
        cost += lineCost;
        if (l.m.unitCostRial > 0) lastKnownUnitCostRial = roundRial(l.m.unitCostRial);
        allocList.push({
          layerId: l.id,
          sourceDocNo: l.m.movementNo,
          effectiveDate: l.m.effectiveDate,
          allocatedQty: take,
          unitCostRial: l.m.unitCostRial,
          totalCostRial: lineCost,
        });
        simAllocs.push({
          id: genId('fifoal'),
          outboundMovementId: m.id,
          layerId: l.id,
          qty: take,
          unitCost: l.m.unitCostRial,
          totalCost: lineCost,
        });
      }
      const absOut = Math.abs(m.qtyDelta);
      const consumed = absOut - Math.max(0, need);
      const fallbackCost =
        consumed > 0
          ? roundRial(cost / consumed)
          : lastKnownUnitCostRial > 0
            ? lastKnownUnitCostRial
            : roundRial(m.unitCostRial || 0);
      if (need > 0.0001 && fallbackCost > 0) {
        cost += roundRial(need * fallbackCost);
      }
      const unitCostRial = absOut > 0 ? roundRial(cost / absOut) : fallbackCost;
      updatedOutMovs.push({
        movementId: m.id,
        movement: m,
        unitCostRial,
        totalCostRial: cost,
        allocs: allocList,
      });
    }
  }

  const afterTotalOutCostRial = updatedOutMovs.reduce((s, u) => s + u.totalCostRial, 0);
  const costDeltaRial = afterTotalOutCostRial - beforeTotalOutCostRial;
  const latestEffDate =
    movs.length > 0 ? movs[movs.length - 1].effectiveDate : undefined;
  const nowIso = new Date().toISOString();
  const { pg, pool } = await getOpsPool(branchId);

  if (!pg || !pool) {
    localOps.fifoLayers = localOps.fifoLayers.filter(
      (l) =>
        !(
          l.branchId === branchId &&
          l.periodId === periodId &&
          l.itemKind === payload.itemKind &&
          l.itemId === payload.itemId &&
          l.warehouseId === payload.warehouseId
        )
    );
    const outIds = new Set(updatedOutMovs.map((u) => u.movementId));
    localOps.fifoAllocations = localOps.fifoAllocations.filter((a) => !outIds.has(a.outboundMovementId));

    for (const l of simLayers) {
      localOps.fifoLayers.push({
        id: l.id,
        branchId,
        periodId,
        itemKind: l.m.itemKind,
        itemId: l.m.itemId,
        itemCode: l.m.itemCode,
        itemName: l.m.itemName,
        warehouseId: l.m.warehouseId,
        warehouseName: l.m.warehouseName,
        effectiveDate: l.m.effectiveDate,
        sourceMovementId: l.m.id,
        sourceType: l.m.sourceType,
        sourceId: l.m.sourceId,
        sourceDocNo: l.m.movementNo,
        initialQty: l.m.qtyDelta,
        remainingQty: l.remaining <= 0.00001 ? 0 : l.remaining,
        unit: l.m.unit,
        unitCostRial: l.m.unitCostRial,
        totalInitialCostRial: l.m.totalCostRial,
        status: l.remaining <= 0.00001 ? 'exhausted' : 'open',
        createdAt: l.m.createdAt,
        updatedAt: nowIso,
      });
    }
    for (const a of simAllocs) {
      localOps.fifoAllocations.push({
        id: a.id,
        branchId,
        periodId,
        outboundMovementId: a.outboundMovementId,
        layerId: a.layerId,
        allocatedQty: a.qty,
        unitCostRial: a.unitCost,
        totalCostRial: a.totalCost,
        createdAt: nowIso,
      });
    }
    for (const u of updatedOutMovs) {
      const target = localOps.inventoryMovements.find((m) => m.id === u.movementId);
      if (target) {
        target.unitCostRial = u.unitCostRial;
        target.totalCostRial = u.totalCostRial;
        target.fifoAllocations = u.allocs;
      }
      // Propagate rebuilt outbound cost to paired warehouse_transfer_in movement
      if (u.movement.movementType === 'warehouse_transfer_out' && u.movement.sourceId) {
        const pairIn = localOps.inventoryMovements.find(
          (m) =>
            m.branchId === branchId &&
            m.periodId === periodId &&
            m.movementType === 'warehouse_transfer_in' &&
            m.sourceId === u.movement.sourceId &&
            m.itemId === u.movement.itemId
        );
        if (pairIn) {
          pairIn.totalCostRial = u.totalCostRial;
          pairIn.unitCostRial = pairIn.qtyDelta > 0 ? roundRial(u.totalCostRial / pairIn.qtyDelta) : u.unitCostRial;
          const pairLayer = localOps.fifoLayers.find((l) => l.sourceMovementId === pairIn.id);
          if (pairLayer) {
            pairLayer.unitCostRial = pairIn.unitCostRial;
            pairLayer.totalInitialCostRial = pairIn.totalCostRial;
          }
        }
      }
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM acc_inventory_fifo_allocations
         WHERE layer_id IN (
           SELECT id FROM acc_inventory_fifo_layers
           WHERE branch_id = $1 AND period_id = $2 AND item_kind = $3 AND item_id = $4 AND warehouse_id = $5
         )`,
        [branchId, periodId, payload.itemKind, payload.itemId, payload.warehouseId]
      );
      await client.query(
        `DELETE FROM acc_inventory_fifo_layers
         WHERE branch_id = $1 AND period_id = $2 AND item_kind = $3 AND item_id = $4 AND warehouse_id = $5`,
        [branchId, periodId, payload.itemKind, payload.itemId, payload.warehouseId]
      );
      for (const l of simLayers) {
        await client.query(
          `INSERT INTO acc_inventory_fifo_layers (
             id, branch_id, period_id, item_kind, item_id, item_code, item_name,
             warehouse_id, warehouse_name, effective_date, source_movement_id, source_type,
             source_id, source_doc_no, initial_qty, remaining_qty, unit, unit_cost_rial,
             total_initial_cost_rial, status, created_at, updated_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21::timestamptz,NOW())`,
          [
            l.id,
            branchId,
            periodId,
            l.m.itemKind,
            l.m.itemId,
            l.m.itemCode,
            l.m.itemName,
            l.m.warehouseId,
            l.m.warehouseName,
            l.m.effectiveDate,
            l.m.id,
            l.m.sourceType,
            l.m.sourceId,
            l.m.movementNo,
            l.m.qtyDelta,
            l.remaining <= 0.00001 ? 0 : l.remaining,
            l.m.unit,
            l.m.unitCostRial,
            l.m.totalCostRial,
            l.remaining <= 0.00001 ? 'exhausted' : 'open',
            l.m.createdAt || nowIso,
          ]
        );
      }
      for (const a of simAllocs) {
        await client.query(
          `INSERT INTO acc_inventory_fifo_allocations (
             id, branch_id, period_id, outbound_movement_id, layer_id, allocated_qty, unit_cost_rial, total_cost_rial, created_at
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW())`,
          [a.id, branchId, periodId, a.outboundMovementId, a.layerId, a.qty, a.unitCost, a.totalCost]
        );
      }
      for (const u of updatedOutMovs) {
        await client.query(
          `UPDATE acc_inventory_movements
           SET unit_cost_rial = $1, total_cost_rial = $2, fifo_allocations_json = $3::jsonb
           WHERE id = $4 AND branch_id = $5`,
          [u.unitCostRial, u.totalCostRial, JSON.stringify(u.allocs), u.movementId, branchId]
        );
        if (u.movement.movementType === 'warehouse_transfer_out' && u.movement.sourceId) {
          const pairRes = await client.query(
            `UPDATE acc_inventory_movements
             SET total_cost_rial = $1,
                 unit_cost_rial = CASE WHEN qty_delta > 0 THEN ROUND($1::numeric / qty_delta::numeric) ELSE $2 END
             WHERE branch_id = $3 AND period_id = $4 AND movement_type = 'warehouse_transfer_in'
               AND source_id = $5 AND item_id = $6
             RETURNING id, unit_cost_rial, total_cost_rial`,
            [u.totalCostRial, u.unitCostRial, branchId, periodId, u.movement.sourceId, u.movement.itemId]
          );
          for (const pr of pairRes.rows) {
            await client.query(
              `UPDATE acc_inventory_fifo_layers
               SET unit_cost_rial = $1, total_initial_cost_rial = $2, updated_at = NOW()
               WHERE source_movement_id = $3 AND branch_id = $4`,
              [roundRial(pr.unit_cost_rial), roundRial(pr.total_cost_rial), pr.id, branchId]
            );
          }
        }
      }

      if (costDeltaRial !== 0 && latestEffDate) {
        const accounts = await ensureAccountsForBranch(branchId, actor);
        const settings = await getInventorySettings(branchId, periodId);
        const invAcc = findAccountByCodeOrId(
          accounts,
          payload.itemKind === 'item' ? settings.inventoryRawAccountId : settings.inventoryFinishedAccountId,
          payload.itemKind === 'item' ? ['1301', '1303'] : ['1303', '1301']
        );
        const cogsAcc = findAccountByCodeOrId(accounts, settings.cogsAccountId, ['6101', '6102']);
        if (invAcc && cogsAcc && invAcc.id !== cogsAcc.id) {
          const absDelta = Math.abs(roundRial(costDeltaRial));
          const drAcc = costDeltaRial > 0 ? cogsAcc : invAcc;
          const crAcc = costDeltaRial > 0 ? invAcc : cogsAcc;
          const desc = `سند تعدیل بازمحاسبه FIFO (${payload.itemId}) — ${cleanReason}`;
          const { voucher } = await createOrUpdateJournalVoucher(
            branchId,
            periodId,
            {
              voucherDate: latestEffDate,
              effectiveDate: latestEffDate,
              voucherType: 'normal',
              description: desc,
              referenceNo: `FIFO-${payload.itemId}`,
              sourceSystem: 'erp',
              sourceType: 'fifo_recalculation',
              sourceDocumentId: `${payload.itemKind}:${payload.itemId}:${payload.warehouseId}`,
              sourceKey: `fifo_recalc:${branchId}:${periodId}:${payload.itemId}:${Date.now()}`,
              lines: [
                { accountId: drAcc.id, warehouseId: payload.warehouseId, itemId: payload.itemId, debit: absDelta, credit: 0, description: desc },
                { accountId: crAcc.id, warehouseId: payload.warehouseId, itemId: payload.itemId, debit: 0, credit: absDelta, description: desc },
              ],
            },
            actor,
            { txClient: client }
          );
          await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
            allowSameUserSystemPost: true,
            txClient: client,
          });
        }
      }

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'fifo_recalculation',
    entityId: `${payload.itemKind}:${payload.itemId}:${payload.warehouseId}`,
    action: 'recalculate_fifo_layers',
    actor,
    details: {
      reason: cleanReason,
      rebuiltLayers: simLayers.length,
      rebuiltAllocations: simAllocs.length,
      beforeTotalOutCostRial,
      afterTotalOutCostRial,
      costDeltaRial,
    },
  });

  return {
    rebuiltLayers: simLayers.length,
    rebuiltAllocations: simAllocs.length,
    beforeTotalOutCostRial,
    afterTotalOutCostRial,
    costDeltaRial,
  };
}

/**
 * Full Inventory Kardex with running beforeQty / inQty / outQty / afterQty / runningValueRial
 * and complete filters.
 */
export async function getInventoryKardex(
  branchId: string,
  periodId: string,
  filters?: {
    itemKind?: 'item' | 'product';
    itemId?: string;
    warehouseId?: string;
    movementType?: InventoryMovementType;
    dateFrom?: string;
    dateTo?: string;
    asOfDate?: string;
    docNo?: string;
    createdBy?: string;
  }
): Promise<{
  rows: InventoryKardexRow[];
  totalInQty: number;
  totalOutQty: number;
  totalInValueRial: number;
  totalOutValueRial: number;
}> {
  // Always compute running balance chronologically up to asOfDate/dateTo per (itemKind, itemId, warehouseId)
  const allMovs = (
    await listInventoryMovements(branchId, periodId, {
      itemKind: filters?.itemKind,
      itemId: filters?.itemId,
      warehouseId: filters?.warehouseId,
      asOfDate: filters?.asOfDate || filters?.dateTo,
    })
  )
    .filter((m) => m.status === 'posted')
    .sort((a, b) =>
      a.effectiveDate !== b.effectiveDate
        ? a.effectiveDate.localeCompare(b.effectiveDate)
        : a.createdAt.localeCompare(b.createdAt)
    );

  const runningQtyMap = new Map<string, number>();
  const runningValMap = new Map<string, number>();
  const kardex: InventoryKardexRow[] = [];

  const normFrom = filters?.dateFrom ? normalizeAccountingJalaliDate(filters.dateFrom) : null;
  const docNeedle = filters?.docNo ? filters.docNo.trim().toLowerCase() : '';
  const userNeedle = filters?.createdBy ? filters.createdBy.trim().toLowerCase() : '';

  for (const m of allMovs) {
    const key = `${m.itemKind}:${m.itemId}:${m.warehouseId}`;
    const beforeQty = roundQtyPrecision(runningQtyMap.get(key) || 0, 4);
    const beforeVal = runningValMap.get(key) || 0;
    const inQty = m.qtyDelta > 0 ? roundQtyPrecision(m.qtyDelta, 4) : 0;
    const outQty = m.qtyDelta < 0 ? roundQtyPrecision(Math.abs(m.qtyDelta), 4) : 0;
    const afterQty = roundQtyPrecision(beforeQty + inQty - outQty, 4);
    const runningValueRial = Math.max(0, roundRial(beforeVal + (inQty > 0 ? m.totalCostRial : -m.totalCostRial)));

    runningQtyMap.set(key, afterQty);
    runningValMap.set(key, runningValueRial);

    if (normFrom && m.effectiveDate < normFrom) continue;
    if (filters?.movementType && m.movementType !== filters.movementType) continue;
    if (
      docNeedle &&
      !m.movementNo.toLowerCase().includes(docNeedle) &&
      !m.sourceId.toLowerCase().includes(docNeedle) &&
      !String(m.journalVoucherNo || '').toLowerCase().includes(docNeedle)
    ) {
      continue;
    }
    if (userNeedle && !m.createdBy.toLowerCase().includes(userNeedle)) continue;

    kardex.push({
      id: m.id,
      movementNo: m.movementNo,
      effectiveDate: m.effectiveDate,
      createdAt: m.createdAt,
      movementType: m.movementType,
      itemKind: m.itemKind,
      itemId: m.itemId,
      itemCode: m.itemCode,
      itemName: m.itemName,
      warehouseId: m.warehouseId,
      warehouseName: m.warehouseName,
      unit: m.unit,
      enteredUnit: m.enteredUnit,
      enteredQty: m.enteredQty,
      conversionFactor: m.conversionFactor,
      beforeQty,
      inQty,
      outQty,
      afterQty,
      unitCostRial: m.unitCostRial,
      totalCostRial: m.totalCostRial,
      runningValueRial,
      fifoAllocations: m.fifoAllocations || [],
      sourceType: m.sourceType,
      sourceId: m.sourceId,
      journalVoucherId: m.journalVoucherId,
      journalVoucherNo: m.journalVoucherNo,
      status: m.status,
      reason: m.reason,
      createdBy: m.createdBy,
    });
  }

  return {
    rows: kardex.reverse(),
    totalInQty: roundQtyPrecision(kardex.reduce((s, r) => s + r.inQty, 0), 4),
    totalOutQty: roundQtyPrecision(kardex.reduce((s, r) => s + r.outQty, 0), 4),
    totalInValueRial: kardex.reduce((s, r) => s + (r.inQty > 0 ? r.totalCostRial : 0), 0),
    totalOutValueRial: kardex.reduce((s, r) => s + (r.outQty > 0 ? r.totalCostRial : 0), 0),
  };
}

/**
 * Physical Stock Count supporting entry in Main Unit OR Purchase Unit with exact conversion snapshot.
 */
export async function postStockCountWithUnitConversion(
  branchId: string,
  periodId: string,
  payload: {
    itemKind: 'item' | 'product';
    itemId: string;
    itemCode?: string;
    itemName: string;
    warehouseId: string;
    warehouseName?: string;
    enteredQty: number;
    enteredUnit: string;
    conversionFactor: number; // baseQty = enteredQty * conversionFactor
    baseUnit: string;
    unitCostRial?: number;
    effectiveDate: string;
    reason: string;
    postToGl?: boolean;
  },
  actor: AuthUserLike
): Promise<{
  systemQty: number;
  countedBaseQty: number;
  varianceQty: number;
  movement: AccInventoryMovement | null;
}> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('تأیید نهایی تعدیل انبارگردانی و ثبت سند کسری/اضافی فقط برای مدیر یا تاییدکننده مجاز است.');
  }
  const enteredQty = roundQtyPrecision(Number(payload.enteredQty), 4);
  const factor = roundQtyPrecision(Number(payload.conversionFactor || 1), 6);
  if (enteredQty < 0) throw new Error('مقدار شمارش فیزیکی نمی‌تواند منفی باشد.');
  if (!(factor > 0)) throw new Error('ضریب تبدیل واحد شمارش باید بزرگ‌تر از صفر باشد.');
  const cleanReason = clampStr(payload.reason, 400);
  if (!cleanReason) throw new Error('ثبت علت مغایرت انبارگردانی الزامی است.');

  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ انبارگردانی'
  );
  const countedBaseQty = roundQtyPrecision(enteredQty * factor, 4);

  const bals = await getInventoryBalances(branchId, periodId, {
    warehouseId: payload.warehouseId,
    itemKind: payload.itemKind,
    asOfDate: effDate,
  });
  const cur = bals.rows.find((r) => r.itemId === payload.itemId);
  const systemQty = cur ? cur.endingQty : 0;
  const varianceQty = roundQtyPrecision(countedBaseQty - systemQty, 4);

  if (Math.abs(varianceQty) < 0.0001) {
    return { systemQty, countedBaseQty, varianceQty: 0, movement: null };
  }

  const { docNo } = await allocateFormattedDocumentNumber(branchId, periodId, 'stock_count');
  const movementType: InventoryMovementType = varianceQty > 0 ? 'stock_count_overage' : 'stock_count_shortage';
  const res = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType,
      itemKind: payload.itemKind,
      itemId: payload.itemId,
      itemCode: payload.itemCode || '',
      itemName: payload.itemName,
      warehouseId: payload.warehouseId,
      warehouseName: payload.warehouseName || payload.warehouseId,
      qty: Math.abs(varianceQty),
      unit: payload.baseUnit,
      enteredUnit: payload.enteredUnit,
      enteredQty,
      conversionFactor: factor,
      unitCostRial: payload.unitCostRial || cur?.weightedAvgUnitCostRial || 0,
      effectiveDate: effDate,
      sourceType: 'stock_count',
      sourceId: docNo,
      sourceKey: `stk:${branchId}:${periodId}:${docNo}`,
      reason: `${cleanReason} | شمارش: ${enteredQty} ${payload.enteredUnit} (= ${countedBaseQty} ${payload.baseUnit})، سیستم: ${systemQty}`,
      postToGl: payload.postToGl !== false,
      customMovementNo: docNo,
    },
    actor
  );

  return { systemQty, countedBaseQty, varianceQty, movement: res.movement };
}

/**
 * Bulk inventory movement actions (independent per-movement execution & per-row error report).
 */
export async function bulkProcessInventoryMovements(
  branchId: string,
  periodId: string,
  payload: {
    action: 'post_gl' | 'reverse_gl' | 'reverse';
    movementIds: string[];
    reason?: string;
    effectiveDate?: string;
  },
  actor: AuthUserLike
): Promise<BulkOperationReport> {
  const uniqueIds = Array.from(new Set((payload.movementIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
  const allMovs = await listInventoryMovements(branchId, periodId);
  const movMap = new Map(allMovs.map((m) => [m.id, m]));
  const results: BulkOperationReport['results'] = [];

  const accounts = await ensureAccountsForBranch(branchId, actor);
  const invSettings = await getInventorySettings(branchId, periodId);
  const invRawAcc = findAccountByCodeOrId(accounts, invSettings.inventoryRawAccountId, ['1301']);
  const invFinAcc =
    findAccountByCodeOrId(accounts, invSettings.inventoryFinishedAccountId, ['1303']) || invRawAcc;
  const cogsAcc = findAccountByCodeOrId(accounts, invSettings.cogsAccountId, ['5101']);
  const adjAcc =
    findAccountByCodeOrId(accounts, invSettings.shrinkageAccountId || invSettings.wasteLossAccountId, ['5202', '5201']) ||
    cogsAcc;
  const apAcc = findAccountByCodeOrId(accounts, null, ['2101']) || adjAcc;

  for (const id of uniqueIds) {
    const mov = movMap.get(id);
    try {
      if (!mov) throw new Error('گردش انبار یافت نشد.');
      if (payload.action === 'post_gl') {
        if (mov.status === 'reversed') throw new Error('گردش برگشت‌خورده قابل صدور سند نیست.');
        if (mov.journalVoucherId) throw new Error(`سند حسابداری قبلاً صادر شده است (شماره ${mov.journalVoucherNo || mov.journalVoucherId}).`);
        const amount = roundRial(Math.abs(mov.totalCostRial || 0));
        if (amount <= 0) throw new Error('مبلغ ریالی این گردش صفر است؛ ابتدا بهای واحد آن را اصلاح کنید.');
        const invAcc = mov.itemKind === 'product' ? invFinAcc : invRawAcc;
        const counterAcc =
          mov.qtyDelta > 0
            ? mov.movementType === 'purchase_receipt'
              ? apAcc
              : adjAcc
            : mov.movementType === 'sale_issue' || mov.movementType === 'production_consumption'
              ? cogsAcc
              : adjAcc;
        if (!invAcc || !counterAcc) throw new Error('حساب‌های انبار یا طرف مقابل در کدینگ تعریف نشده‌اند.');
        const isIn = mov.qtyDelta > 0;
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: mov.effectiveDate,
            effectiveDate: mov.effectiveDate,
            voucherType: 'normal',
            description: `سند حسابداری گردش انبار ${mov.movementNo} — ${mov.itemName}`,
            referenceNo: mov.movementNo,
            sourceSystem: 'erp',
            sourceType: isIn ? 'inventory_inbound' : 'inventory_outbound',
            sourceDocumentId: mov.id,
            sourceKey: `inv_mov_gl:${mov.id}`,
            lines: [
              {
                accountId: isIn ? invAcc.id : counterAcc.id,
                debit: amount,
                credit: 0,
                description: `${isIn ? 'ورود' : 'خروج'} ${mov.itemName} (${mov.movementNo})`,
              },
              {
                accountId: isIn ? counterAcc.id : invAcc.id,
                debit: 0,
                credit: amount,
                description: `طرف مقابل گردش انبار ${mov.movementNo}`,
              },
            ],
          },
          actor
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
        });
        const { pg, pool } = await getOpsPool(branchId);
        if (!pg || !pool) {
          const hit = localOps.inventoryMovements.find((x) => x.id === mov.id);
          if (hit) {
            hit.journalVoucherId = posted.id;
            hit.journalVoucherNo = String(posted.voucherNo);
          }
        } else {
          await pool.query(
            `UPDATE acc_inventory_movements SET journal_voucher_id = $1, journal_voucher_no = $2 WHERE id = $3 AND branch_id = $4`,
            [posted.id, String(posted.voucherNo), mov.id, branchId]
          );
        }
        results.push({ id, docNo: `${mov.movementNo} → سند ${posted.voucherNo}`, ok: true });
      } else if (payload.action === 'reverse_gl') {
        if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
          throw new Error('برگشت سند حسابداری گردش انبار فقط برای مدیر یا تاییدکننده مجاز است.');
        }
        if (!mov.journalVoucherId) throw new Error('این گردش هنوز سند حسابداری ندارد.');
        const cleanReason = clampStr(payload.reason || 'برگشت گروهی سند حسابداری گردش انبار', 300);
        const revDate = payload.effectiveDate || mov.effectiveDate;
        await reversePostedVoucher(
          branchId,
          periodId,
          mov.journalVoucherId,
          `برگشت سند گردش ${mov.movementNo}: ${cleanReason}`,
          revDate,
          actor
        );
        const { pg, pool } = await getOpsPool(branchId);
        if (!pg || !pool) {
          const hit = localOps.inventoryMovements.find((x) => x.id === mov.id);
          if (hit) {
            hit.journalVoucherId = null;
            hit.journalVoucherNo = null;
          }
        } else {
          await pool.query(
            `UPDATE acc_inventory_movements SET journal_voucher_id = NULL, journal_voucher_no = NULL WHERE id = $1 AND branch_id = $2`,
            [mov.id, branchId]
          );
        }
        results.push({ id, docNo: mov.movementNo, ok: true });
      } else if (payload.action === 'reverse') {
        if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
          throw new Error('برگشت گروهی گردش انبار فقط برای مدیر یا تاییدکننده مجاز است.');
        }
        if (mov.status === 'reversed') throw new Error('این گردش قبلاً برگشت خورده است.');
        const cleanReason = clampStr(payload.reason || 'برگشت گروهی گردش انبار', 300);
        const revDate = payload.effectiveDate || mov.effectiveDate;

        // Post exact offsetting movement instead of physical delete
        const oppositeType: InventoryMovementType =
          mov.qtyDelta > 0 ? 'internal_consumption' : 'stock_count_overage';
        const revMov = await postInventoryMovement(
          branchId,
          periodId,
          {
            movementType: oppositeType,
            itemKind: mov.itemKind,
            itemId: mov.itemId,
            itemCode: mov.itemCode,
            itemName: mov.itemName,
            warehouseId: mov.warehouseId,
            warehouseName: mov.warehouseName,
            qty: Math.abs(mov.qtyDelta),
            unit: mov.unit,
            unitCostRial: mov.unitCostRial,
            effectiveDate: revDate,
            sourceType: 'movement_reversal',
            sourceId: mov.id,
            sourceKey: `rev_mov:${mov.id}`,
            reason: `برگشت ${mov.movementNo}: ${cleanReason}`,
            postToGl: false,
          },
          actor
        );
        if (mov.journalVoucherId) {
          await reversePostedVoucher(
            branchId,
            periodId,
            mov.journalVoucherId,
            `برگشت سند گردش ${mov.movementNo}: ${cleanReason}`,
            revDate,
            actor
          );
        }
        const { pg, pool } = await getOpsPool(branchId);
        if (!pg || !pool) {
          const hit = localOps.inventoryMovements.find((x) => x.id === mov.id);
          if (hit) {
            hit.status = 'reversed';
            hit.reversedByMovementId = revMov.movement.id;
          }
        } else {
          await pool.query(
            `UPDATE acc_inventory_movements SET status = 'reversed', reversed_by_movement_id = $1 WHERE id = $2 AND branch_id = $3`,
            [revMov.movement.id, mov.id, branchId]
          );
        }
        results.push({ id, docNo: mov.movementNo, ok: true });
      } else {
        throw new Error('عملیات گروهی پشتیبانی نمی‌شود.');
      }
    } catch (err: any) {
      results.push({ id, docNo: mov?.movementNo || id, ok: false, error: err?.message || 'خطا در عملیات' });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    action: payload.action,
    totalRequested: uniqueIds.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

/**
 * Bulk Purchase Invoice actions (post/finalize GL, reverse finalized, or delete draft).
 */
export async function bulkProcessPurchaseInvoices(
  branchId: string,
  periodId: string,
  payload: {
    action: 'post_gl' | 'reverse' | 'delete_draft';
    invoiceIds: string[];
    reason?: string;
    effectiveDate?: string;
  },
  actor: AuthUserLike
): Promise<BulkOperationReport> {
  const uniqueIds = Array.from(new Set((payload.invoiceIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
  const all = await listPurchaseInvoices(branchId, periodId);
  const invMap = new Map(all.map((x) => [x.id, x]));
  const results: BulkOperationReport['results'] = [];

  for (const id of uniqueIds) {
    const inv = invMap.get(id);
    try {
      if (!inv) throw new Error('فاکتور خرید یافت نشد.');
      if (payload.action === 'delete_draft') {
        await deleteDraftPurchaseInvoice(branchId, periodId, id, actor);
        results.push({ id, docNo: inv.docNo, ok: true });
      } else if (payload.action === 'reverse') {
        if (inv.status !== 'finalized') throw new Error('فقط فاکتور خرید قطعی قابل صدور سند برگشت است.');
        const res = await reversePurchaseInvoice(
          branchId,
          periodId,
          id,
          payload.reason || 'برگشت گروهی فاکتور خرید',
          payload.effectiveDate || inv.effectiveDate,
          actor
        );
        results.push({ id, docNo: `${inv.docNo}${res.reversalVoucherNo ? ` (برگشت ${res.reversalVoucherNo})` : ''}`, ok: true });
      } else if (payload.action === 'post_gl') {
        if (inv.status === 'reversed') throw new Error('فاکتور برگشت‌خورده قابل صدور سند نیست.');
        if (inv.journalVoucherId) {
          throw new Error(`سند حسابداری قبلاً صادر شده است (شماره ${inv.journalVoucherNo || inv.journalVoucherId}).`);
        }
        const accounts = await ensureAccountsForBranch(branchId, actor);
        const invSettings = await getInventorySettings(branchId, periodId);
        const invRawAcc = findAccountByCodeOrId(accounts, invSettings.inventoryRawAccountId, ['1301']);
        const apAcc = findAccountByCodeOrId(accounts, null, ['2101']);
        const vatAcc = findAccountByCodeOrId(accounts, null, ['1401', '1402']);
        if (!invRawAcc || !apAcc) throw new Error('حساب موجودی کالا (1301) یا حساب‌های پرداختنی (2101) یافت نشد.');
        const lines: Array<{ accountId: string; subledgerId?: string | null; debit: number; credit: number; description: string }> = [];
        if (inv.inventoryCostTotalRial > 0) {
          lines.push({
            accountId: invRawAcc.id,
            debit: inv.inventoryCostTotalRial,
            credit: 0,
            description: `موجودی خرید فاکتور ${inv.docNo} (${inv.supplierName})`,
          });
        }
        if (inv.creditableVatRial > 0 && vatAcc) {
          lines.push({
            accountId: vatAcc.id,
            debit: inv.creditableVatRial,
            credit: 0,
            description: `مالیات خرید قابل اعتبار فاکتور ${inv.docNo}`,
          });
        }
        const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
        if (totalDebit <= 0) throw new Error('مبلغ ریالی فاکتور برای صدور سند صفر است.');
        lines.push({
          accountId: apAcc.id,
          subledgerId: inv.supplierSubledgerId || null,
          debit: 0,
          credit: totalDebit,
          description: `بستانکار تأمین‌کننده ${inv.supplierName} — فاکتور ${inv.docNo}`,
        });
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: inv.effectiveDate,
            effectiveDate: inv.effectiveDate,
            voucherType: 'normal',
            description: `سند خرید رسمی ${inv.docNo} — ${inv.supplierName}`,
            referenceNo: inv.vendorInvoiceNo || inv.docNo,
            sourceSystem: 'erp',
            sourceType: 'purchase_invoice',
            sourceDocumentId: inv.id,
            sourceKey: `purch_inv_gl:${inv.id}`,
            lines,
          },
          actor
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
        });
        const { pg, pool } = await getOpsPool(branchId);
        const nowIso = new Date().toISOString();
        if (!pg || !pool) {
          const hit = localSuite.purchaseInvoices.find((x) => x.id === inv.id);
          if (hit) {
            hit.status = 'finalized';
            hit.journalVoucherId = posted.id;
            hit.journalVoucherNo = String(posted.voucherNo);
            hit.finalizedBy = hit.finalizedBy || actorName(actor);
            hit.finalizedAt = hit.finalizedAt || nowIso;
          }
        } else {
          await pool.query(
            `UPDATE erp_purchase_invoices
             SET status = 'finalized',
                 journal_voucher_id = $1,
                 journal_voucher_no = $2,
                 finalized_by = COALESCE(finalized_by, $3),
                 finalized_at = COALESCE(finalized_at, NOW()),
                 updated_at = NOW()
             WHERE id = $4 AND branch_id = $5`,
            [posted.id, String(posted.voucherNo), actorName(actor), inv.id, branchId]
          );
        }
        results.push({ id, docNo: `${inv.docNo} → سند ${posted.voucherNo}`, ok: true });
      } else {
        throw new Error('عملیات گروهی فاکتور خرید پشتیبانی نمی‌شود.');
      }
    } catch (err: any) {
      results.push({ id, docNo: inv?.docNo || id, ok: false, error: err?.message || 'خطا در عملیات' });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    action: payload.action,
    totalRequested: uniqueIds.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

/**
 * Bulk POS / Quick Sale Invoice actions (post missing GL/COGS or bulk void/return).
 */
export async function bulkProcessPosInvoices(
  branchId: string,
  periodId: string,
  payload: {
    action: 'post_gl' | 'void' | 'return';
    invoiceIds: string[];
    reason?: string;
    effectiveDate?: string;
  },
  actor: AuthUserLike
): Promise<BulkOperationReport> {
  const uniqueIds = Array.from(new Set((payload.invoiceIds || []).map((x) => String(x || '').trim()).filter(Boolean)));
  const all = await listPosInvoices(branchId, periodId);
  const invMap = new Map(all.map((x) => [x.id, x]));
  const results: BulkOperationReport['results'] = [];

  for (const id of uniqueIds) {
    const inv = invMap.get(id);
    try {
      if (!inv) throw new Error('فاکتور فروش صندوق یافت نشد.');
      if (payload.action === 'void' || payload.action === 'return') {
        await voidOrReturnPosInvoice(
          branchId,
          periodId,
          id,
          {
            action: payload.action,
            returnMode: 'full',
            reason: payload.reason || (payload.action === 'void' ? 'ابطال گروهی فاکتور فروش' : 'مرجوعی گروهی فاکتور فروش'),
            reversalDate: payload.effectiveDate || inv.saleDate,
          },
          actor
        );
        results.push({ id, docNo: inv.invoiceNo, ok: true });
      } else if (payload.action === 'post_gl') {
        if (inv.status !== 'finalized') throw new Error('فقط فاکتور فروش نهایی‌شده قابل صدور سند است.');
        if (inv.saleVoucherId) {
          throw new Error(`سند حسابداری فروش قبلاً صادر شده است (شماره ${inv.saleVoucherNo || inv.saleVoucherId}).`);
        }
        const accounts = await ensureAccountsForBranch(branchId, actor);
        const arAcc = findAccountByCodeOrId(accounts, null, ['1201']);
        const revAcc = findAccountByCodeOrId(accounts, null, ['4101']);
        const vatOutAcc = findAccountByCodeOrId(accounts, null, ['2201']);
        if (!arAcc || !revAcc) throw new Error('حساب دریافتنی (1201) یا درآمد فروش (4101) یافت نشد.');
        const netTotal = roundRial(inv.netTotal || 0);
        const vatTotal = roundRial(inv.vatTotal || 0);
        const netSales = Math.max(0, netTotal - vatTotal);
        if (netTotal <= 0) throw new Error('مبلغ فاکتور صفر است.');
        const saleLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = [
          { accountId: arAcc.id, debit: netTotal, credit: 0, description: `بدهکار فروش صندوقی ${inv.invoiceNo}` },
        ];
        if (netSales > 0) {
          saleLines.push({ accountId: revAcc.id, debit: 0, credit: netSales, description: `درآمد فروش ${inv.invoiceNo}` });
        }
        if (vatTotal > 0 && vatOutAcc) {
          saleLines.push({ accountId: vatOutAcc.id, debit: 0, credit: vatTotal, description: `مالیات فروش ${inv.invoiceNo}` });
        }
        const { voucher } = await createOrUpdateJournalVoucher(
          branchId,
          periodId,
          {
            voucherDate: inv.saleDate,
            effectiveDate: inv.saleDate,
            voucherType: 'normal',
            description: `سند فروش صندوقی ${inv.invoiceNo} (${inv.customerName || 'مشتری عمومی'})`,
            referenceNo: inv.invoiceNo,
            sourceSystem: 'erp',
            sourceType: 'pos_sale',
            sourceDocumentId: inv.id,
            sourceKey: `pos_gl_sale:${inv.sourceKey || inv.id}`,
            lines: saleLines,
          },
          actor
        );
        const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
          allowSameUserSystemPost: true,
        });
        const { pg, pool } = await getOpsPool(branchId);
        if (!pg || !pool) {
          const hit = localOps.posInvoices.find((x) => x.id === inv.id);
          if (hit) {
            hit.saleVoucherId = posted.id;
            hit.saleVoucherNo = String(posted.voucherNo);
          }
        } else {
          await pool.query(
            `UPDATE pos_invoices SET sale_voucher_id = $1, sale_voucher_no = $2 WHERE id = $3 AND branch_id = $4`,
            [posted.id, String(posted.voucherNo), inv.id, branchId]
          );
        }
        results.push({ id, docNo: `${inv.invoiceNo} → سند ${posted.voucherNo}`, ok: true });
      } else {
        throw new Error('عملیات گروهی صندوق فروش پشتیبانی نمی‌شود.');
      }
    } catch (err: any) {
      results.push({ id, docNo: inv?.invoiceNo || id, ok: false, error: err?.message || 'خطا در عملیات' });
    }
  }

  const succeeded = results.filter((r) => r.ok).length;
  return {
    action: payload.action,
    totalRequested: uniqueIds.length,
    succeeded,
    failed: results.length - succeeded,
    results,
  };
}

// ============================================================================
// 4. REAL PRODUCTION ORDERS, EXECUTION & GL BATCHES (Phase 4)
// ============================================================================

function mapProductionOrderRow(r: any): ErpProductionOrderRecord {
  return {
    id: r.id,
    orderNo: r.order_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    orderType: r.order_type,
    status: r.status,
    plannedDate: r.planned_date,
    actualDate: r.actual_date || null,
    productKind: r.product_kind || 'product',
    productId: r.product_id,
    productCode: r.product_code || '',
    productName: r.product_name,
    plannedQty: Number(r.planned_qty || 0),
    unit: r.unit || 'عدد',
    sourceWarehouseId: r.source_warehouse_id,
    sourceWarehouseName: r.source_warehouse_name || '',
    destWarehouseId: r.dest_warehouse_id,
    destWarehouseName: r.dest_warehouse_name || '',
    departmentId: r.department_id || null,
    departmentName: r.department_name || null,
    assigneeName: r.assignee_name || null,
    dailyPlanRefId: r.daily_plan_ref_id || null,
    formulaVersionLabel: r.formula_version_label || 'v1',
    bomSnapshot: Array.isArray(r.bom_snapshot_json) ? r.bom_snapshot_json : [],
    actualConsumptions: Array.isArray(r.actual_consumptions_json) ? r.actual_consumptions_json : [],
    returnedMaterials: Array.isArray(r.returned_materials_json) ? r.returned_materials_json : [],
    output: (r.output_json && typeof r.output_json === 'object' ? r.output_json : {}) as any,
    directLaborRial: roundRial(r.direct_labor_rial),
    productionOverheadRial: roundRial(r.production_overhead_rial),
    actualMaterialCostRial: roundRial(r.actual_material_cost_rial),
    totalProductionCostRial: roundRial(r.total_production_cost_rial),
    unitProductionCostRial: roundRial(r.unit_production_cost_rial),
    varianceNote: r.variance_note || null,
    notes: r.notes || '',
    glPostingStatus: r.gl_posting_status || 'pending',
    consumptionVoucherId: r.consumption_voucher_id || null,
    consumptionVoucherNo: r.consumption_voucher_no || null,
    completionVoucherId: r.completion_voucher_id || null,
    completionVoucherNo: r.completion_voucher_no || null,
    productionGlBatchId: r.production_gl_batch_id || null,
    sourceKey: r.source_key,
    history: Array.isArray(r.history_json) ? r.history_json : [],
    createdBy: r.created_by,
    approvedBy: r.approved_by || null,
    approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
    completedBy: r.completed_by || null,
    completedAt: r.completed_at ? new Date(r.completed_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function saveProductionOrderRecord(branchId: string, rec: ErpProductionOrderRecord): Promise<void> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localSuite.productionOrders.findIndex((x) => x.id === rec.id);
    if (idx >= 0) localSuite.productionOrders[idx] = rec;
    else localSuite.productionOrders.push(rec);
    return;
  }
  await pool.query(
    `INSERT INTO erp_production_orders (
       id, order_no, branch_id, period_id, order_type, status, planned_date, actual_date,
       product_kind, product_id, product_code, product_name, planned_qty, unit,
       source_warehouse_id, source_warehouse_name, dest_warehouse_id, dest_warehouse_name,
       department_id, department_name, assignee_name, daily_plan_ref_id, formula_version_label,
       bom_snapshot_json, actual_consumptions_json, returned_materials_json, output_json,
       direct_labor_rial, production_overhead_rial, actual_material_cost_rial,
       total_production_cost_rial, unit_production_cost_rial, variance_note, notes,
       gl_posting_status, consumption_voucher_id, consumption_voucher_no,
       completion_voucher_id, completion_voucher_no, production_gl_batch_id,
       source_key, history_json, created_by, approved_by, approved_at, completed_by,
       completed_at, created_at, updated_at
     ) VALUES (
       $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,
       $24::jsonb,$25::jsonb,$26::jsonb,$27::jsonb,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,
       $38,$39,$40,$41,$42::jsonb,$43,$44,$45,$46,$47,NOW(),NOW()
     )
     ON CONFLICT (id) DO UPDATE SET
       status = EXCLUDED.status,
       actual_date = EXCLUDED.actual_date,
       planned_qty = EXCLUDED.planned_qty,
       actual_consumptions_json = EXCLUDED.actual_consumptions_json,
       returned_materials_json = EXCLUDED.returned_materials_json,
       output_json = EXCLUDED.output_json,
       direct_labor_rial = EXCLUDED.direct_labor_rial,
       production_overhead_rial = EXCLUDED.production_overhead_rial,
       actual_material_cost_rial = EXCLUDED.actual_material_cost_rial,
       total_production_cost_rial = EXCLUDED.total_production_cost_rial,
       unit_production_cost_rial = EXCLUDED.unit_production_cost_rial,
       variance_note = EXCLUDED.variance_note,
       notes = EXCLUDED.notes,
       gl_posting_status = EXCLUDED.gl_posting_status,
       consumption_voucher_id = EXCLUDED.consumption_voucher_id,
       consumption_voucher_no = EXCLUDED.consumption_voucher_no,
       completion_voucher_id = EXCLUDED.completion_voucher_id,
       completion_voucher_no = EXCLUDED.completion_voucher_no,
       production_gl_batch_id = EXCLUDED.production_gl_batch_id,
       history_json = EXCLUDED.history_json,
       approved_by = EXCLUDED.approved_by,
       approved_at = EXCLUDED.approved_at,
       completed_by = EXCLUDED.completed_by,
       completed_at = EXCLUDED.completed_at,
       updated_at = NOW()`,
    [
      rec.id,
      rec.orderNo,
      rec.branchId,
      rec.periodId,
      rec.orderType,
      rec.status,
      rec.plannedDate,
      rec.actualDate,
      rec.productKind,
      rec.productId,
      rec.productCode,
      rec.productName,
      rec.plannedQty,
      rec.unit,
      rec.sourceWarehouseId,
      rec.sourceWarehouseName,
      rec.destWarehouseId,
      rec.destWarehouseName,
      rec.departmentId,
      rec.departmentName,
      rec.assigneeName,
      rec.dailyPlanRefId,
      rec.formulaVersionLabel,
      JSON.stringify(rec.bomSnapshot),
      JSON.stringify(rec.actualConsumptions),
      JSON.stringify(rec.returnedMaterials),
      JSON.stringify(rec.output),
      rec.directLaborRial,
      rec.productionOverheadRial,
      rec.actualMaterialCostRial,
      rec.totalProductionCostRial,
      rec.unitProductionCostRial,
      rec.varianceNote,
      rec.notes,
      rec.glPostingStatus,
      rec.consumptionVoucherId,
      rec.consumptionVoucherNo,
      rec.completionVoucherId,
      rec.completionVoucherNo,
      rec.productionGlBatchId,
      rec.sourceKey,
      JSON.stringify(rec.history),
      rec.createdBy,
      rec.approvedBy,
      rec.approvedAt,
      rec.completedBy,
      rec.completedAt,
    ]
  );
}

export async function listProductionOrders(
  branchId: string,
  periodId: string,
  filters?: { status?: string; dateFrom?: string; dateTo?: string; productId?: string }
): Promise<ErpProductionOrderRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  let rows: ErpProductionOrderRecord[];
  if (!pg || !pool) {
    rows = localSuite.productionOrders
      .filter((x) => x.branchId === branchId && x.periodId === periodId)
      .sort((a, b) => b.plannedDate.localeCompare(a.plannedDate) || b.createdAt.localeCompare(a.createdAt));
  } else {
    const res = await pool.query(
      `SELECT * FROM erp_production_orders
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY planned_date DESC, created_at DESC`,
      [branchId, periodId]
    );
    rows = res.rows.map(mapProductionOrderRow);
  }
  if (filters?.status) rows = rows.filter((x) => x.status === filters.status);
  if (filters?.productId) rows = rows.filter((x) => x.productId === filters.productId);
  if (filters?.dateFrom) rows = rows.filter((x) => x.plannedDate >= filters.dateFrom!);
  if (filters?.dateTo) rows = rows.filter((x) => x.plannedDate <= filters.dateTo!);
  return rows;
}

export async function createProductionOrder(
  branchId: string,
  periodId: string,
  payload: {
    orderType?: 'manual' | 'sales_suggestion' | 'daily_plan_link';
    plannedDate: string;
    productKind?: 'product' | 'wip';
    productId: string;
    productCode?: string;
    productName: string;
    plannedQty: number;
    unit?: string;
    sourceWarehouseId: string;
    sourceWarehouseName?: string;
    destWarehouseId: string;
    destWarehouseName?: string;
    departmentId?: string | null;
    departmentName?: string | null;
    assigneeName?: string | null;
    dailyPlanRefId?: string | null;
    formulaVersionLabel?: string;
    bomSnapshot: ProductionBomLineSnapshot[];
    notes?: string;
    sourceKey?: string;
  },
  actor: AuthUserLike
): Promise<{ order: ErpProductionOrderRecord; alreadyExisted: boolean }> {
  const plannedDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.plannedDate,
    'تاریخ برنامه‌ریزی سفارش تولید'
  );
  const plannedQty = roundQtyPrecision(Number(payload.plannedQty || 0), 4);
  if (!(plannedQty > 0)) throw new Error('مقدار برنامه‌ریزی تولید باید بزرگ‌تر از صفر باشد.');
  if (!payload.productId || !payload.productName) throw new Error('انتخاب محصول/نیمه‌ساخته الزامی است.');
  if (!payload.sourceWarehouseId || !payload.destWarehouseId) {
    throw new Error('تعیین انبار مواد اولیه (مبدا) و انبار محصول (مقصد) الزامی است.');
  }

  const sourceKey = clampStr(payload.sourceKey || `prd:${branchId}:${periodId}:${crypto.randomUUID()}`, 200);
  const existing = (await listProductionOrders(branchId, periodId)).find((x) => x.sourceKey === sourceKey);
  if (existing) return { order: existing, alreadyExisted: true };

  const { docNo: orderNo } = await allocateFormattedDocumentNumber(branchId, periodId, 'production_order');
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  const rec: ErpProductionOrderRecord = {
    id: genId('prdo'),
    orderNo,
    branchId,
    periodId,
    orderType: payload.orderType || 'manual',
    status: 'draft',
    plannedDate,
    actualDate: null,
    productKind: payload.productKind || 'product',
    productId: clampStr(payload.productId, 120),
    productCode: clampStr(payload.productCode || '', 80),
    productName: clampStr(payload.productName, 200),
    plannedQty,
    unit: clampStr(payload.unit || 'عدد', 40),
    sourceWarehouseId: clampStr(payload.sourceWarehouseId, 120),
    sourceWarehouseName: clampStr(payload.sourceWarehouseName || payload.sourceWarehouseId, 160),
    destWarehouseId: clampStr(payload.destWarehouseId, 120),
    destWarehouseName: clampStr(payload.destWarehouseName || payload.destWarehouseId, 160),
    departmentId: payload.departmentId ? clampStr(payload.departmentId, 120) : null,
    departmentName: payload.departmentName ? clampStr(payload.departmentName, 160) : null,
    assigneeName: payload.assigneeName ? clampStr(payload.assigneeName, 120) : null,
    dailyPlanRefId: payload.dailyPlanRefId ? clampStr(payload.dailyPlanRefId, 120) : null,
    formulaVersionLabel: clampStr(payload.formulaVersionLabel || 'v1', 40),
    bomSnapshot: (payload.bomSnapshot || []).map((b) => ({
      ...b,
      totalPlannedQty: roundQtyPrecision(Number(b.totalPlannedQty || b.plannedQtyPerUnit * plannedQty), 4),
    })),
    actualConsumptions: [],
    returnedMaterials: [],
    output: {
      goodQty: 0,
      byproductQty: 0,
      byproductValueRial: 0,
      normalWasteQty: 0,
      abnormalWasteQty: 0,
      usableSurplusQty: 0,
      unit: clampStr(payload.unit || 'عدد', 40),
    },
    directLaborRial: 0,
    productionOverheadRial: 0,
    actualMaterialCostRial: 0,
    totalProductionCostRial: 0,
    unitProductionCostRial: 0,
    varianceNote: null,
    notes: clampStr(payload.notes || '', 500),
    glPostingStatus: 'pending',
    consumptionVoucherId: null,
    consumptionVoucherNo: null,
    completionVoucherId: null,
    completionVoucherNo: null,
    productionGlBatchId: null,
    sourceKey,
    history: [{ action: 'create_draft', actor: actorStr, at: nowIso, note: `ایجاد سفارش تولید ${orderNo}` }],
    createdBy: actorStr,
    approvedBy: null,
    approvedAt: null,
    completedBy: null,
    completedAt: null,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  await saveProductionOrderRecord(branchId, rec);
  return { order: rec, alreadyExisted: false };
}

/**
 * Transitions production order status (approving NEVER deducts stock or posts GL!).
 */
export async function updateProductionOrderStatus(
  branchId: string,
  periodId: string,
  orderId: string,
  nextStatus: ProductionOrderStatus,
  note: string | undefined,
  actor: AuthUserLike
): Promise<ErpProductionOrderRecord> {
  const order = (await listProductionOrders(branchId, periodId)).find((x) => x.id === orderId);
  if (!order) throw new Error('سفارش تولید یافت نشد.');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new Error('سفارش تولید تکمیل‌شده یا لغوشده قابل تغییر وضعیت مستقیم نیست.');
  }
  if (nextStatus === 'completed') {
    throw new Error('برای تکمیل سفارش تولید از عملیات «ثبت محصول تولیدشده و تکمیل» استفاده کنید.');
  }
  if (nextStatus === 'cancelled' && order.actualConsumptions.length > 0) {
    throw new Error('سفارش تولید دارای مصرف مواد ثبت‌شده است؛ ابتدا مواد مصرف‌نشده را برگشت دهید.');
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  order.status = nextStatus;
  if (nextStatus === 'approved' && !order.approvedBy) {
    order.approvedBy = actorStr;
    order.approvedAt = nowIso;
  }
  order.history = [
    ...order.history,
    { action: `status_${nextStatus}`, actor: actorStr, at: nowIso, note: clampStr(note || '', 300) },
  ];
  order.updatedAt = nowIso;
  await saveProductionOrderRecord(branchId, order);
  return order;
}

/**
 * Explicit material consumption issue from source warehouse to WIP.
 * Blocks insufficient stock unless authorized negative override + audit.
 */
export async function recordProductionConsumption(
  branchId: string,
  periodId: string,
  orderId: string,
  payload: {
    effectiveDate: string;
    lines: Array<{
      componentKind: 'item' | 'wip' | 'product';
      componentId: string;
      componentCode?: string;
      componentName: string;
      warehouseId?: string;
      actualQty: number;
      unit: string;
      plannedQty?: number;
      isAbnormalVariance?: boolean;
      varianceReason?: string;
    }>;
    allowNegativeOverride?: boolean;
    negativeOverrideReason?: string;
  },
  actor: AuthUserLike
): Promise<ErpProductionOrderRecord> {
  const order = (await listProductionOrders(branchId, periodId)).find((x) => x.id === orderId);
  if (!order) throw new Error('سفارش تولید یافت نشد.');
  if (['draft', 'completed', 'cancelled'].includes(order.status)) {
    throw new Error('مصرف مواد فقط برای سفارش‌های تولید تأییدشده، آماده یا در حال تولید مجاز است.');
  }
  if (!payload.lines || payload.lines.length === 0) {
    throw new Error('حداقل یک ردیف مصرف مواد اولیه وارد کنید.');
  }
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ مصرف مواد تولید'
  );
  const settings = await getInventorySettings(branchId, periodId);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const batchTag = genId('cons');

  const addedLines: ProductionMaterialConsumptionLine[] = [];
  for (let i = 0; i < payload.lines.length; i++) {
    const ln = payload.lines[i];
    const qty = roundQtyPrecision(Number(ln.actualQty || 0), 4);
    if (!(qty > 0)) continue;
    const whId = ln.warehouseId || order.sourceWarehouseId;
    const movRes = await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'production_consumption',
        itemKind: ln.componentKind === 'item' ? 'item' : 'product',
        itemId: ln.componentId,
        itemCode: ln.componentCode || '',
        itemName: ln.componentName,
        warehouseId: whId,
        warehouseName: whId === order.sourceWarehouseId ? order.sourceWarehouseName : whId,
        qty,
        unit: ln.unit || 'کیلوگرم',
        effectiveDate: effDate,
        sourceType: 'production_order',
        sourceId: order.id,
        sourceKey: `prd_cons:${order.id}:${batchTag}:${i}`,
        reason: `مصرف مواد سفارش تولید ${order.orderNo} (${order.productName})`,
        postToGl: false, // Production GL handled explicitly per productionGlMode
        allowNegativeOverride: payload.allowNegativeOverride,
        negativeOverrideReason: payload.negativeOverrideReason,
      },
      actor
    );

    const plannedQty = roundQtyPrecision(Number(ln.plannedQty || 0), 4);
    addedLines.push({
      id: genId('prdc'),
      componentKind: ln.componentKind,
      componentId: ln.componentId,
      componentCode: ln.componentCode || '',
      componentName: ln.componentName,
      warehouseId: whId,
      actualQty: qty,
      unit: ln.unit || 'کیلوگرم',
      unitCostRial: movRes.movement.unitCostRial,
      totalCostRial: movRes.movement.totalCostRial,
      plannedQty,
      varianceQty: roundQtyPrecision(qty - plannedQty, 4),
      isAbnormalVariance: Boolean(ln.isAbnormalVariance),
      varianceReason: ln.varianceReason ? clampStr(ln.varianceReason, 300) : undefined,
      movementId: movRes.movement.id,
      effectiveDate: effDate,
      recordedBy: actorStr,
      recordedAt: nowIso,
    });
  }

  if (addedLines.length === 0) throw new Error('مقدار مصرف مواد باید بزرگ‌تر از صفر باشد.');

  order.actualConsumptions = [...order.actualConsumptions, ...addedLines];
  const consumedCost = order.actualConsumptions.reduce((s, c) => s + c.totalCostRial, 0);
  const returnedCost = order.returnedMaterials.reduce((s, r) => s + r.totalCostRial, 0);
  order.actualMaterialCostRial = Math.max(0, roundRial(consumedCost - returnedCost));
  order.totalProductionCostRial = order.actualMaterialCostRial + order.directLaborRial + order.productionOverheadRial;
  order.status = 'in_progress';
  if (!order.actualDate) order.actualDate = effDate;

  // In `per_order` mode, post Raw Material -> WIP immediately for this batch
  const batchCost = addedLines.reduce((s, c) => s + c.totalCostRial, 0);
  if ((settings.productionGlMode || 'per_order') === 'per_order' && batchCost > 0) {
    const accounts = await ensureAccountsForBranch(branchId, actor);
    const wipAcc = findAccountByCodeOrId(accounts, settings.wipAccountId, ['1302', '1303']);
    const rawAcc = findAccountByCodeOrId(accounts, settings.inventoryRawAccountId, ['1301', '1303']);
    if (wipAcc && rawAcc && wipAcc.id !== rawAcc.id) {
      const desc = `انتقال مصرف مواد به کالای در جریان ساخت (WIP) — سفارش ${order.orderNo} (${order.productName})`;
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: effDate,
          effectiveDate: effDate,
          voucherType: 'normal',
          description: desc,
          referenceNo: order.orderNo,
          sourceSystem: 'erp',
          sourceType: 'production_consumption',
          sourceDocumentId: order.id,
          sourceKey: `prd_cons_gl:${order.id}:${batchTag}`,
          lines: [
            { accountId: wipAcc.id, warehouseId: order.sourceWarehouseId, debit: batchCost, credit: 0, description: desc },
            { accountId: rawAcc.id, warehouseId: order.sourceWarehouseId, debit: 0, credit: batchCost, description: desc },
          ],
        },
        actor
      );
      const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
      order.consumptionVoucherId = posted.id;
      order.consumptionVoucherNo = String(posted.voucherNo);
    }
  }

  order.history = [
    ...order.history,
    {
      action: 'record_consumption',
      actor: actorStr,
      at: nowIso,
      note: `ثبت مصرف ${addedLines.length} قلم مواد به مبلغ ${batchCost.toLocaleString('en-US')} ریال`,
    },
  ];
  order.updatedAt = nowIso;
  await saveProductionOrderRecord(branchId, order);
  return order;
}

/**
 * Return unused materials from WIP back to source warehouse.
 */
export async function recordProductionReturn(
  branchId: string,
  periodId: string,
  orderId: string,
  payload: {
    effectiveDate: string;
    componentKind: 'item' | 'wip' | 'product';
    componentId: string;
    componentCode?: string;
    componentName: string;
    warehouseId?: string;
    returnQty: number;
    unit: string;
    unitCostRial?: number;
    reason?: string;
  },
  actor: AuthUserLike
): Promise<ErpProductionOrderRecord> {
  const order = (await listProductionOrders(branchId, periodId)).find((x) => x.id === orderId);
  if (!order) throw new Error('سفارش تولید یافت نشد.');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new Error('برگشت مواد فقط قبل از تکمیل یا لغو سفارش تولید مجاز است.');
  }
  const qty = roundQtyPrecision(Number(payload.returnQty || 0), 4);
  if (!(qty > 0)) throw new Error('مقدار برگشت مواد باید بزرگ‌تر از صفر باشد.');
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ برگشت مواد مصرف‌نشده'
  );
  const whId = payload.warehouseId || order.sourceWarehouseId;
  const prevCons = order.actualConsumptions.find((c) => c.componentId === payload.componentId);
  const unitCost = Math.max(0, roundRial(payload.unitCostRial || prevCons?.unitCostRial || 0));
  const tag = genId('prdr');

  const movRes = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType: 'production_receipt',
      itemKind: payload.componentKind === 'item' ? 'item' : 'product',
      itemId: payload.componentId,
      itemCode: payload.componentCode || '',
      itemName: payload.componentName,
      warehouseId: whId,
      warehouseName: whId === order.sourceWarehouseId ? order.sourceWarehouseName : whId,
      qty,
      unit: payload.unit,
      unitCostRial: unitCost,
      effectiveDate: effDate,
      sourceType: 'production_material_return',
      sourceId: order.id,
      sourceKey: `prd_ret:${order.id}:${tag}`,
      reason: payload.reason || `برگشت مواد مصرف‌نشده از سفارش ${order.orderNo}`,
      postToGl: false,
    },
    actor
  );

  const settings = await getInventorySettings(branchId, periodId);
  const retCostRial = roundRial(movRes.movement.totalCostRial || qty * unitCost);
  if ((settings.productionGlMode || 'per_order') === 'per_order' && retCostRial > 0) {
    const accounts = await ensureAccountsForBranch(branchId, actor);
    const wipAcc = findAccountByCodeOrId(accounts, settings.wipAccountId, ['1302', '1303']);
    const rawAcc = findAccountByCodeOrId(accounts, settings.inventoryRawAccountId, ['1301', '1303']);
    if (wipAcc && rawAcc && wipAcc.id !== rawAcc.id) {
      const desc = `برگشت مواد مصرف‌نشده از WIP به انبار — سفارش ${order.orderNo} (${payload.componentName})`;
      const { voucher } = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: effDate,
          effectiveDate: effDate,
          voucherType: 'normal',
          description: desc,
          referenceNo: order.orderNo,
          sourceSystem: 'erp',
          sourceType: 'production_material_return',
          sourceDocumentId: order.id,
          sourceKey: `prd_ret_gl:${order.id}:${tag}`,
          lines: [
            { accountId: rawAcc.id, warehouseId: whId, itemId: payload.componentId, debit: retCostRial, credit: 0, description: desc },
            { accountId: wipAcc.id, warehouseId: order.sourceWarehouseId, itemId: payload.componentId, debit: 0, credit: retCostRial, description: desc },
          ],
        },
        actor
      );
      await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
        allowSameUserSystemPost: true,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  order.returnedMaterials = [
    ...order.returnedMaterials,
    {
      id: genId('prdrm'),
      componentKind: payload.componentKind,
      componentId: payload.componentId,
      componentCode: payload.componentCode || '',
      componentName: payload.componentName,
      warehouseId: whId,
      actualQty: qty,
      unit: payload.unit,
      unitCostRial: movRes.movement.unitCostRial,
      totalCostRial: movRes.movement.totalCostRial,
      plannedQty: 0,
      varianceQty: -qty,
      isAbnormalVariance: false,
      varianceReason: payload.reason,
      movementId: movRes.movement.id,
      effectiveDate: effDate,
      recordedBy: actorStr,
      recordedAt: nowIso,
    },
  ];
  const consumedCost = order.actualConsumptions.reduce((s, c) => s + c.totalCostRial, 0);
  const returnedCost = order.returnedMaterials.reduce((s, r) => s + r.totalCostRial, 0);
  order.actualMaterialCostRial = Math.max(0, roundRial(consumedCost - returnedCost));
  order.totalProductionCostRial = order.actualMaterialCostRial + order.directLaborRial + order.productionOverheadRial;
  order.history = [
    ...order.history,
    { action: 'return_material', actor: actorStr, at: nowIso, note: `برگشت ${qty} ${payload.unit} از ${payload.componentName}` },
  ];
  order.updatedAt = nowIso;
  await saveProductionOrderRecord(branchId, order);
  return order;
}

/**
 * Complete a production order: record good output, byproduct, normal/abnormal waste,
 * allocatable direct labor & production overhead (NO sales/admin/finance expenses),
 * receive good output into destination warehouse, and post GL if `per_order` mode.
 */
export async function completeProductionOrder(
  branchId: string,
  periodId: string,
  orderId: string,
  payload: {
    actualDate: string;
    goodQty: number;
    byproductQty?: number;
    byproductValueRial?: number;
    normalWasteQty?: number;
    abnormalWasteQty?: number;
    usableSurplusQty?: number;
    directLaborRial?: number;
    productionOverheadRial?: number;
    varianceNote?: string;
    notes?: string;
  },
  actor: AuthUserLike
): Promise<ErpProductionOrderRecord> {
  const order = (await listProductionOrders(branchId, periodId)).find((x) => x.id === orderId);
  if (!order) throw new Error('سفارش تولید یافت نشد.');
  if (order.status === 'completed' || order.status === 'cancelled') {
    throw new Error('این سفارش تولید قبلاً تکمیل یا لغو شده است.');
  }
  const actualDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.actualDate,
    'تاریخ تکمیل تولید'
  );
  const goodQty = roundQtyPrecision(Number(payload.goodQty || 0), 4);
  if (!(goodQty > 0)) throw new Error('مقدار محصول سالم تولیدشده باید بزرگ‌تر از صفر باشد.');

  const byproductQty = Math.max(0, roundQtyPrecision(Number(payload.byproductQty || 0), 4));
  const byproductValueRial = Math.max(0, roundRial(payload.byproductValueRial || 0));
  const normalWasteQty = Math.max(0, roundQtyPrecision(Number(payload.normalWasteQty || 0), 4));
  const abnormalWasteQty = Math.max(0, roundQtyPrecision(Number(payload.abnormalWasteQty || 0), 4));
  const usableSurplusQty = Math.max(0, roundQtyPrecision(Number(payload.usableSurplusQty || 0), 4));
  const directLaborRial = Math.max(0, roundRial(payload.directLaborRial || 0));
  const productionOverheadRial = Math.max(0, roundRial(payload.productionOverheadRial || 0));

  const totalProdCost = order.actualMaterialCostRial + directLaborRial + productionOverheadRial;
  if (byproductValueRial > totalProdCost) {
    throw new Error('ارزش محصول فرعی نمی‌تواند از کل بهای تمام‌شده سفارش تولید بیشتر باشد.');
  }
  const totalUnitBase = goodQty + abnormalWasteQty; // Normal waste stays absorbed in good output cost; abnormal waste separated!
  const abnormalWasteCostRial =
    abnormalWasteQty > 0 && totalUnitBase > 0
      ? roundRial((Math.max(0, totalProdCost - byproductValueRial) * abnormalWasteQty) / totalUnitBase)
      : 0;
  const goodOutputTotalCostRial = Math.max(0, totalProdCost - byproductValueRial - abnormalWasteCostRial);
  const unitProdCostRial = goodQty > 0 ? roundRial(goodOutputTotalCostRial / goodQty) : 0;

  const { docNo: receiptNo } = await allocateFormattedDocumentNumber(branchId, periodId, 'production_receipt');
  const receiptMov = await postInventoryMovement(
    branchId,
    periodId,
    {
      movementType: 'production_receipt',
      itemKind: 'product',
      itemId: order.productId,
      itemCode: order.productCode,
      itemName: order.productName,
      warehouseId: order.destWarehouseId,
      warehouseName: order.destWarehouseName,
      qty: goodQty,
      unit: order.unit,
      unitCostRial: unitProdCostRial,
      effectiveDate: actualDate,
      sourceType: 'production_order',
      sourceId: order.id,
      sourceKey: `prd_rec:${order.id}`,
      reason: `رسید محصول تولیدشده سفارش ${order.orderNo}`,
      postToGl: false,
      customMovementNo: receiptNo,
    },
    actor
  );

  if (byproductQty > 0) {
    await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'production_receipt',
        itemKind: 'product',
        itemId: `${order.productId}::byproduct`,
        itemCode: `${order.productCode}-BYP`,
        itemName: `${order.productName} (محصول فرعی)`,
        warehouseId: order.destWarehouseId,
        warehouseName: order.destWarehouseName,
        qty: byproductQty,
        unit: order.unit,
        unitCostRial: roundRial(byproductValueRial / byproductQty),
        effectiveDate: actualDate,
        sourceType: 'production_byproduct',
        sourceId: order.id,
        sourceKey: `prd_byp:${order.id}`,
        reason: `رسید محصول فرعی سفارش ${order.orderNo}`,
        postToGl: false,
      },
      actor
    );
  }
  if (usableSurplusQty > 0) {
    await postInventoryMovement(
      branchId,
      periodId,
      {
        movementType: 'production_receipt',
        itemKind: 'product',
        itemId: `${order.productId}::surplus`,
        itemCode: `${order.productCode}-SRP`,
        itemName: `${order.productName} (مازاد قابل استفاده)`,
        warehouseId: order.destWarehouseId,
        warehouseName: order.destWarehouseName,
        qty: usableSurplusQty,
        unit: order.unit,
        unitCostRial: unitProdCostRial,
        effectiveDate: actualDate,
        sourceType: 'production_surplus',
        sourceId: order.id,
        sourceKey: `prd_surp:${order.id}`,
        reason: `رسید مازاد قابل استفاده سفارش ${order.orderNo}`,
        postToGl: false,
      },
      actor
    );
  }

  const settings = await getInventorySettings(branchId, periodId);
  const mode = settings.productionGlMode || 'per_order';
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  order.actualDate = actualDate;
  order.directLaborRial = directLaborRial;
  order.productionOverheadRial = productionOverheadRial;
  order.totalProductionCostRial = totalProdCost;
  order.unitProductionCostRial = unitProdCostRial;
  order.varianceNote = payload.varianceNote ? clampStr(payload.varianceNote, 400) : order.varianceNote;
  if (payload.notes) order.notes = clampStr(payload.notes, 500);
  order.output = {
    goodQty,
    byproductQty,
    byproductValueRial,
    normalWasteQty,
    abnormalWasteQty,
    usableSurplusQty,
    unit: order.unit,
    destWarehouseId: order.destWarehouseId,
    receiptMovementId: receiptMov.movement.id,
    completedDate: actualDate,
    notes: payload.notes,
  };
  order.status = 'completed';
  order.completedBy = actorStr;
  order.completedAt = nowIso;

  if (mode === 'per_order' && totalProdCost > 0) {
    const accounts = await ensureAccountsForBranch(branchId, actor);
    const finAcc = findAccountByCodeOrId(accounts, settings.inventoryFinishedAccountId, ['1303', '1301']);
    const wipAcc = findAccountByCodeOrId(accounts, settings.wipAccountId, ['1302', '1303']);
    const laborAppliedAcc = findAccountByCodeOrId(accounts, settings.productionLaborAppliedAccountId, ['6201', '7101', '2103']);
    const ohAppliedAcc = findAccountByCodeOrId(accounts, settings.productionOverheadAppliedAccountId, ['6301', '7201', '2103']);
    const wasteAcc = findAccountByCodeOrId(accounts, settings.wasteLossAccountId, ['6102', '7103', '6101']);
    const bypAcc = findAccountByCodeOrId(accounts, settings.byproductAccountId, ['1303', '1301']);

    if (!finAcc || !wipAcc) {
      throw new Error('حساب‌های کل موجودی محصول نهایی یا کالای در جریان ساخت (WIP) برای صدور سند تکمیل تولید تنظیم نشده‌اند.');
    }
    if (abnormalWasteCostRial > 0 && !wasteAcc) {
      throw new Error('حساب هزینه ضایعات غیرعادی تولید تنظیم نشده است.');
    }
    if (byproductValueRial > 0 && !bypAcc) {
      throw new Error('حساب موجودی محصول فرعی تنظیم نشده است.');
    }
    if (directLaborRial > 0 && !laborAppliedAcc) {
      throw new Error('حساب جذب دستمزد مستقیم تولید تنظیم نشده است.');
    }
    if (productionOverheadRial > 0 && !ohAppliedAcc) {
      throw new Error('حساب جذب سربار تولید تنظیم نشده است.');
    }

    const glLines: Array<{ accountId: string; warehouseId?: string; debit: number; credit: number; description: string }> = [];
    const desc = `تکمیل تولید سفارش ${order.orderNo} — ${order.productName} (${goodQty} ${order.unit})`;
    if (goodOutputTotalCostRial > 0) {
      glLines.push({ accountId: finAcc.id, warehouseId: order.destWarehouseId, debit: goodOutputTotalCostRial, credit: 0, description: desc });
    }
    if (abnormalWasteCostRial > 0 && wasteAcc) {
      glLines.push({
        accountId: wasteAcc.id,
        warehouseId: order.destWarehouseId,
        debit: abnormalWasteCostRial,
        credit: 0,
        description: `ضایعات غیرعادی تولید سفارش ${order.orderNo}`,
      });
    }
    if (byproductValueRial > 0 && bypAcc) {
      glLines.push({
        accountId: bypAcc.id,
        warehouseId: order.destWarehouseId,
        debit: byproductValueRial,
        credit: 0,
        description: `محصول فرعی تولید سفارش ${order.orderNo}`,
      });
    }
    if (order.actualMaterialCostRial > 0) {
      glLines.push({
        accountId: wipAcc.id,
        warehouseId: order.sourceWarehouseId,
        debit: 0,
        credit: order.actualMaterialCostRial,
        description: `تسویه WIP مواد سفارش ${order.orderNo}`,
      });
    }
    if (directLaborRial > 0 && laborAppliedAcc) {
      glLines.push({
        accountId: laborAppliedAcc.id,
        debit: 0,
        credit: directLaborRial,
        description: `جذب دستمزد مستقیم تولید سفارش ${order.orderNo}`,
      });
    }
    if (productionOverheadRial > 0 && ohAppliedAcc) {
      glLines.push({
        accountId: ohAppliedAcc.id,
        debit: 0,
        credit: productionOverheadRial,
        description: `جذب سربار تولید سفارش ${order.orderNo}`,
      });
    }

    const sumDr = glLines.reduce((s, l) => s + l.debit, 0);
    const sumCr = glLines.reduce((s, l) => s + l.credit, 0);
    if (sumDr <= 0 || sumDr !== sumCr) {
      throw new Error(`سند تکمیل تولید سفارش ${order.orderNo} تراز نیست (بدهکار: ${sumDr}، بستانکار: ${sumCr}).`);
    }
    const { voucher } = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: actualDate,
        effectiveDate: actualDate,
        voucherType: 'normal',
        description: desc,
        referenceNo: order.orderNo,
        sourceSystem: 'erp',
        sourceType: 'production_completion',
        sourceDocumentId: order.id,
        sourceKey: `prd_comp_gl:${order.id}`,
        lines: glLines,
      },
      actor
    );
    const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
      allowSameUserSystemPost: true,
    });
    order.completionVoucherId = posted.id;
    order.completionVoucherNo = String(posted.voucherNo);
    order.glPostingStatus = 'posted_per_order';
  } else {
    order.glPostingStatus = totalProdCost > 0 ? 'pending' : 'not_applicable';
  }

  order.history = [
    ...order.history,
    {
      action: 'complete_production',
      actor: actorStr,
      at: nowIso,
      note: `تکمیل تولید: ${goodQty} ${order.unit} سالم، بهای تمام‌شده کل ${totalProdCost.toLocaleString('en-US')} ریال`,
    },
  ];
  order.updatedAt = nowIso;
  await saveProductionOrderRecord(branchId, order);
  return order;
}

/**
 * Previous-Day Sales-Based Production Draft Suggestions.
 * Reads ONLY finalized POS invoices minus returns/voids; creates editable DRAFT orders with ZERO stock/GL impact.
 * Strictly idempotent on (branchId, periodId, targetDate, algoVersion).
 */
export async function generateSalesBasedProductionDrafts(
  branchId: string,
  periodId: string,
  payload: {
    targetDate: string;
    sourceSalesDate: string;
    sourceWarehouseId: string;
    sourceWarehouseName?: string;
    destWarehouseId: string;
    destWarehouseName?: string;
    seasonWeekdayFactor?: number;
    algoVersion?: string;
    createDraftOrders?: boolean;
    productCatalog: Array<{
      productId: string;
      productCode: string;
      productName: string;
      unit: string;
      safetyStockQty?: number;
      minBatchQty?: number;
      maxBatchQty?: number;
      confirmedCustomerOrdersQty?: number;
      bomSnapshot?: ProductionBomLineSnapshot[];
    }>;
  },
  actor: AuthUserLike
): Promise<{
  alreadyExisted: boolean;
  targetDate: string;
  sourceSalesDate: string;
  lines: ProductionSuggestionLine[];
  createdOrders: ErpProductionOrderRecord[];
}> {
  const targetDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.targetDate,
    'تاریخ هدف پیشنهاد تولید'
  );
  const sourceSalesDate = normalizeAccountingJalaliDate(payload.sourceSalesDate);
  if (!sourceSalesDate) throw new Error('تاریخ مبنای فروش (روز قبل) معتبر نیست.');
  const algoVersion = clampStr(payload.algoVersion || 'v1', 30);

  // Check idempotency if createDraftOrders requested
  if (payload.createDraftOrders) {
    const { pg, pool } = await getOpsPool(branchId);
    let prevHit: { lines: ProductionSuggestionLine[]; createdOrderIds: string[] } | null = null;
    if (!pg || !pool) {
      const f = localSuite.productionSuggestions.find(
        (s) =>
          s.branchId === branchId &&
          s.periodId === periodId &&
          s.targetDate === targetDate &&
          s.algoVersion === algoVersion
      );
      if (f) prevHit = { lines: f.lines, createdOrderIds: f.createdOrderIds };
    } else {
      const res = await pool.query(
        `SELECT lines_json, created_order_ids_json FROM erp_production_suggestions
         WHERE branch_id = $1 AND period_id = $2 AND target_date = $3 AND algo_version = $4`,
        [branchId, periodId, targetDate, algoVersion]
      );
      if (res.rows.length > 0) {
        prevHit = {
          lines: Array.isArray(res.rows[0].lines_json) ? res.rows[0].lines_json : [],
          createdOrderIds: Array.isArray(res.rows[0].created_order_ids_json) ? res.rows[0].created_order_ids_json : [],
        };
      }
    }
    if (prevHit) {
      const allOrders = await listProductionOrders(branchId, periodId);
      const createdOrders = allOrders.filter((o) => prevHit!.createdOrderIds.includes(o.id));
      return { alreadyExisted: true, targetDate, sourceSalesDate, lines: prevHit.lines, createdOrders };
    }
  }

  // Strictly read finalized POS invoices minus returned qty for sourceSalesDate (ignore suspended/voided!)
  const posInvoices = await listPosInvoices(branchId, periodId, { fromDate: sourceSalesDate, toDate: sourceSalesDate });
  const netSoldByProduct = new Map<string, number>();
  for (const inv of posInvoices) {
    if (inv.status !== 'finalized' && inv.status !== 'partially_returned') continue;
    for (const ln of inv.lines) {
      const returned = Number(ln.returnedQty || inv.returnedQtyMap?.[ln.lineId] || 0);
      const netQty = Math.max(0, Number(ln.baseStockQty || ln.qty) - returned);
      netSoldByProduct.set(ln.productId, roundQtyPrecision((netSoldByProduct.get(ln.productId) || 0) + netQty, 4));
    }
  }

  // Live finished stock in destWarehouseId
  const invBals = await getInventoryBalances(branchId, periodId, {
    warehouseId: payload.destWarehouseId,
    itemKind: 'product',
  });
  const stockByProduct = new Map<string, number>();
  for (const b of invBals.rows) {
    stockByProduct.set(b.itemId, Math.max(0, b.endingQty));
  }

  // Open production orders for targetDate or earlier
  const openOrders = (await listProductionOrders(branchId, periodId)).filter((o) =>
    ['draft', 'approved', 'ready', 'in_progress'].includes(o.status)
  );
  const openQtyByProduct = new Map<string, number>();
  for (const o of openOrders) {
    openQtyByProduct.set(o.productId, roundQtyPrecision((openQtyByProduct.get(o.productId) || 0) + o.plannedQty, 4));
  }

  const lines = computeSalesBasedProductionSuggestions({
    seasonWeekdayFactor: payload.seasonWeekdayFactor ?? 1,
    products: (payload.productCatalog || []).map((p) => ({
      productId: p.productId,
      productCode: p.productCode,
      productName: p.productName,
      unit: p.unit,
      previousDayNetSoldQty: netSoldByProduct.get(p.productId) || 0,
      currentFinishedStockQty: stockByProduct.get(p.productId) || 0,
      openProductionOrdersQty: openQtyByProduct.get(p.productId) || 0,
      confirmedCustomerOrdersQty: p.confirmedCustomerOrdersQty || 0,
      safetyStockQty: p.safetyStockQty || 0,
      minBatchQty: p.minBatchQty || 0,
      maxBatchQty: p.maxBatchQty || 0,
    })),
  });

  const createdOrders: ErpProductionOrderRecord[] = [];
  if (payload.createDraftOrders) {
    const catMap = new Map((payload.productCatalog || []).map((p) => [p.productId, p]));
    for (const s of lines) {
      if (!(s.suggestedQty > 0)) continue;
      const cat = catMap.get(s.productId);
      const res = await createProductionOrder(
        branchId,
        periodId,
        {
          orderType: 'sales_suggestion',
          plannedDate: targetDate,
          productKind: 'product',
          productId: s.productId,
          productCode: s.productCode,
          productName: s.productName,
          plannedQty: s.suggestedQty,
          unit: s.unit,
          sourceWarehouseId: payload.sourceWarehouseId,
          sourceWarehouseName: payload.sourceWarehouseName,
          destWarehouseId: payload.destWarehouseId,
          destWarehouseName: payload.destWarehouseName,
          bomSnapshot: cat?.bomSnapshot || [],
          notes: `پیشنهاد خودکار بر اساس فروش قطعی ${sourceSalesDate} | ${s.explanation}`,
          sourceKey: `prd_sug:${branchId}:${periodId}:${targetDate}:${algoVersion}:${s.productId}`,
        },
        actor
      );
      createdOrders.push(res.order);
    }

    const sugId = genId('prdsug');
    const createdOrderIds = createdOrders.map((o) => o.id);
    const { pg, pool } = await getOpsPool(branchId);
    if (!pg || !pool) {
      localSuite.productionSuggestions.push({
        id: sugId,
        branchId,
        periodId,
        targetDate,
        sourceSalesDate,
        algoVersion,
        lines,
        createdOrderIds,
        createdBy: actorName(actor),
        createdAt: new Date().toISOString(),
      });
    } else {
      await pool.query(
        `INSERT INTO erp_production_suggestions (
           id, branch_id, period_id, target_date, source_sales_date, algo_version,
           params_json, lines_json, created_order_ids_json, created_by, created_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9::jsonb,$10,NOW())
         ON CONFLICT (branch_id, period_id, target_date, algo_version) DO NOTHING`,
        [
          sugId,
          branchId,
          periodId,
          targetDate,
          sourceSalesDate,
          algoVersion,
          JSON.stringify({ seasonWeekdayFactor: payload.seasonWeekdayFactor ?? 1 }),
          JSON.stringify(lines),
          JSON.stringify(createdOrderIds),
          actorName(actor),
        ]
      );
    }
  }

  return { alreadyExisted: false, targetDate, sourceSalesDate, lines, createdOrders };
}

/**
 * Preview & Post Daily / Monthly Batch Production GL Vouchers.
 * Strictly prevents dual posting via `glPostingStatus === 'pending'` & `productionGlBatchId === null`.
 */
export async function listProductionGlBatches(
  branchId: string,
  periodId: string
): Promise<ErpProductionGlBatchRecord[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localSuite.productionGlBatches
      .filter((b) => b.branchId === branchId && b.periodId === periodId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const res = await pool.query(
    `SELECT * FROM erp_production_gl_batches
     WHERE branch_id = $1 AND period_id = $2
     ORDER BY created_at DESC`,
    [branchId, periodId]
  );
  return res.rows.map((r: any) => ({
    id: r.id,
    batchNo: r.batch_no,
    branchId: r.branch_id,
    periodId: r.period_id,
    postingMode: r.posting_mode,
    dateFrom: r.date_from,
    dateTo: r.date_to,
    orderIds: Array.isArray(r.order_ids_json) ? r.order_ids_json : [],
    orderCount: Number(r.order_count || 0),
    totalMaterialCostRial: roundRial(r.total_material_cost_rial),
    totalLaborCostRial: roundRial(r.total_labor_cost_rial),
    totalOverheadCostRial: roundRial(r.total_overhead_cost_rial),
    totalFinishedCostRial: roundRial(r.total_finished_cost_rial),
    totalWasteCostRial: roundRial(r.total_waste_cost_rial),
    journalVoucherId: r.journal_voucher_id,
    journalVoucherNo: r.journal_voucher_no,
    status: r.status,
    reversalVoucherId: r.reversal_voucher_id || null,
    reversalVoucherNo: r.reversal_voucher_no || null,
    reversalReason: r.reversal_reason || null,
    sourceKey: r.source_key,
    createdBy: r.created_by,
    createdAt: new Date(r.created_at).toISOString(),
  }));
}

export async function previewProductionGlBatch(
  branchId: string,
  periodId: string,
  payload: { postingMode: 'daily_batch' | 'monthly_batch'; dateFrom: string; dateTo: string }
) {
  const dateFrom = normalizeAccountingJalaliDate(payload.dateFrom);
  const dateTo = normalizeAccountingJalaliDate(payload.dateTo);
  if (!dateFrom || !dateTo) throw new Error('بازه تاریخ تجمیع اسناد تولید معتبر نیست.');

  const allOrders = await listProductionOrders(branchId, periodId);
  const eligible = allOrders.filter(
    (o) =>
      o.status === 'completed' &&
      o.glPostingStatus === 'pending' &&
      !o.productionGlBatchId &&
      !o.completionVoucherId &&
      (o.actualDate || o.plannedDate) >= dateFrom &&
      (o.actualDate || o.plannedDate) <= dateTo
  );

  const totalMaterialCostRial = eligible.reduce((s, o) => s + o.actualMaterialCostRial, 0);
  const totalLaborCostRial = eligible.reduce((s, o) => s + o.directLaborRial, 0);
  const totalOverheadCostRial = eligible.reduce((s, o) => s + o.productionOverheadRial, 0);
  let totalGoodFinishedCostRial = 0;
  let totalByproductValueRial = 0;
  let totalAbnormalWasteCostRial = 0;
  for (const o of eligible) {
    const orderTotal = o.actualMaterialCostRial + o.directLaborRial + o.productionOverheadRial;
    const bypVal = Math.max(0, roundRial(o.output?.byproductValueRial || 0));
    const goodQty = Math.max(0, Number(o.output?.goodQty || 0));
    const abnQty = Math.max(0, Number(o.output?.abnormalWasteQty || 0));
    const unitBase = goodQty + abnQty;
    const abnCost =
      abnQty > 0 && unitBase > 0
        ? roundRial((Math.max(0, orderTotal - bypVal) * abnQty) / unitBase)
        : 0;
    const goodCost = Math.max(0, orderTotal - bypVal - abnCost);
    totalGoodFinishedCostRial += goodCost;
    totalByproductValueRial += bypVal;
    totalAbnormalWasteCostRial += abnCost;
  }
  const totalFinishedCostRial = totalGoodFinishedCostRial + totalByproductValueRial + totalAbnormalWasteCostRial;
  const totalCredit = totalMaterialCostRial + totalLaborCostRial + totalOverheadCostRial;
  const errors: string[] = [];
  if (eligible.length === 0) {
    errors.push('هیچ سفارش تولید تکمیل‌شده و ثبت‌نشده در دفترکل در این بازه یافت نشد.');
  }
  if (eligible.length > 0 && totalFinishedCostRial <= 0) {
    errors.push('جمع بهای تمام‌شده سفارش‌های انتخابی صفر است؛ ابتدا مصرف مواد یا هزینه‌های تولید را ثبت کنید.');
  }

  return {
    postingMode: payload.postingMode,
    dateFrom,
    dateTo,
    orderCount: eligible.length,
    orderIds: eligible.map((o) => o.id),
    orderNos: eligible.map((o) => o.orderNo),
    totalMaterialCostRial,
    totalLaborCostRial,
    totalOverheadCostRial,
    totalFinishedCostRial,
    totalGoodFinishedCostRial,
    totalByproductValueRial,
    totalAbnormalWasteCostRial,
    totalDebit: totalGoodFinishedCostRial + totalByproductValueRial + totalAbnormalWasteCostRial,
    totalCredit,
    isBalanced: totalGoodFinishedCostRial + totalByproductValueRial + totalAbnormalWasteCostRial === totalCredit,
    errors,
  };
}

export async function postProductionGlBatch(
  branchId: string,
  periodId: string,
  payload: { postingMode: 'daily_batch' | 'monthly_batch'; dateFrom: string; dateTo: string; voucherDate?: string },
  actor: AuthUserLike
): Promise<ErpProductionGlBatchRecord> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('ثبت سند تجمیعی تولید فقط توسط مدیر یا تاییدکننده حسابداری مجاز است.');
  }
  const preview = await previewProductionGlBatch(branchId, periodId, payload);
  if (preview.errors.length > 0) throw new Error(preview.errors[0]);
  if (!preview.isBalanced) throw new Error('سند تجمیعی تولید تراز نیست و قابل ثبت نمی‌باشد.');

  const voucherDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.voucherDate || preview.dateTo,
    'تاریخ سند تجمیعی تولید'
  );
  const settings = await getInventorySettings(branchId, periodId);
  const accounts = await ensureAccountsForBranch(branchId, actor);
  const finAcc = findAccountByCodeOrId(accounts, settings.inventoryFinishedAccountId, ['1303', '1301']);
  const wipAcc = findAccountByCodeOrId(accounts, settings.wipAccountId, ['1302', '1303']);
  const wasteAcc = findAccountByCodeOrId(accounts, settings.wasteLossAccountId, ['6102', '7103', '6101']);
  const bypAcc = findAccountByCodeOrId(accounts, settings.byproductAccountId, ['1303', '1301']);
  const laborAcc = findAccountByCodeOrId(accounts, settings.productionLaborAppliedAccountId, ['6201', '7101', '2103']);
  const ohAcc = findAccountByCodeOrId(accounts, settings.productionOverheadAppliedAccountId, ['6301', '7201', '2103']);

  if (!finAcc || !wipAcc) {
    throw new Error('حساب‌های موجودی کالای ساخته‌شده و کالای در جریان ساخت (WIP) در تنظیمات انبار تعیین نشده‌اند.');
  }
  if (preview.totalAbnormalWasteCostRial > 0 && !wasteAcc) {
    throw new Error('حساب هزینه ضایعات غیرعادی تولید تنظیم نشده است.');
  }
  if (preview.totalByproductValueRial > 0 && !bypAcc) {
    throw new Error('حساب موجودی محصول فرعی تنظیم نشده است.');
  }

  const batchNo = `PGL-${preview.dateFrom.replace(/\//g, '')}-${preview.orderCount}`;
  const batchId = genId('pglb');
  const sourceKey = `prd_batch:${branchId}:${periodId}:${payload.postingMode}:${preview.dateFrom}:${preview.dateTo}:${preview.orderIds.sort().join(',')}`;

  const glLines: Array<{ accountId: string; debit: number; credit: number; description: string }> = [];
  if (preview.totalGoodFinishedCostRial > 0) {
    glLines.push({
      accountId: finAcc.id,
      debit: preview.totalGoodFinishedCostRial,
      credit: 0,
      description: `سند تجمیعی تولید (${preview.orderCount} سفارش: ${preview.dateFrom} تا ${preview.dateTo})`,
    });
  }
  if (preview.totalAbnormalWasteCostRial > 0 && wasteAcc) {
    glLines.push({
      accountId: wasteAcc.id,
      debit: preview.totalAbnormalWasteCostRial,
      credit: 0,
      description: `ضایعات غیرعادی تولید تجمیعی (${preview.dateFrom} تا ${preview.dateTo})`,
    });
  }
  if (preview.totalByproductValueRial > 0 && bypAcc) {
    glLines.push({
      accountId: bypAcc.id,
      debit: preview.totalByproductValueRial,
      credit: 0,
      description: `محصول فرعی تولید تجمیعی (${preview.dateFrom} تا ${preview.dateTo})`,
    });
  }
  if (preview.totalMaterialCostRial > 0) {
    glLines.push({
      accountId: wipAcc.id,
      debit: 0,
      credit: preview.totalMaterialCostRial,
      description: `تسویه WIP مواد سفارش‌های تولید (${preview.orderNos.slice(0, 5).join('، ')})`,
    });
  }
  if (preview.totalLaborCostRial > 0 && laborAcc) {
    glLines.push({
      accountId: laborAcc.id,
      debit: 0,
      credit: preview.totalLaborCostRial,
      description: `جذب دستمزد مستقیم تولید تجمیعی`,
    });
  }
  if (preview.totalOverheadCostRial > 0 && ohAcc) {
    glLines.push({
      accountId: ohAcc.id,
      debit: 0,
      credit: preview.totalOverheadCostRial,
      description: `جذب سربار تولید تجمیعی`,
    });
  }

  const sumDr = glLines.reduce((s, l) => s + l.debit, 0);
  const sumCr = glLines.reduce((s, l) => s + l.credit, 0);
  if (sumDr <= 0 || sumDr !== sumCr) {
    throw new Error(`سند تجمیعی تولید تراز نیست (بدهکار: ${sumDr}، بستانکار: ${sumCr}).`);
  }

  const { voucher } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate,
      effectiveDate: voucherDate,
      voucherType: 'normal',
      description: `سند تجمیعی تولید (${payload.postingMode === 'daily_batch' ? 'روزانه' : 'ماهانه'}) از ${preview.dateFrom} تا ${preview.dateTo} — ${preview.orderCount} سفارش`,
      referenceNo: batchNo,
      sourceSystem: 'erp',
      sourceType: `production_${payload.postingMode}`,
      sourceDocumentId: batchId,
      sourceKey,
      lines: glLines,
    },
    actor
  );
  const posted = await approveAndPostVoucher(branchId, periodId, voucher.id, actor, {
    allowSameUserSystemPost: true,
  });

  const batchRec: ErpProductionGlBatchRecord = {
    id: batchId,
    batchNo,
    branchId,
    periodId,
    postingMode: payload.postingMode,
    dateFrom: preview.dateFrom,
    dateTo: preview.dateTo,
    orderIds: preview.orderIds,
    orderCount: preview.orderCount,
    totalMaterialCostRial: preview.totalMaterialCostRial,
    totalLaborCostRial: preview.totalLaborCostRial,
    totalOverheadCostRial: preview.totalOverheadCostRial,
    totalFinishedCostRial: preview.totalFinishedCostRial,
    totalWasteCostRial: 0,
    journalVoucherId: posted.id,
    journalVoucherNo: String(posted.voucherNo),
    status: 'posted',
    reversalVoucherId: null,
    reversalVoucherNo: null,
    reversalReason: null,
    sourceKey,
    createdBy: actorName(actor),
    createdAt: new Date().toISOString(),
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localSuite.productionGlBatches.push(batchRec);
  } else {
    await pool.query(
      `INSERT INTO erp_production_gl_batches (
         id, batch_no, branch_id, period_id, posting_mode, date_from, date_to, order_ids_json,
         order_count, total_material_cost_rial, total_labor_cost_rial, total_overhead_cost_rial,
         total_finished_cost_rial, total_waste_cost_rial, journal_voucher_id, journal_voucher_no,
         status, source_key, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12,$13,0,$14,$15,'posted',$16,$17,NOW())`,
      [
        batchRec.id,
        batchRec.batchNo,
        branchId,
        periodId,
        batchRec.postingMode,
        batchRec.dateFrom,
        batchRec.dateTo,
        JSON.stringify(batchRec.orderIds),
        batchRec.orderCount,
        batchRec.totalMaterialCostRial,
        batchRec.totalLaborCostRial,
        batchRec.totalOverheadCostRial,
        batchRec.totalFinishedCostRial,
        batchRec.journalVoucherId,
        batchRec.journalVoucherNo,
        batchRec.sourceKey,
        batchRec.createdBy,
      ]
    );
  }

  // Link orders to batch to prevent dual posting
  const allOrders = await listProductionOrders(branchId, periodId);
  for (const oid of preview.orderIds) {
    const o = allOrders.find((x) => x.id === oid);
    if (o) {
      o.glPostingStatus = 'posted_batch';
      o.productionGlBatchId = batchRec.id;
      o.completionVoucherId = posted.id;
      o.completionVoucherNo = String(posted.voucherNo);
      o.updatedAt = new Date().toISOString();
      await saveProductionOrderRecord(branchId, o);
    }
  }

  return batchRec;
}

/**
 * Period-End Actual-Cost COGS Adjustment Voucher (without re-posting sales or inventory movements).
 */
export async function postPeriodEndCogsAdjustment(
  branchId: string,
  periodId: string,
  payload: { effectiveDate: string; adjustmentAmountRial: number; description: string },
  actor: AuthUserLike
) {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('ثبت سند تعدیل بهای تمام‌شده پایان دوره فقط برای مدیر یا تاییدکننده حسابداری مجاز است.');
  }
  const effDate = await assertDateInActiveFiscalPeriod(
    branchId,
    periodId,
    payload.effectiveDate,
    'تاریخ سند تعدیل بهای تمام‌شده'
  );
  const amt = roundRial(payload.adjustmentAmountRial);
  if (amt === 0) throw new Error('مبلغ تعدیل بهای تمام‌شده نمی‌تواند صفر باشد.');

  const settings = await getInventorySettings(branchId, periodId);
  const accounts = await ensureAccountsForBranch(branchId, actor);
  const cogsAcc = findAccountByCodeOrId(accounts, settings.cogsAccountId, ['6101']);
  const finAcc = findAccountByCodeOrId(accounts, settings.inventoryFinishedAccountId, ['1303', '1301']);
  if (!cogsAcc || !finAcc) throw new Error('حساب‌های بهای تمام‌شده و موجودی کالای ساخته‌شده تعیین نشده‌اند.');

  const absAmt = Math.abs(amt);
  const desc = clampStr(payload.description || `تعدیل بهای تمام‌شده واقعی پایان دوره (${effDate})`, 400);
  const { voucher } = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: effDate,
      effectiveDate: effDate,
      voucherType: 'adjustment',
      description: desc,
      sourceSystem: 'erp',
      sourceType: 'period_end_cogs_adjustment',
      sourceKey: `cogs_adj:${branchId}:${periodId}:${effDate}:${amt}`,
      lines:
        amt > 0
          ? [
              { accountId: cogsAcc.id, debit: absAmt, credit: 0, description: desc },
              { accountId: finAcc.id, debit: 0, credit: absAmt, description: desc },
            ]
          : [
              { accountId: finAcc.id, debit: absAmt, credit: 0, description: desc },
              { accountId: cogsAcc.id, debit: 0, credit: absAmt, description: desc },
            ],
    },
    actor
  );
  return approveAndPostVoucher(branchId, periodId, voucher.id, actor, { allowSameUserSystemPost: true });
}

/**
 * Inventory Ledger vs GL Reconciliation with explicit visibility of timing differences from pending production batches.
 */
export async function getInventoryGlReconciliation(
  branchId: string,
  periodId: string,
  asOfDate?: string
): Promise<InventoryGlReconciliationSummary> {
  const settings = await getInventorySettings(branchId, periodId);
  const bals = await getInventoryBalances(branchId, periodId, { asOfDate });
  const rawVal = bals.rows.filter((r) => r.itemKind === 'item').reduce((s, r) => s + r.endingValueRial, 0);
  const finVal = bals.rows.filter((r) => r.itemKind === 'product').reduce((s, r) => s + r.endingValueRial, 0);
  const invTotal = rawVal + finVal;

  const tb = await getTrialBalance(branchId, periodId, { dateTo: asOfDate });
  const findBal = (idOrCodes: Array<string | null | undefined>) => {
    const clean = idOrCodes.filter(Boolean) as string[];
    const row = tb.rows.find((r) => clean.includes(r.accountId) || clean.includes(r.code));
    return row ? roundRial(row.endingDebit - row.endingCredit) : 0;
  };
  const glRaw = findBal([settings.inventoryRawAccountId, '1301']);
  const glFin = findBal([settings.inventoryFinishedAccountId, '1303']);
  const glWip = findBal([settings.wipAccountId, '1302']);
  const glTotal = glRaw + glFin + glWip;

  const orders = await listProductionOrders(branchId, periodId);
  const pendingOrders = orders.filter((o) => o.status === 'completed' && o.glPostingStatus === 'pending');
  // Exclude actualMaterialCostRial already debited to WIP; only non-material pending labor/overhead creates timing delta
  const pendingVal = pendingOrders.reduce(
    (s, o) => s + Math.max(0, o.directLaborRial + o.productionOverheadRial),
    0
  );

  const netDiff = invTotal - glTotal;
  const timingAdjDiff = netDiff - pendingVal;
  const status: InventoryGlReconciliationSummary['status'] =
    Math.abs(netDiff) <= 10
      ? 'matched'
      : pendingOrders.length > 0 && Math.abs(timingAdjDiff) <= 10
        ? 'timing_difference'
        : 'mismatch';

  return {
    branchId,
    periodId,
    asOfDate: asOfDate || 'تا امروز',
    valuationMethod: settings.valuationMethod,
    inventoryLedgerRawValueRial: rawVal,
    inventoryLedgerFinishedValueRial: finVal,
    inventoryLedgerTotalValueRial: invTotal,
    glInventoryRawBalanceRial: glRaw,
    glInventoryFinishedBalanceRial: glFin,
    glWipBalanceRial: glWip,
    glTotalInventoryBalanceRial: glTotal,
    pendingProductionGlCount: pendingOrders.length,
    pendingProductionGlValueRial: pendingVal,
    netDifferenceRial: netDiff,
    timingAdjustedDifferenceRial: timingAdjDiff,
    status,
  };
}

// ============================================================================
// 5. COUNTERPARTY SUBLEDGER & CONTROL-ACCOUNT POLICIES (Phase 6)
// ============================================================================

export async function listCounterpartyPolicies(branchId: string): Promise<ErpCounterpartyAccountPolicy[]> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return localSuite.counterpartyPolicies.filter((p) => p.branchId === branchId);
  }
  const res = await pool.query(
    `SELECT branch_id, counterparty_type, group_key, group_label, control_account_id,
            control_account_code, control_account_title, auto_create_subledger, code_prefix,
            updated_by, updated_at
     FROM erp_counterparty_account_policies
     WHERE branch_id = $1
     ORDER BY counterparty_type ASC, group_key ASC`,
    [branchId]
  );
  return res.rows.map((r: any) => ({
    branchId: r.branch_id,
    counterpartyType: r.counterparty_type,
    groupKey: r.group_key,
    groupLabel: r.group_label || 'پیش‌فرض',
    controlAccountId: r.control_account_id,
    controlAccountCode: r.control_account_code || '',
    controlAccountTitle: r.control_account_title || '',
    autoCreateSubledger: Boolean(r.auto_create_subledger),
    codePrefix: r.code_prefix || '',
    updatedBy: r.updated_by || 'system',
    updatedAt: new Date(r.updated_at).toISOString(),
  }));
}

export async function saveCounterpartyPolicy(
  branchId: string,
  periodId: string,
  payload: {
    counterpartyType: 'customer' | 'supplier';
    groupKey?: string;
    groupLabel?: string;
    controlAccountId: string;
    autoCreateSubledger: boolean;
    codePrefix?: string;
  },
  actor: AuthUserLike
): Promise<ErpCounterpartyAccountPolicy> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('تغییر حساب معین کنترلی مشتریان و تأمین‌کنندگان فقط برای مدیر یا تاییدکننده حسابداری مجاز است.');
  }
  const accounts = await ensureAccountsForBranch(branchId, actor);
  const acc = accounts.find((a) => a.id === payload.controlAccountId && a.isActive && a.isPostable);
  if (!acc) throw new Error('حساب معین انتخاب‌شده در کدینگ شعبه معتبر یا قابل ثبت سند نیست.');

  const groupKey = clampStr(payload.groupKey || '__default__', 120) || '__default__';
  const groupLabel = clampStr(
    payload.groupLabel || (groupKey === '__default__' ? 'پیش‌فرض (کل گروه)' : groupKey),
    160
  );
  const codePrefix = clampStr(
    payload.codePrefix || (payload.counterpartyType === 'customer' ? 'CUS' : 'SUP'),
    20
  );
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);

  const prevList = await listCounterpartyPolicies(branchId);
  const prev = prevList.find(
    (p) => p.counterpartyType === payload.counterpartyType && p.groupKey === groupKey
  );

  const rec: ErpCounterpartyAccountPolicy = {
    branchId,
    counterpartyType: payload.counterpartyType,
    groupKey,
    groupLabel,
    controlAccountId: acc.id,
    controlAccountCode: acc.code,
    controlAccountTitle: acc.title,
    autoCreateSubledger: Boolean(payload.autoCreateSubledger),
    codePrefix,
    updatedBy: actorStr,
    updatedAt: nowIso,
  };

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const idx = localSuite.counterpartyPolicies.findIndex(
      (p) => p.branchId === branchId && p.counterpartyType === rec.counterpartyType && p.groupKey === rec.groupKey
    );
    if (idx >= 0) localSuite.counterpartyPolicies[idx] = rec;
    else localSuite.counterpartyPolicies.push(rec);
  } else {
    await pool.query(
      `INSERT INTO erp_counterparty_account_policies (
         branch_id, counterparty_type, group_key, group_label, control_account_id,
         control_account_code, control_account_title, auto_create_subledger, code_prefix,
         updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,NOW())
       ON CONFLICT (branch_id, counterparty_type, group_key) DO UPDATE SET
         group_label = EXCLUDED.group_label,
         control_account_id = EXCLUDED.control_account_id,
         control_account_code = EXCLUDED.control_account_code,
         control_account_title = EXCLUDED.control_account_title,
         auto_create_subledger = EXCLUDED.auto_create_subledger,
         code_prefix = EXCLUDED.code_prefix,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [
        branchId,
        rec.counterpartyType,
        rec.groupKey,
        rec.groupLabel,
        rec.controlAccountId,
        rec.controlAccountCode,
        rec.controlAccountTitle,
        rec.autoCreateSubledger,
        rec.codePrefix,
        actorStr,
      ]
    );
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'counterparty_account_policy',
    entityId: `${rec.counterpartyType}:${rec.groupKey}`,
    action: 'save_counterparty_policy',
    actor,
    details: { before: prev || null, after: rec },
  });

  return rec;
}

async function resolveCounterpartyControlAccount(
  branchId: string,
  counterpartyType: 'customer' | 'supplier',
  groupKey: string,
  accounts: Awaited<ReturnType<typeof ensureAccountsForBranch>>,
  fallbackCodes: string[]
) {
  const policies = await listCounterpartyPolicies(branchId);
  const specific = policies.find((p) => p.counterpartyType === counterpartyType && p.groupKey === groupKey);
  const defPol = policies.find((p) => p.counterpartyType === counterpartyType && p.groupKey === '__default__');
  const preferredId = specific?.controlAccountId || defPol?.controlAccountId || null;
  return findAccountByCodeOrId(accounts, preferredId, fallbackCodes);
}

/**
 * Ensures a stable, non-duplicate accounting subledger exists for a customer or supplier
 * keyed strictly by internal ID / national ID (NEVER by display name alone).
 */
export async function ensureCounterpartySubledger(
  branchId: string,
  payload: {
    counterpartyType: 'customer' | 'supplier';
    counterpartyId: string;
    name: string;
    nationalId?: string | null;
    groupKey?: string | null;
    forceCreate?: boolean;
  },
  actor: AuthUserLike
): Promise<{ subledgerId: string | null; subledgerCode: string | null; created: boolean }> {
  const policies = await listCounterpartyPolicies(branchId);
  const pol =
    policies.find(
      (p) => p.counterpartyType === payload.counterpartyType && p.groupKey === (payload.groupKey || '__default__')
    ) ||
    policies.find((p) => p.counterpartyType === payload.counterpartyType && p.groupKey === '__default__');

  const defaultPrefix = payload.counterpartyType === 'customer' ? 'CUS' : 'SUP';
  const customPolPrefix = pol?.codePrefix && pol.codePrefix.trim() && pol.codePrefix.trim() !== defaultPrefix
    ? pol.codePrefix.trim()
    : null;
  const safeKey = clampStr(payload.counterpartyId, 60).replace(/[^A-Za-z0-9_-]/g, '');
  const legacyCode = `${pol?.codePrefix || defaultPrefix}-${safeKey || crypto.createHash('md5').update(payload.name).digest('hex').slice(0, 8)}`;

  const existingAll = await listSubledgers(branchId);
  const existing = existingAll.filter((s) => s.subledgerType === payload.counterpartyType);
  const hitByCodeOrRef = existing.find(
    (s) =>
      s.code === legacyCode ||
      (s.erpEntityId && s.erpEntityId === payload.counterpartyId) ||
      (payload.nationalId && s.externalRefId && s.externalRefId === payload.nationalId)
  );
  if (hitByCodeOrRef) {
    return { subledgerId: hitByCodeOrRef.id, subledgerCode: hitByCodeOrRef.code, created: false };
  }

  const autoEnabled = pol ? pol.autoCreateSubledger : true;
  if (!autoEnabled && !payload.forceCreate) {
    return { subledgerId: null, subledgerCode: null, created: false };
  }

  const coaCfg = await getCoaNumberingConfig(branchId);
  const code = customPolPrefix
    ? legacyCode
    : suggestNextCoaSubledgerCode(coaCfg, payload.counterpartyType, existingAll);

  const created = await upsertSubledger(
    branchId,
    {
      code,
      title: clampStr(payload.name, 200),
      subledgerType: payload.counterpartyType,
      erpEntityType: payload.counterpartyType,
      erpEntityId: clampStr(payload.counterpartyId, 120),
      externalRefId: payload.nationalId ? clampStr(payload.nationalId, 30) : undefined,
      isActive: true,
    },
    actor
  );
  return { subledgerId: created.id, subledgerCode: created.code, created: true };
}

export async function getCounterpartySubledgerAudit(
  branchId: string,
  payload: {
    customers: Array<{ id: string; code?: string; name: string; nationalId?: string; groupName?: string; accountingCode?: string }>;
    suppliers: Array<{ id: string; code?: string; name: string; nationalId?: string; groupName?: string; accountingCode?: string }>;
  }
): Promise<CounterpartySubledgerAuditReport> {
  const subs = await listSubledgers(branchId);
  const policies = await listCounterpartyPolicies(branchId);
  const issues: CounterpartyAuditItem[] = [];

  const checkGroup = (
    type: 'customer' | 'supplier',
    rows: Array<{ id: string; code?: string; name: string; nationalId?: string; groupName?: string; accountingCode?: string }>
  ) => {
    let mappedCount = 0;
    const natMap = new Map<string, string[]>();
    const nameMap = new Map<string, string[]>();

    for (const r of rows) {
      const matched = subs.find(
        (s) =>
          s.subledgerType === type &&
          ((s.erpEntityId && s.erpEntityId === r.id) ||
            (r.accountingCode && s.code === r.accountingCode) ||
            (r.nationalId && s.externalRefId && s.externalRefId === r.nationalId))
      );
      const pol =
        policies.find((p) => p.counterpartyType === type && p.groupKey === (r.groupName || '__default__')) ||
        policies.find((p) => p.counterpartyType === type && p.groupKey === '__default__');

      if (matched) {
        mappedCount += 1;
      } else {
        issues.push({
          counterpartyType: type,
          id: r.id,
          code: r.code || r.accountingCode || '—',
          name: r.name,
          nationalId: r.nationalId || null,
          groupName: r.groupName || null,
          subledgerId: null,
          subledgerCode: null,
          controlAccountCode: pol?.controlAccountCode || null,
          issueType: 'unmapped',
          issueDetail: 'فاقد حساب تفصیلی متصل در حسابداری است.',
        });
      }

      if (r.nationalId && r.nationalId.trim()) {
        const key = r.nationalId.trim();
        natMap.set(key, [...(natMap.get(key) || []), r.name]);
      }
      const normName = r.name.trim().toLowerCase();
      if (normName) {
        nameMap.set(normName, [...(nameMap.get(normName) || []), r.id]);
      }
    }

    for (const [natId, names] of natMap.entries()) {
      if (names.length > 1) {
        issues.push({
          counterpartyType: type,
          id: `dup-nat-${natId}`,
          code: natId,
          name: names.join(' / '),
          nationalId: natId,
          issueType: 'duplicate_national_id',
          issueDetail: `شناسه/کد ملی تکراری بین ${names.length} طرف حساب`,
        });
      }
    }
    for (const [nm, ids] of nameMap.entries()) {
      if (ids.length > 1) {
        issues.push({
          counterpartyType: type,
          id: `dup-name-${ids[0]}`,
          code: ids.join(',').slice(0, 30),
          name: nm,
          issueType: 'duplicate_name',
          issueDetail: `نام مشابه در ${ids.length} رکورد (تفصیلی باید با شناسه یکتا/کد ملی متمایز شود)`,
        });
      }
    }
    return mappedCount;
  };

  const mappedCustomers = checkGroup('customer', payload.customers || []);
  const mappedSuppliers = checkGroup('supplier', payload.suppliers || []);

  return {
    totalCustomers: (payload.customers || []).length,
    mappedCustomers,
    totalSuppliers: (payload.suppliers || []).length,
    mappedSuppliers,
    unmappedCount: issues.filter((i) => i.issueType === 'unmapped').length,
    duplicateCount: issues.filter((i) => i.issueType !== 'unmapped').length,
    issues,
  };
}

// ============================================================================
// 6. DAILY SURPLUS, RETURNS & WASTE EXPANDABLE TREE REPORT (Phase 7)
// ============================================================================

export async function getDailyWasteSurplusTreeReport(
  branchId: string,
  periodId: string,
  filters?: {
    dateFrom?: string;
    dateTo?: string;
    departmentId?: string;
    itemId?: string;
    status?: string;
    category?: WasteSurplusCategory | '';
  }
): Promise<DailyWasteSurplusTreeReport> {
  const entries: AccWasteSurplusEntry[] = await listWasteSurplusEntries(branchId, periodId);
  return computeDailyWasteSurplusTree(entries, filters);
}

// ============================================================================
// 7. FULL FISCAL PERIOD CASCADE PURGE (ALL ERP / ACCOUNTING / POS / INVENTORY TABLES)
// ============================================================================

export async function purgeFiscalPeriodData(
  branchId: string,
  periodId: string,
  actor: AuthUserLike
): Promise<{ removedServerRows: number; affectedTables: string[] }> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('حذف کامل اطلاعات دوره مالی فقط برای مدیر یا تاییدکننده سیستم مجاز است.');
  }
  const cleanPeriodId = String(periodId || '').trim();
  if (!cleanPeriodId) {
    throw new Error('شناسه دوره مالی نامعتبر است.');
  }

  let removedServerRows = 0;
  const affectedTables: string[] = [];

  // 1. Clean in-memory local fallbacks if active
  const pruneLocal = <T extends { branchId?: string; periodId?: string }>(arr: T[], label: string): T[] => {
    const before = arr.length;
    const next = arr.filter((r) => !(r.branchId === branchId && r.periodId === cleanPeriodId));
    const diff = before - next.length;
    if (diff > 0) {
      removedServerRows += diff;
      affectedTables.push(label);
    }
    return next;
  };
  localSuite.purchaseInvoices = pruneLocal(localSuite.purchaseInvoices, 'local_purchase_invoices');
  localSuite.purchaseReceipts = pruneLocal(localSuite.purchaseReceipts, 'local_purchase_receipts');
  localSuite.productionOrders = pruneLocal(localSuite.productionOrders, 'local_production_orders');
  localSuite.productionGlBatches = pruneLocal(localSuite.productionGlBatches, 'local_production_gl_batches');
  localSuite.productionSuggestions = pruneLocal(localSuite.productionSuggestions, 'local_production_suggestions');
  localOps.fifoLayers = pruneLocal(localOps.fifoLayers, 'local_fifo_layers');
  localOps.inventoryMovements = pruneLocal(localOps.inventoryMovements, 'local_inventory_movements');
  localOps.wasteSurplus = pruneLocal(localOps.wasteSurplus, 'local_waste_surplus');
  localOps.posInvoices = pruneLocal(localOps.posInvoices, 'local_pos_invoices');
  localOps.posShifts = pruneLocal(localOps.posShifts, 'local_pos_shifts');

  // 2. Clean PostgreSQL tables in strict FK child-before-parent order
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return { removedServerRows, affectedTables };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const safeExec = async (label: string, sql: string, params: any[]) => {
      const sp = `sp_${label.replace(/[^a-zA-Z0-9_]/g, '_')}`;
      await client.query(`SAVEPOINT ${sp}`);
      try {
        const r = await client.query(sql, params);
        const cnt = Number(r.rowCount || 0);
        if (cnt > 0) {
          removedServerRows += cnt;
          affectedTables.push(label);
        }
        await client.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await client.query(`RELEASE SAVEPOINT ${sp}`);
        // Ignore undefined_table (42P01) or undefined_column (42703)
        if (err?.code !== '42P01' && err?.code !== '42703') {
          throw err;
        }
      }
    };

    // Child tables referencing parent vouchers without period_id column
    await safeExec(
      'acc_expense_lines',
      `DELETE FROM acc_expense_lines WHERE expense_id IN (SELECT id FROM acc_expense_vouchers WHERE branch_id = $1 AND period_id = $2)`,
      [branchId, cleanPeriodId]
    );
    await safeExec(
      'acc_journal_lines',
      `DELETE FROM acc_journal_lines WHERE voucher_id IN (SELECT id FROM acc_journal_vouchers WHERE branch_id = $1 AND period_id = $2)`,
      [branchId, cleanPeriodId]
    );

    const orderedTables = [
      'acc_inventory_fifo_allocations',
      'acc_inventory_fifo_layers',
      'erp_purchase_receipts',
      'erp_purchase_invoices',
      'acc_purchase_vat_ledger',
      'erp_production_gl_batches',
      'erp_production_orders',
      'erp_production_suggestions',
      'acc_monthly_cogs_closeouts',
      'acc_daily_cogs_ledger',
      'erp_item_conversion_audit',
      'saman_purchase_import_ledger',
      'acc_waste_sale_invoices',
      'acc_waste_surplus_ledger',
      'acc_inventory_movements',
      'pos_invoices',
      'pos_shifts',
      'acc_payroll_gl_vouchers',
      'acc_payroll_settlement_links',
      'acc_expense_vouchers',
      'acc_depreciation_runs',
      'acc_external_post_links',
      'acc_reconciliation_review_audit',
      'acc_reconciliation_reviews',
      'acc_journal_vouchers',
      'acc_voucher_sequences',
      'erp_doc_sequences',
      'acc_tax_settings',
      'acc_vat_change_audit',
      'acc_period_controls',
    ];

    for (const tbl of orderedTables) {
      await safeExec(
        tbl,
        `DELETE FROM ${tbl} WHERE branch_id = $1 AND period_id = $2`,
        [branchId, cleanPeriodId]
      );
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  return { removedServerRows, affectedTables };
}

// ============================================================================
// 8. DOCUMENT RE-SEQUENCING WITH CROSS-REFERENCE CASCADE & CLIENT SYNC
// ============================================================================

export async function syncClientDocSequenceLastValue(
  branchId: string,
  periodId: string,
  payload: { docType: ErpDocumentType; lastValue: number },
  actor: AuthUserLike
): Promise<ErpDocSequenceConfig> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('بروزرسانی شمارنده اسناد فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  if (!ALL_DOC_TYPES.includes(payload.docType)) {
    throw new Error('نوع سند معتبر نیست.');
  }
  const safeLast = Math.max(0, Math.floor(Number(payload.lastValue || 0)));
  const configs = await listDocSequenceConfigs(branchId, periodId);
  const cfg = configs.find((c) => c.docType === payload.docType)!;
  const effectivePeriodKey = cfg.scopeMode === 'branch_global' ? '__global__' : periodId;
  const seqKey = `doc_${payload.docType}`;
  const { pg, pool } = await getOpsPool(branchId);

  if (!pg || !pool) {
    localOps.seq.set(`${seqKey}:${branchId}:${effectivePeriodKey}`, safeLast);
  } else {
    await pool.query(
      `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (branch_id, period_id, seq_type) DO UPDATE SET
         last_value = EXCLUDED.last_value,
         updated_at = NOW()`,
      [branchId, effectivePeriodKey, seqKey, safeLast]
    );
  }

  const refreshed = await listDocSequenceConfigs(branchId, periodId);
  return refreshed.find((c) => c.docType === payload.docType)!;
}

export async function rewindDocSequenceOnDelete(
  branchId: string,
  periodId: string,
  payload: { docType: ErpDocumentType; remainingMax?: number; deletedSeq?: number },
  actor: AuthUserLike
): Promise<ErpDocSequenceConfig> {
  if (!ALL_DOC_TYPES.includes(payload.docType)) {
    throw new Error('نوع سند معتبر نیست.');
  }
  const configs = await listDocSequenceConfigs(branchId, periodId);
  const cfg = configs.find((c) => c.docType === payload.docType)!;
  const effectivePeriodKey = cfg.scopeMode === 'branch_global' ? '__global__' : periodId;
  const seqKey = `doc_${payload.docType}`;
  const { pg, pool } = await getOpsPool(branchId);

  const backingQueryMap: Partial<Record<ErpDocumentType, { sql: string; params: any[] }>> = {
    journal_voucher: {
      sql:
        cfg.scopeMode === 'branch_global'
          ? `SELECT COALESCE(MAX(voucher_no), 0)::int AS max_num FROM acc_journal_vouchers WHERE branch_id = $1`
          : `SELECT COALESCE(MAX(voucher_no), 0)::int AS max_num FROM acc_journal_vouchers WHERE branch_id = $1 AND period_id = $2`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    expense_voucher: {
      sql:
        cfg.scopeMode === 'branch_global'
          ? `SELECT COALESCE(MAX(NULLIF(regexp_replace(expense_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM acc_expense_vouchers WHERE branch_id = $1`
          : `SELECT COALESCE(MAX(NULLIF(regexp_replace(expense_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM acc_expense_vouchers WHERE branch_id = $1 AND period_id = $2`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    purchase_invoice: {
      sql: `SELECT COALESCE(MAX(NULLIF(regexp_replace(doc_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM erp_purchase_invoices WHERE branch_id = $1${cfg.scopeMode === 'branch_global' ? '' : ' AND period_id = $2'}`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    purchase_receipt: {
      sql: `SELECT COALESCE(MAX(NULLIF(regexp_replace(doc_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM erp_purchase_receipts WHERE branch_id = $1${cfg.scopeMode === 'branch_global' ? '' : ' AND period_id = $2'}`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    production_order: {
      sql: `SELECT COALESCE(MAX(NULLIF(regexp_replace(order_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM erp_production_orders WHERE branch_id = $1${cfg.scopeMode === 'branch_global' ? '' : ' AND period_id = $2'}`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    waste_surplus: {
      sql: `SELECT COALESCE(MAX(NULLIF(regexp_replace(doc_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM acc_waste_surplus_ledger WHERE branch_id = $1${cfg.scopeMode === 'branch_global' ? '' : ' AND period_id = $2'}`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
    sale_invoice: {
      sql: `SELECT COALESCE(MAX(NULLIF(regexp_replace(invoice_no, '[^0-9]', '', 'g'), '')::bigint), 0)::bigint AS max_num FROM pos_invoices WHERE branch_id = $1${cfg.scopeMode === 'branch_global' ? '' : ' AND period_id = $2'}`,
      params: cfg.scopeMode === 'branch_global' ? [branchId] : [branchId, periodId],
    },
  };

  if (!pg || !pool) {
    const currentLast = localOps.seq.get(`${seqKey}:${branchId}:${effectivePeriodKey}`) ?? (cfg.lastValue || 0);
    const requestedMax =
      typeof payload.remainingMax === 'number' && Number.isFinite(payload.remainingMax)
        ? Math.max(0, Math.floor(payload.remainingMax))
        : currentLast;
    // Security invariant: deletion rewind can NEVER inflate last_value upward
    const targetVal = Math.min(currentLast, requestedMax);
    localOps.seq.set(`${seqKey}:${branchId}:${effectivePeriodKey}`, targetVal);
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const curSeqRes = await client.query(
        `SELECT last_value FROM erp_doc_sequences
         WHERE branch_id = $1 AND period_id = $2 AND seq_type = $3
         FOR UPDATE`,
        [branchId, effectivePeriodKey, seqKey]
      );
      const currentLast = curSeqRes.rowCount ? Math.max(0, Number(curSeqRes.rows[0].last_value || 0)) : Math.max(0, cfg.lastValue || 0);

      let serverMax = currentLast;
      const backing = backingQueryMap[payload.docType];
      if (backing) {
        await client.query('SAVEPOINT sp_seq_max');
        try {
          const maxRes = await client.query(backing.sql, backing.params);
          const rawMax = Number(maxRes.rows[0]?.max_num || 0);
          serverMax = Number.isFinite(rawMax) && rawMax >= 0 ? Math.floor(rawMax) : currentLast;
          await client.query('RELEASE SAVEPOINT sp_seq_max');
        } catch (err: any) {
          await client.query('ROLLBACK TO SAVEPOINT sp_seq_max');
          await client.query('RELEASE SAVEPOINT sp_seq_max');
          if (err?.code !== '42P01' && err?.code !== '42703') throw err;
        }
      } else if (typeof payload.deletedSeq === 'number' && payload.deletedSeq === currentLast && currentLast > 0) {
        // For client-only doc types without a PG table, only allow stepping back by 1 when deleting the exact tip
        serverMax = currentLast - 1;
      }

      // Never trust client remainingMax to inflate or arbitrarily drop server-backed sequence
      const targetVal = Math.min(currentLast, serverMax);
      await client.query(
        `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (branch_id, period_id, seq_type) DO UPDATE SET
           last_value = LEAST(erp_doc_sequences.last_value, EXCLUDED.last_value),
           updated_at = NOW()`,
        [branchId, effectivePeriodKey, seqKey, targetVal]
      );
      if (payload.docType === 'journal_voucher' || payload.docType === 'expense_voucher') {
        const accSeqKey = payload.docType === 'journal_voucher' ? 'journal' : 'expense';
        await client.query(
          `INSERT INTO acc_voucher_sequences (branch_id, period_id, seq_key, last_number, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (branch_id, period_id, seq_key) DO UPDATE SET
             last_number = LEAST(acc_voucher_sequences.last_number, EXCLUDED.last_number),
             updated_at = NOW()`,
          [branchId, effectivePeriodKey, accSeqKey, targetVal]
        );
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  const refreshed = await listDocSequenceConfigs(branchId, periodId);
  return refreshed.find((c) => c.docType === payload.docType)!;
}

export interface ClientDocCascadeChange {
  id: string;
  oldNo: string;
  newNo: string;
}

export interface ClientDocCascadeResult {
  docType: ErpDocumentType;
  dryRun: boolean;
  cascadedRefsCount: number;
  cascadedTargets: string[];
}

export async function applyClientDocCascadeInPg(
  branchId: string,
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    changes: ClientDocCascadeChange[];
    dryRun?: boolean;
  },
  actor: AuthUserLike
): Promise<ClientDocCascadeResult> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('بروزرسانی ارجاعات اسناد فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  const docType = payload.docType;
  const dryRun = Boolean(payload.dryRun);
  const cleanChanges = (Array.isArray(payload.changes) ? payload.changes : [])
    .map((c) => ({
      id: String(c?.id || '').trim(),
      oldNo: String(c?.oldNo || '').trim(),
      newNo: String(c?.newNo || '').trim(),
    }))
    .filter((c) => c.id && c.newNo);

  if (cleanChanges.length === 0) {
    return { docType, dryRun, cascadedRefsCount: 0, cascadedTargets: [] };
  }

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    return { docType, dryRun, cascadedRefsCount: 0, cascadedTargets: [] };
  }

  const client = await pool.connect();
  let cascadedRefsCount = 0;
  const cascadedTargets: string[] = [];
  const CHUNK_SIZE = 500;

  try {
    if (!dryRun) await client.query('BEGIN');

    const runStep = async (
      label: string,
      countFn: (ids: string[], oldNos: string[]) => Promise<number>,
      updateFn?: (ids: string[], oldNos: string[], newNos: string[]) => Promise<number>
    ) => {
      const sp = `sp_cl_${label.length}_${cascadedTargets.length}`;
      if (!dryRun) await client.query(`SAVEPOINT ${sp}`);
      try {
        let totalHits = 0;
        for (let offset = 0; offset < cleanChanges.length; offset += CHUNK_SIZE) {
          const slice = cleanChanges.slice(offset, offset + CHUNK_SIZE);
          const ids = slice.map((c) => c.id);
          const oldNos = slice.map((c) => c.oldNo);
          const newNos = slice.map((c) => c.newNo);
          if (dryRun || !updateFn) {
            totalHits += await countFn(ids, oldNos);
          } else {
            totalHits += await updateFn(ids, oldNos, newNos);
          }
        }
        if (totalHits > 0) {
          cascadedRefsCount += totalHits;
          cascadedTargets.push(`${label} (${totalHits})`);
        }
        if (!dryRun) await client.query(`RELEASE SAVEPOINT ${sp}`);
      } catch (err: any) {
        if (!dryRun) {
          await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          await client.query(`RELEASE SAVEPOINT ${sp}`);
        }
        if (err?.code !== '42P01' && err?.code !== '42703') {
          throw err;
        }
      }
    };

    if (docType === 'treasury_receipt') {
      await runStep(
        'فاکتورهای فروش متصل (POS / سپیدار)',
        async (ids, oldNos) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM pos_invoices
             WHERE branch_id = $1 AND period_id = $2
               AND (linked_treasury_receipt_id = ANY($3::text[])
                 OR (COALESCE(linked_treasury_receipt_no, '') <> '' AND linked_treasury_receipt_no = ANY($4::text[])))`,
            [branchId, periodId, ids, oldNos.filter(Boolean)]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE pos_invoices AS p
             SET linked_treasury_receipt_no = v.new_no,
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, old_no, new_no)
             WHERE p.branch_id = $4 AND p.period_id = $5
               AND (p.linked_treasury_receipt_id = v.id
                 OR (v.old_no <> '' AND p.linked_treasury_receipt_no = v.old_no))
               AND COALESCE(p.linked_treasury_receipt_no, '') <> v.new_no`,
            [ids, oldNos, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (docType === 'treasury_payment') {
      await runStep(
        'لینک پرداختی‌های حقوق و دستمزد',
        async (ids, oldNos) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_payroll_settlement_links
             WHERE branch_id = $1 AND period_id = $2
               AND (treasury_payment_id = ANY($3::text[])
                 OR (COALESCE(treasury_payment_no, '') <> '' AND treasury_payment_no = ANY($4::text[])))`,
            [branchId, periodId, ids, oldNos.filter(Boolean)]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_payroll_settlement_links AS l
             SET treasury_payment_no = v.new_no
             FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, old_no, new_no)
             WHERE l.branch_id = $4 AND l.period_id = $5
               AND (l.treasury_payment_id = v.id OR (v.old_no <> '' AND l.treasury_payment_no = v.old_no))
               AND COALESCE(l.treasury_payment_no, '') <> v.new_no`,
            [ids, oldNos, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (docType === 'personnel_code') {
      await runStep(
        'کد پرسنل در لینک تسویه‌های حقوق',
        async (_ids, oldNos) => {
          const validOlds = oldNos.filter(Boolean);
          if (validOlds.length === 0) return 0;
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_payroll_settlement_links
             WHERE branch_id = $1 AND period_id = $2 AND employee_code = ANY($3::text[])`,
            [branchId, periodId, validOlds]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (_ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_payroll_settlement_links AS l
             SET employee_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(old_no, new_no)
             WHERE l.branch_id = $3 AND l.period_id = $4
               AND v.old_no <> '' AND l.employee_code = v.old_no AND l.employee_code <> v.new_no`,
            [oldNos, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد پرسنل در قراردادها، لیست حقوق و اسناد تسویه (SQL)',
        async (_ids, oldNos) => {
          const validOlds = oldNos.filter(Boolean);
          if (validOlds.length === 0) return 0;
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM app_collection_records
             WHERE collection_key IN ('payrollItems','personnelContracts','personnelAllocations','personnelSettlements')
               AND data->>'periodId' = $1
               AND data->>'employeeCode' = ANY($2::text[])`,
            [periodId, validOlds]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (_ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, '{employeeCode}', to_jsonb(v.new_no), true),
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[]) AS v(old_no, new_no)
             WHERE r.collection_key IN ('payrollItems','personnelContracts','personnelAllocations','personnelSettlements')
               AND r.data->>'periodId' = $3
               AND v.old_no <> '' AND r.data->>'employeeCode' = v.old_no
               AND COALESCE(r.data->>'employeeCode', '') <> v.new_no`,
            [oldNos, newNos, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد پرسنل در انتساب شیفت‌ها (SQL)',
        async (_ids, oldNos) => {
          const validOlds = oldNos.filter(Boolean);
          if (validOlds.length === 0) return 0;
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM app_collection_records
             WHERE collection_key = 'shiftAssignments'
               AND data->>'periodId' = $1
               AND (data->>'employeeCode' = ANY($2::text[]) OR data->>'substitutedEmployeeCode' = ANY($2::text[]))`,
            [periodId, validOlds]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (_ids, oldNos, newNos) => {
          const r1 = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, '{employeeCode}', to_jsonb(v.new_no), true),
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[]) AS v(old_no, new_no)
             WHERE r.collection_key = 'shiftAssignments'
               AND r.data->>'periodId' = $3
               AND v.old_no <> '' AND r.data->>'employeeCode' = v.old_no
               AND COALESCE(r.data->>'employeeCode', '') <> v.new_no`,
            [oldNos, newNos, periodId]
          );
          const r2 = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, '{substitutedEmployeeCode}', to_jsonb(v.new_no), true),
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[]) AS v(old_no, new_no)
             WHERE r.collection_key = 'shiftAssignments'
               AND r.data->>'periodId' = $3
               AND v.old_no <> '' AND r.data->>'substitutedEmployeeCode' = v.old_no
               AND COALESCE(r.data->>'substitutedEmployeeCode', '') <> v.new_no`,
            [oldNos, newNos, periodId]
          );
          return Number(r1.rowCount || 0) + Number(r2.rowCount || 0);
        }
      );
    }

    if (
      [
        'treasury_receipt',
        'treasury_payment',
        'treasury_settlement',
        'treasury_barter',
        'treasury_barter_contract',
        'treasury_shift_closeout',
        'personnel_settlement',
      ].includes(docType)
    ) {
      await runStep(
        'ارجاع اسناد حسابداری',
        async (_ids, oldNos) => {
          const validOlds = oldNos.filter(Boolean);
          if (validOlds.length === 0) return 0;
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_journal_vouchers
             WHERE branch_id = $1 AND period_id = $2 AND reference_no = ANY($3::text[])`,
            [branchId, periodId, validOlds]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (_ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_journal_vouchers AS j
             SET reference_no = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(old_no, new_no)
             WHERE j.branch_id = $3 AND j.period_id = $4
               AND v.old_no <> '' AND j.reference_no = v.old_no AND j.reference_no <> v.new_no`,
            [oldNos, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (docType === 'customer_profile') {
      await runStep(
        'کد مشتری در فاکتورهای فروش (POS / سپیدار)',
        async (ids, oldNos) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM pos_invoices
             WHERE branch_id = $1 AND period_id = $2
               AND (customer_id = ANY($3::text[]) OR (COALESCE(customer_code, '') <> '' AND customer_code = ANY($4::text[])))`,
            [branchId, periodId, ids, oldNos.filter(Boolean)]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE pos_invoices AS p
             SET customer_code = v.new_no
             FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, old_no, new_no)
             WHERE p.branch_id = $4 AND p.period_id = $5
               AND (p.customer_id = v.id OR (v.old_no <> '' AND p.customer_code = v.old_no))
               AND COALESCE(p.customer_code, '') <> v.new_no`,
            [ids, oldNos, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد مشتری در تراکنش‌های فروش دوره',
        async (ids, oldNos) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM app_collection_records
             WHERE collection_key = 'salesTransactions'
               AND data->>'periodId' = $1
               AND (data->>'customerId' = ANY($2::text[])
                 OR (COALESCE(data->>'customerCode', '') <> '' AND data->>'customerCode' = ANY($3::text[])))`,
            [periodId, ids, oldNos.filter(Boolean)]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, '{customerCode}', to_jsonb(v.new_no), true),
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, old_no, new_no)
             WHERE r.collection_key = 'salesTransactions'
               AND r.data->>'periodId' = $4
               AND (r.data->>'customerId' = v.id OR (v.old_no <> '' AND r.data->>'customerCode' = v.old_no))
               AND COALESCE(r.data->>'customerCode', '') <> v.new_no`,
            [ids, oldNos, newNos, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (docType === 'product_catalog') {
      await runStep(
        'کد محصول در سفارش‌های تولید',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM erp_production_orders
             WHERE branch_id = $1 AND period_id = $2 AND product_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE erp_production_orders AS o
             SET product_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE o.branch_id = $3 AND o.period_id = $4 AND o.product_id = v.id
               AND COALESCE(o.product_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در گردش‌های انبار',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_inventory_movements
             WHERE branch_id = $1 AND period_id = $2 AND item_kind = 'product' AND item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_inventory_movements AS m
             SET item_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE m.branch_id = $3 AND m.period_id = $4 AND m.item_kind = 'product' AND m.item_id = v.id
               AND COALESCE(m.item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در دفتر ضایعات و مازاد',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_waste_surplus_ledger
             WHERE branch_id = $1 AND period_id = $2 AND item_kind = 'product' AND item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_waste_surplus_ledger AS w
             SET item_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE w.branch_id = $3 AND w.period_id = $4 AND w.item_kind = 'product' AND w.item_id = v.id
               AND COALESCE(w.item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در قوانین مالیاتی (VAT)',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_vat_item_rules
             WHERE branch_id = $1 AND period_id = $2 AND target_type = 'product' AND target_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_vat_item_rules AS vr
             SET target_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE vr.branch_id = $3 AND vr.period_id = $4 AND vr.target_type = 'product' AND vr.target_id = v.id
               AND COALESCE(vr.target_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در سفارش‌های آنلاین',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM online_order_items WHERE product_id = ANY($1::text[])`,
            [ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE online_order_items AS oi
             SET product_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE oi.product_id = v.id AND COALESCE(oi.product_code, '') <> v.new_no`,
            [ids, newNos]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در سطرهای فاکتورهای فروش (POS / سپیدار)',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM pos_invoices p
             WHERE p.branch_id = $1 AND p.period_id = $2
               AND EXISTS (
                 SELECT 1 FROM jsonb_array_elements(p.lines_json) AS elem
                 WHERE elem->>'productId' = ANY($3::text[])
               )`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE pos_invoices AS p
             SET lines_json = (
               SELECT COALESCE(
                 jsonb_agg(
                   CASE
                     WHEN m.new_no IS NOT NULL
                       THEN jsonb_set(elem, '{productCode}', to_jsonb(m.new_no), true)
                     ELSE elem
                   END
                 ),
                 '[]'::jsonb
               )
               FROM jsonb_array_elements(p.lines_json) AS elem
               LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no)
                 ON (elem->>'productId') = m.id
             ),
             updated_at = NOW()
             WHERE p.branch_id = $3 AND p.period_id = $4
               AND EXISTS (
                 SELECT 1 FROM jsonb_array_elements(p.lines_json) AS elem
                 WHERE elem->>'productId' = ANY($1::text[])
               )`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در لایه‌های FIFO انبار',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_inventory_fifo_layers
             WHERE branch_id = $1 AND period_id = $2 AND item_kind = 'product' AND item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_inventory_fifo_layers AS fl
             SET item_code = v.new_no, updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE fl.branch_id = $3 AND fl.period_id = $4 AND fl.item_kind = 'product' AND fl.item_id = v.id
               AND COALESCE(fl.item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول مقصد تبدیل در دفتر ضایعات و مازاد',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_waste_surplus_ledger
             WHERE branch_id = $1 AND period_id = $2 AND target_item_kind = 'product' AND target_item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_waste_surplus_ledger AS w
             SET target_item_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE w.branch_id = $3 AND w.period_id = $4 AND w.target_item_kind = 'product' AND w.target_item_id = v.id
               AND COALESCE(w.target_item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول (WIP) در مواد مصرفی و BOM سفارش‌های تولید',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM erp_production_orders o
             WHERE o.branch_id = $1 AND o.period_id = $2
               AND (
                 EXISTS (SELECT 1 FROM jsonb_array_elements(o.bom_snapshot_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($3::text[]))
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.actual_consumptions_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($3::text[]))
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.returned_materials_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($3::text[]))
               )`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE erp_production_orders AS o
             SET bom_snapshot_json = (
                   SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                   FROM jsonb_array_elements(o.bom_snapshot_json) AS elem
                   LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'componentKind') IN ('product','wip') AND (elem->>'componentId') = m.id
                 ),
                 actual_consumptions_json = (
                   SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                   FROM jsonb_array_elements(o.actual_consumptions_json) AS elem
                   LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'componentKind') IN ('product','wip') AND (elem->>'componentId') = m.id
                 ),
                 returned_materials_json = (
                   SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                   FROM jsonb_array_elements(o.returned_materials_json) AS elem
                   LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'componentKind') IN ('product','wip') AND (elem->>'componentId') = m.id
                 )
             WHERE o.branch_id = $3 AND o.period_id = $4
               AND (
                 EXISTS (SELECT 1 FROM jsonb_array_elements(o.bom_snapshot_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($1::text[]))
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.actual_consumptions_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($1::text[]))
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.returned_materials_json) e WHERE e->>'componentKind' IN ('product','wip') AND e->>'componentId' = ANY($1::text[]))
               )`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در پیشنهادهای تولید و فاکتورهای خرید/ضایعات',
        async (ids) => {
          const [r1, r2, r3, r4] = await Promise.all([
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_production_suggestions s
               WHERE s.branch_id = $1 AND s.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.lines_json) e WHERE e->>'productId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_purchase_invoices p
               WHERE p.branch_id = $1 AND p.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_purchase_receipts r
               WHERE r.branch_id = $1 AND r.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM acc_waste_sale_invoices w
               WHERE w.branch_id = $1 AND w.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
          ]);
          return Number(r1.rows[0]?.cnt || 0) + Number(r2.rows[0]?.cnt || 0) + Number(r3.rows[0]?.cnt || 0) + Number(r4.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const [u1, u2, u3, u4] = await Promise.all([
            client.query(
              `UPDATE erp_production_suggestions AS s
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{productCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(s.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'productId') = m.id
               )
               WHERE s.branch_id = $3 AND s.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(s.lines_json) e WHERE e->>'productId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE erp_purchase_invoices AS p
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(p.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'itemKind') = 'product' AND (elem->>'itemId') = m.id
               )
               WHERE p.branch_id = $3 AND p.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE erp_purchase_receipts AS r
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(r.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'itemKind') = 'product' AND (elem->>'itemId') = m.id
               )
               WHERE r.branch_id = $3 AND r.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE acc_waste_sale_invoices AS w
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(w.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON (elem->>'itemKind') = 'product' AND (elem->>'itemId') = m.id
               )
               WHERE w.branch_id = $3 AND w.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.lines_json) e WHERE e->>'itemKind' = 'product' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
          ]);
          return Number(u1.rowCount || 0) + Number(u2.rowCount || 0) + Number(u3.rowCount || 0) + Number(u4.rowCount || 0);
        }
      );

      await runStep(
        'کد محصول در تراکنش‌های فروش دوره (SQL)',
        async (ids, oldNos) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM app_collection_records
             WHERE collection_key = 'salesTransactions'
               AND data->>'periodId' = $1
               AND (data->>'productId' = ANY($2::text[])
                 OR (COALESCE(data->>'productCode', '') <> '' AND data->>'productCode' = ANY($3::text[])))`,
            [periodId, ids, oldNos.filter(Boolean)]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, oldNos, newNos) => {
          const r = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, '{productCode}', to_jsonb(v.new_no), true),
                 updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[], $3::text[]) AS v(id, old_no, new_no)
             WHERE r.collection_key = 'salesTransactions'
               AND r.data->>'periodId' = $4
               AND (r.data->>'productId' = v.id OR (v.old_no <> '' AND r.data->>'productCode' = v.old_no))
               AND COALESCE(r.data->>'productCode', '') <> v.new_no`,
            [ids, oldNos, newNos, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (docType === 'item_catalog') {
      await runStep(
        'کد کالا در گردش‌های انبار',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_inventory_movements
             WHERE branch_id = $1 AND period_id = $2 AND item_kind = 'item' AND item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_inventory_movements AS m
             SET item_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE m.branch_id = $3 AND m.period_id = $4 AND m.item_kind = 'item' AND m.item_id = v.id
               AND COALESCE(m.item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد کالا در لایه‌های FIFO انبار',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_inventory_fifo_layers
             WHERE branch_id = $1 AND period_id = $2 AND item_kind = 'item' AND item_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_inventory_fifo_layers AS fl
             SET item_code = v.new_no, updated_at = NOW()
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE fl.branch_id = $3 AND fl.period_id = $4 AND fl.item_kind = 'item' AND fl.item_id = v.id
               AND COALESCE(fl.item_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );

      await runStep(
        'کد کالا در دفتر ضایعات و مازاد',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_waste_surplus_ledger
             WHERE branch_id = $1 AND period_id = $2
               AND ((item_kind = 'item' AND item_id = ANY($3::text[]))
                 OR (target_item_kind = 'item' AND target_item_id = ANY($3::text[])))`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const [r1, r2] = await Promise.all([
            client.query(
              `UPDATE acc_waste_surplus_ledger AS w
               SET item_code = v.new_no
               FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
               WHERE w.branch_id = $3 AND w.period_id = $4 AND w.item_kind = 'item' AND w.item_id = v.id
                 AND COALESCE(w.item_code, '') <> v.new_no`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE acc_waste_surplus_ledger AS w
               SET target_item_code = v.new_no
               FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
               WHERE w.branch_id = $3 AND w.period_id = $4 AND w.target_item_kind = 'item' AND w.target_item_id = v.id
                 AND COALESCE(w.target_item_code, '') <> v.new_no`,
              [ids, newNos, branchId, periodId]
            ),
          ]);
          return Number(r1.rowCount || 0) + Number(r2.rowCount || 0);
        }
      );

      await runStep(
        'کد کالا در فاکتورها و رسیدهای خرید، تولید و فروش ضایعات',
        async (ids) => {
          const [r1, r2, r3, r4] = await Promise.all([
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_purchase_invoices p
               WHERE p.branch_id = $1 AND p.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_purchase_receipts r
               WHERE r.branch_id = $1 AND r.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM acc_waste_sale_invoices w
               WHERE w.branch_id = $1 AND w.period_id = $2
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($3::text[]))`,
              [branchId, periodId, ids]
            ),
            client.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt FROM erp_production_orders o
               WHERE o.branch_id = $1 AND o.period_id = $2
                 AND (
                   EXISTS (SELECT 1 FROM jsonb_array_elements(o.bom_snapshot_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($3::text[]))
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.actual_consumptions_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($3::text[]))
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.returned_materials_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($3::text[]))
                 )`,
              [branchId, periodId, ids]
            ),
          ]);
          return Number(r1.rows[0]?.cnt || 0) + Number(r2.rows[0]?.cnt || 0) + Number(r3.rows[0]?.cnt || 0) + Number(r4.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const [u1, u2, u3, u4] = await Promise.all([
            client.query(
              `UPDATE erp_purchase_invoices AS p
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(p.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'itemKind', 'item') = 'item' AND (elem->>'itemId') = m.id
               )
               WHERE p.branch_id = $3 AND p.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(p.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE erp_purchase_receipts AS r
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(r.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'itemKind', 'item') = 'item' AND (elem->>'itemId') = m.id
               )
               WHERE r.branch_id = $3 AND r.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(r.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE acc_waste_sale_invoices AS w
               SET lines_json = (
                 SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{itemCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                 FROM jsonb_array_elements(w.lines_json) AS elem
                 LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'itemKind', 'item') = 'item' AND (elem->>'itemId') = m.id
               )
               WHERE w.branch_id = $3 AND w.period_id = $4
                 AND EXISTS (SELECT 1 FROM jsonb_array_elements(w.lines_json) e WHERE COALESCE(e->>'itemKind', 'item') = 'item' AND e->>'itemId' = ANY($1::text[]))`,
              [ids, newNos, branchId, periodId]
            ),
            client.query(
              `UPDATE erp_production_orders AS o
               SET bom_snapshot_json = (
                     SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                     FROM jsonb_array_elements(o.bom_snapshot_json) AS elem
                     LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'componentKind', 'item') = 'item' AND (elem->>'componentId') = m.id
                   ),
                   actual_consumptions_json = (
                     SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                     FROM jsonb_array_elements(o.actual_consumptions_json) AS elem
                     LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'componentKind', 'item') = 'item' AND (elem->>'componentId') = m.id
                   ),
                   returned_materials_json = (
                     SELECT COALESCE(jsonb_agg(CASE WHEN m.new_no IS NOT NULL THEN jsonb_set(elem, '{componentCode}', to_jsonb(m.new_no), true) ELSE elem END), '[]'::jsonb)
                     FROM jsonb_array_elements(o.returned_materials_json) AS elem
                     LEFT JOIN UNNEST($1::text[], $2::text[]) AS m(id, new_no) ON COALESCE(elem->>'componentKind', 'item') = 'item' AND (elem->>'componentId') = m.id
                   )
               WHERE o.branch_id = $3 AND o.period_id = $4
                 AND (
                   EXISTS (SELECT 1 FROM jsonb_array_elements(o.bom_snapshot_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($1::text[]))
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.actual_consumptions_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($1::text[]))
                   OR EXISTS (SELECT 1 FROM jsonb_array_elements(o.returned_materials_json) e WHERE COALESCE(e->>'componentKind', 'item') = 'item' AND e->>'componentId' = ANY($1::text[]))
                 )`,
              [ids, newNos, branchId, periodId]
            ),
          ]);
          return Number(u1.rowCount || 0) + Number(u2.rowCount || 0) + Number(u3.rowCount || 0) + Number(u4.rowCount || 0);
        }
      );

      await runStep(
        'کد کالا در قوانین مالیاتی (VAT)',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM acc_vat_item_rules
             WHERE branch_id = $1 AND period_id = $2 AND target_type = 'item' AND target_id = ANY($3::text[])`,
            [branchId, periodId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE acc_vat_item_rules AS vr
             SET target_code = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE vr.branch_id = $3 AND vr.period_id = $4 AND vr.target_type = 'item' AND vr.target_id = v.id
               AND COALESCE(vr.target_code, '') <> v.new_no`,
            [ids, newNos, branchId, periodId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    // Always update Sepidar staging display label (`suggested_erp_label`) while keeping
    // Sepidar original `doc_number` & `source_id` untouched.
    if (
      [
        'treasury_receipt',
        'treasury_payment',
        'treasury_settlement',
        'customer_profile',
        'supplier_profile',
        'product_catalog',
        'item_catalog',
      ].includes(docType)
    ) {
      await runStep(
        'برچسب نمایشی در تطبیق سپیدار (با حفظ کد مبدأ سپیدار)',
        async (ids) => {
          const r = await client.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt FROM sepidar_staging_records
             WHERE branch_id = $1 AND erp_record_id = ANY($2::text[])`,
            [branchId, ids]
          );
          return Number(r.rows[0]?.cnt || 0);
        },
        async (ids, _oldNos, newNos) => {
          const r = await client.query(
            `UPDATE sepidar_staging_records AS s
             SET suggested_erp_label = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE s.branch_id = $3 AND s.erp_record_id = v.id
               AND COALESCE(s.suggested_erp_label, '') <> v.new_no`,
            [ids, newNos, branchId]
          );
          return Number(r.rowCount || 0);
        }
      );
    }

    if (!dryRun) await client.query('COMMIT');
    return { docType, dryRun, cascadedRefsCount, cascadedTargets };
  } catch (err) {
    if (!dryRun) await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

function extractMaxSeqFromStrings(values: string[], prefix: string, separator: string): number {
  let maxSeq = 0;
  const fullPrefix = `${prefix}${separator}`;
  const resolvedFullPrefix = fullPrefix.replace(/\{YEAR\}/gi, '\\d{4}');
  const prefixRegex = resolvedFullPrefix ? new RegExp(`^${resolvedFullPrefix}(\\d+)$`) : null;
  for (const raw of values) {
    const s = String(raw || '').trim();
    if (!s) continue;
    if (prefixRegex) {
      const m = s.match(prefixRegex);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
        continue;
      }
    }
    const tail = s.match(/(\d+)$/);
    if (tail) {
      const n = Number(tail[1]);
      if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    }
  }
  return maxSeq;
}

export async function syncAllServerDocSequencesFromLiveData(
  branchId: string,
  periodId: string,
  actor: AuthUserLike
): Promise<{ updated: Array<{ docType: ErpDocumentType; lastValue: number }> }> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('همگام‌سازی شمارنده‌های سرور فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }

  const SERVER_TABLE_SPEC: Partial<
    Record<ErpDocumentType, { table: string; noCol: string; extraWhere?: string; noPeriodCol?: boolean }>
  > = {
    sale_invoice: { table: 'pos_invoices', noCol: 'invoice_no' },
    purchase_invoice: { table: 'erp_purchase_invoices', noCol: 'doc_no' },
    purchase_receipt: { table: 'erp_purchase_receipts', noCol: 'receipt_no' },
    inventory_issue: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      extraWhere: `AND movement_type IN ('sale_issue','production_issue','waste_issue','manual_issue','purchase_return')`,
    },
    warehouse_transfer: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      extraWhere: `AND movement_type IN ('transfer_in','transfer_out')`,
    },
    production_receipt: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      extraWhere: `AND movement_type = 'production_receipt'`,
    },
    stock_count: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      extraWhere: `AND movement_type = 'stock_count_adjustment'`,
    },
    journal_voucher: { table: 'acc_journal_vouchers', noCol: 'voucher_no' },
    production_order: { table: 'erp_production_orders', noCol: 'order_no' },
    waste_surplus: { table: 'acc_waste_surplus_ledger', noCol: 'doc_no' },
    waste_sale_invoice: { table: 'acc_waste_sale_invoices', noCol: 'invoice_no' },
    expense_voucher: { table: 'acc_expense_vouchers', noCol: 'expense_no' },
    online_order: { table: 'online_orders', noCol: 'public_order_code', noPeriodCol: true },
  };

  const configs = await listDocSequenceConfigs(branchId, periodId);
  const { pg, pool } = await getOpsPool(branchId);
  const updated: Array<{ docType: ErpDocumentType; lastValue: number }> = [];
  if (!pg || !pool) return { updated };

  for (const cfg of configs) {
    const spec = SERVER_TABLE_SPEC[cfg.docType];
    if (!spec) continue;
    const isGlobal = spec.noPeriodCol || cfg.scopeMode === 'branch_global';
    const effectivePeriodKey = cfg.scopeMode === 'branch_global' ? '__global__' : periodId;
    try {
      const sql = isGlobal
        ? `SELECT ${spec.noCol}::text AS doc_no FROM ${spec.table} WHERE branch_id = $1 ${spec.extraWhere || ''}`
        : `SELECT ${spec.noCol}::text AS doc_no FROM ${spec.table} WHERE branch_id = $1 AND period_id = $2 ${spec.extraWhere || ''}`;
      const res = await pool.query<{ doc_no: string }>(sql, isGlobal ? [branchId] : [branchId, periodId]);
      const trueMax = extractMaxSeqFromStrings(
        res.rows.map((r) => String(r.doc_no || '')),
        cfg.prefix,
        cfg.separator
      );
      await pool.query(
        `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (branch_id, period_id, seq_type) DO UPDATE SET
           last_value = EXCLUDED.last_value,
           updated_at = NOW()`,
        [branchId, effectivePeriodKey, `doc_${cfg.docType}`, trueMax]
      );
      if (cfg.docType === 'journal_voucher' || cfg.docType === 'expense_voucher') {
        const accSeqKey = cfg.docType === 'journal_voucher' ? 'journal' : 'expense';
        await pool
          .query(
            `INSERT INTO acc_voucher_sequences (branch_id, period_id, seq_key, last_number, updated_at)
             VALUES ($1, $2, $3, $4, NOW())
             ON CONFLICT (branch_id, period_id, seq_key) DO UPDATE SET
               last_number = EXCLUDED.last_number,
               updated_at = NOW()`,
            [branchId, periodId, accSeqKey, trueMax]
          )
          .catch(() => undefined);
      }
      updated.push({ docType: cfg.docType, lastValue: trueMax });
    } catch {
      // ignore absent optional table
    }
  }

  return { updated };
}

export async function resequenceServerDocuments(
  branchId: string,
  periodId: string,
  payload: {
    docType: ErpDocumentType;
    dryRun?: boolean;
    prefix?: string;
    separator?: string;
    padLength?: number;
    startNumber?: number;
    scopeMode?: 'branch_period' | 'branch_global';
  },
  actor: AuthUserLike
): Promise<ErpResequenceResult> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('مرتب‌سازی شماره اسناد فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  if (!ALL_DOC_TYPES.includes(payload.docType)) {
    throw new Error('نوع سند انتخاب‌شده معتبر نیست.');
  }

  const configs = await listDocSequenceConfigs(branchId, periodId);
  const currentCfg = configs.find((c) => c.docType === payload.docType)!;
  const effectiveScopeMode: 'branch_period' | 'branch_global' =
    payload.scopeMode === 'branch_global'
      ? 'branch_global'
      : payload.scopeMode === 'branch_period'
      ? 'branch_period'
      : currentCfg.scopeMode;
  const prefix = clampStr(payload.prefix ?? currentCfg.prefix, 24).replace(/[^A-Za-z0-9\u0600-\u06FF_{}-]/g, '') || currentCfg.prefix;
  const separator = clampStr(payload.separator ?? currentCfg.separator, 3);
  const padLength = 1;
  const startNumber = Math.max(1, Math.floor(Number(payload.startNumber ?? currentCfg.startNumber ?? 1)));
  const dryRun = Boolean(payload.dryRun);
  const docType = payload.docType;

  interface PrimarySpec {
    table: string;
    noCol: string;
    dateCol: string;
    extraWhere?: string;
    noPeriodCol?: boolean;
    integerNo?: boolean;
    cascades: Array<{ label: string; table: string; col: string; isInteger?: boolean; noPeriodCol?: boolean }>;
  }

  const SPEC_MAP: Partial<Record<ErpDocumentType, PrimarySpec>> = {
    sale_invoice: {
      table: 'pos_invoices',
      noCol: 'invoice_no',
      dateCol: 'sale_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
        { label: 'رزروهای کیف پول صندوق', table: 'customer_wallet_reservations', col: 'pos_invoice_number', noPeriodCol: true },
      ],
    },
    purchase_invoice: {
      table: 'erp_purchase_invoices',
      noCol: 'doc_no',
      dateCol: 'effective_date',
      cascades: [
        { label: 'رسیدهای خرید انبار', table: 'erp_purchase_receipts', col: 'purchase_invoice_no' },
        { label: 'دفتر مالیات خرید (VAT)', table: 'acc_purchase_vat_ledger', col: 'purchase_doc_no' },
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    purchase_receipt: {
      table: 'erp_purchase_receipts',
      noCol: 'receipt_no',
      dateCol: 'effective_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    inventory_issue: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      dateCol: 'effective_date',
      extraWhere: `AND movement_type IN ('sale_issue','production_issue','waste_issue','manual_issue','purchase_return')`,
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
      ],
    },
    warehouse_transfer: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      dateCol: 'effective_date',
      extraWhere: `AND movement_type IN ('transfer_in','transfer_out')`,
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    production_receipt: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      dateCol: 'effective_date',
      extraWhere: `AND movement_type = 'production_receipt'`,
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    stock_count: {
      table: 'acc_inventory_movements',
      noCol: 'movement_no',
      dateCol: 'effective_date',
      extraWhere: `AND movement_type = 'stock_count_adjustment'`,
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    journal_voucher: {
      table: 'acc_journal_vouchers',
      noCol: 'voucher_no',
      dateCol: 'effective_date',
      integerNo: true,
      cascades: [
        { label: 'فاکتورهای خرید (سند اصلی)', table: 'erp_purchase_invoices', col: 'journal_voucher_no' },
        { label: 'فاکتورهای خرید (سند برگشتی)', table: 'erp_purchase_invoices', col: 'reversal_voucher_no' },
        { label: 'رسیدهای خرید (سند اصلی)', table: 'erp_purchase_receipts', col: 'journal_voucher_no' },
        { label: 'رسیدهای خرید (سند برگشتی)', table: 'erp_purchase_receipts', col: 'reversal_voucher_no' },
        { label: 'فاکتورهای فروش POS (فروش)', table: 'pos_invoices', col: 'sale_voucher_no' },
        { label: 'فاکتورهای فروش POS (بهای تمام‌شده)', table: 'pos_invoices', col: 'cogs_voucher_no' },
        { label: 'فاکتورهای فروش POS (دریافت)', table: 'pos_invoices', col: 'receipt_voucher_no' },
        { label: 'گردش‌های انبار', table: 'acc_inventory_movements', col: 'journal_voucher_no' },
        { label: 'دفتر ضایعات و مازاد (سند اصلی)', table: 'acc_waste_surplus_ledger', col: 'journal_voucher_no' },
        { label: 'دفتر ضایعات و مازاد (سند برگشتی)', table: 'acc_waste_surplus_ledger', col: 'reversal_journal_voucher_no' },
        { label: 'فاکتورهای فروش ضایعات (سند اصلی)', table: 'acc_waste_sale_invoices', col: 'journal_voucher_no' },
        { label: 'فاکتورهای فروش ضایعات (سند برگشتی)', table: 'acc_waste_sale_invoices', col: 'reversal_voucher_no' },
        { label: 'سفارش‌های تولید (مصرف)', table: 'erp_production_orders', col: 'consumption_voucher_no' },
        { label: 'سفارش‌های تولید (تکمیل)', table: 'erp_production_orders', col: 'completion_voucher_no' },
        { label: 'اسناد تجمیعی تولید', table: 'erp_production_gl_batches', col: 'journal_voucher_no' },
        { label: 'اسناد برگشتی تولید', table: 'erp_production_gl_batches', col: 'reversal_voucher_no' },
        { label: 'دفتر مالیات خرید (VAT)', table: 'acc_purchase_vat_ledger', col: 'journal_voucher_no' },
        { label: 'اسناد حقوق و دستمزد (اصلی)', table: 'acc_payroll_gl_vouchers', col: 'journal_voucher_no' },
        { label: 'اسناد حقوق و دستمزد (برگشتی)', table: 'acc_payroll_gl_vouchers', col: 'reversal_voucher_no' },
        { label: 'تسویه‌های حقوق', table: 'acc_payroll_settlement_links', col: 'journal_voucher_no' },
        { label: 'اسناد هزینه', table: 'acc_expense_vouchers', col: 'linked_journal_voucher_no', isInteger: true },
        { label: 'لینک اسناد سیستم‌های بیرونی (سپیدار/سامان)', table: 'acc_external_post_links', col: 'journal_voucher_no' },
        { label: 'اسناد استهلاک دارایی ثابت', table: 'acc_depreciation_runs', col: 'journal_voucher_no' },
        { label: 'بهای تمام‌شده روزانه (سند روزانه)', table: 'acc_daily_cogs_ledger', col: 'legacy_daily_voucher_no' },
        { label: 'بهای تمام‌شده روزانه (بستن ماهانه)', table: 'acc_daily_cogs_ledger', col: 'monthly_close_voucher_no' },
        { label: 'بستن بهای تمام‌شده ماهانه (سند تجمیعی)', table: 'acc_monthly_cogs_closeouts', col: 'consolidated_voucher_no' },
        { label: 'بستن بهای تمام‌شده ماهانه (سند برگشتی)', table: 'acc_monthly_cogs_closeouts', col: 'reversal_voucher_no' },
      ],
    },
    production_order: {
      table: 'erp_production_orders',
      noCol: 'order_no',
      dateCol: 'planned_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
        { label: 'لایه‌های FIFO', table: 'acc_inventory_fifo_layers', col: 'source_doc_no' },
      ],
    },
    waste_surplus: {
      table: 'acc_waste_surplus_ledger',
      noCol: 'doc_no',
      dateCol: 'effective_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
      ],
    },
    waste_sale_invoice: {
      table: 'acc_waste_sale_invoices',
      noCol: 'invoice_no',
      dateCol: 'sale_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
      ],
    },
    expense_voucher: {
      table: 'acc_expense_vouchers',
      noCol: 'expense_no',
      dateCol: 'effective_date',
      cascades: [
        { label: 'ارجاع اسناد حسابداری', table: 'acc_journal_vouchers', col: 'reference_no' },
      ],
    },
    online_order: {
      table: 'online_orders',
      noCol: 'public_order_code',
      dateCol: 'created_at',
      noPeriodCol: true,
      cascades: [
        { label: 'فاکتورهای فروش آنلاین', table: 'pos_invoices', col: 'external_source_code', noPeriodCol: true },
        { label: 'پاداش‌های کش‌بک سفارش آنلاین', table: 'customer_wallet_grants', col: 'source_order_code', noPeriodCol: true },
        { label: 'رزروهای کیف پول سفارش آنلاین', table: 'customer_wallet_reservations', col: 'order_code', noPeriodCol: true },
        { label: 'دفترکل کیف پول سفارش آنلاین', table: 'customer_wallet_ledger', col: 'order_code', noPeriodCol: true },
      ],
    },
  };

  const spec = SPEC_MAP[docType];
  if (!spec) {
    throw new Error('این نوع سند در سمت کلاینت نگهداری می‌شود و باید از طریق مرتب‌سازی بخش‌های پایه اجرا شود.');
  }

  const { pg, pool } = await getOpsPool(branchId);

  // Fallback in-memory local store mode
  if (!pg || !pool) {
    const pickLocalList = (): Array<{ id: string; getNo: () => string; setNo: (v: string) => void; date: string; createdAt: string }> => {
      if (docType === 'purchase_invoice') {
        return localSuite.purchaseInvoices
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.docNo, setNo: (v) => { r.docNo = v; }, date: r.effectiveDate, createdAt: r.createdAt }));
      }
      if (docType === 'purchase_receipt') {
        return localSuite.purchaseReceipts
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.receiptNo, setNo: (v) => { r.receiptNo = v; }, date: r.effectiveDate, createdAt: r.createdAt }));
      }
      if (docType === 'production_order') {
        return localSuite.productionOrders
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.orderNo, setNo: (v) => { r.orderNo = v; }, date: r.plannedDate, createdAt: r.createdAt }));
      }
      if (docType === 'sale_invoice') {
        return localOps.posInvoices
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.invoiceNo, setNo: (v) => { r.invoiceNo = v; }, date: r.saleDate, createdAt: r.createdAt }));
      }
      if (docType === 'waste_surplus') {
        return localOps.wasteSurplus
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.docNo, setNo: (v) => { r.docNo = v; }, date: r.effectiveDate, createdAt: r.createdAt }));
      }
      if (docType === 'waste_sale_invoice') {
        return localOps.wasteSaleInvoices
          .filter((r) => r.branchId === branchId && r.periodId === periodId)
          .map((r) => ({ id: r.id, getNo: () => r.invoiceNo, setNo: (v) => { r.invoiceNo = v; }, date: r.saleDate, createdAt: r.createdAt }));
      }
      if (['inventory_issue', 'warehouse_transfer', 'production_receipt', 'stock_count'].includes(docType)) {
        const matchTypes: Record<string, string[]> = {
          inventory_issue: ['sale_issue', 'production_issue', 'waste_issue', 'manual_issue', 'purchase_return'],
          warehouse_transfer: ['transfer_in', 'transfer_out'],
          production_receipt: ['production_receipt'],
          stock_count: ['stock_count_adjustment'],
        };
        const allowed = matchTypes[docType] || [];
        return localOps.inventoryMovements
          .filter((r) => r.branchId === branchId && r.periodId === periodId && allowed.includes(r.movementType))
          .map((r) => ({ id: r.id, getNo: () => r.movementNo, setNo: (v) => { r.movementNo = v; }, date: r.effectiveDate, createdAt: r.createdAt }));
      }
      return [];
    };

    const items = pickLocalList().sort((a, b) =>
      `${a.date}|${a.createdAt}|${a.id}`.localeCompare(`${b.date}|${b.createdAt}|${b.id}`)
    );
    const changes: Array<{ id: string; oldNo: string; newNo: string; date: string; setNo: (v: string) => void }> = [];
    items.forEach((it, idx) => {
      const seqNum = startNumber + idx;
      const newNo = formatDocumentNumber({ prefix, separator, padLength, sequenceNumber: seqNum });
      changes.push({ id: it.id, oldNo: it.getNo(), newNo, date: it.date, setNo: it.setNo });
    });

    let cascadedRefsCount = 0;
    const cascadedTargets: string[] = [];

    if (!dryRun && changes.length > 0) {
      const oldToNew = new Map<string, string>();
      for (const ch of changes) {
        if (ch.oldNo && ch.oldNo !== ch.newNo) oldToNew.set(ch.oldNo, ch.newNo);
        ch.setNo(ch.newNo);
      }
      if (oldToNew.size > 0) {
        if (docType === 'purchase_invoice') {
          let c = 0;
          for (const rc of localSuite.purchaseReceipts) {
            if (rc.branchId === branchId && rc.periodId === periodId && rc.purchaseInvoiceNo && oldToNew.has(rc.purchaseInvoiceNo)) {
              rc.purchaseInvoiceNo = oldToNew.get(rc.purchaseInvoiceNo)!;
              c++;
            }
          }
          if (c > 0) {
            cascadedRefsCount += c;
            cascadedTargets.push('رسیدهای خرید انبار');
          }
        }
        let fifoC = 0;
        for (const fl of localOps.fifoLayers) {
          if (fl.branchId === branchId && fl.periodId === periodId && fl.sourceDocNo && oldToNew.has(fl.sourceDocNo)) {
            fl.sourceDocNo = oldToNew.get(fl.sourceDocNo)!;
            fifoC++;
          }
        }
        if (fifoC > 0) {
          cascadedRefsCount += fifoC;
          cascadedTargets.push('لایه‌های FIFO');
        }
      }
      const newLastValue = startNumber + changes.length - 1;
      const effectivePeriodKey = currentCfg.scopeMode === 'branch_global' ? '__global__' : periodId;
      localOps.seq.set(`doc_${docType}:${branchId}:${effectivePeriodKey}`, newLastValue);
    }

    return {
      docType,
      dryRun,
      affectedCount: changes.filter((c) => c.oldNo !== c.newNo).length,
      cascadedRefsCount,
      newLastValue: changes.length > 0 ? startNumber + changes.length - 1 : currentCfg.lastValue,
      previewSamples: changes.slice(0, 15).map((c) => ({ id: c.id, oldNo: c.oldNo, newNo: c.newNo, date: c.date })),
      cascadedTargets,
    };
  }

  // PostgreSQL atomic re-sequencing with two-phase collision-safe rename + cascade
  const client = await pool.connect();
  try {
    const querySql = spec.noPeriodCol
      ? `
        SELECT id, ${spec.noCol}::text AS doc_no, COALESCE(${spec.dateCol}::text, '') AS eff_date
        FROM ${spec.table}
        WHERE branch_id = $1 ${spec.extraWhere || ''}
        ORDER BY ${spec.dateCol} ASC NULLS LAST, created_at ASC NULLS LAST, id ASC
      `
      : `
        SELECT id, ${spec.noCol}::text AS doc_no, COALESCE(${spec.dateCol}::text, '') AS eff_date
        FROM ${spec.table}
        WHERE branch_id = $1 AND period_id = $2 ${spec.extraWhere || ''}
        ORDER BY ${spec.dateCol} ASC NULLS LAST, created_at ASC NULLS LAST, id ASC
      `;

    let rows: Array<{ id: string; doc_no: string; eff_date: string }> = [];
    try {
      const res = await client.query(querySql, spec.noPeriodCol ? [branchId] : [branchId, periodId]);
      rows = res.rows;
    } catch (err: any) {
      if (err?.code === '42P01' || err?.code === '42703') {
        return {
          docType,
          dryRun,
          affectedCount: 0,
          cascadedRefsCount: 0,
          newLastValue: currentCfg.lastValue,
          previewSamples: [],
          cascadedTargets: [],
        };
      }
      throw err;
    }

    const plan = rows.map((r, idx) => {
      const seqNum = startNumber + idx;
      const newNo = spec.integerNo
        ? String(seqNum)
        : formatDocumentNumber({ prefix, separator, padLength, sequenceNumber: seqNum });
      return {
        id: String(r.id),
        oldNo: String(r.doc_no || ''),
        newNo,
        seqNum,
        date: String(r.eff_date || ''),
      };
    });

    const changedRows = plan.filter((p) => p.oldNo !== p.newNo);
    const newLastValue = plan.length > 0 ? startNumber + plan.length - 1 : 0;
    const scopeCascadesToPeriod = !spec.noPeriodCol && currentCfg.scopeMode !== 'branch_global';

    if (dryRun) {
      let estimatedCascade = 0;
      const previewTargets: string[] = [];
      const oldNos = changedRows.map((c) => c.oldNo).filter(Boolean);
      if (oldNos.length > 0) {
        for (const cas of spec.cascades) {
          try {
            if (cas.isInteger) {
              const oldInts = oldNos.map((n) => Number(n)).filter((n) => Number.isInteger(n));
              if (oldInts.length === 0) continue;
              const usePeriod = scopeCascadesToPeriod && !cas.noPeriodCol;
              const cntRes = await client.query(
                usePeriod
                  ? `SELECT COUNT(*)::int AS cnt FROM ${cas.table} WHERE branch_id = $1 AND period_id = $2 AND ${cas.col} = ANY($3::int[])`
                  : `SELECT COUNT(*)::int AS cnt FROM ${cas.table} WHERE branch_id = $1 AND ${cas.col} = ANY($2::int[])`,
                usePeriod ? [branchId, periodId, oldInts] : [branchId, oldInts]
              );
              const cnt = Number(cntRes.rows[0]?.cnt || 0);
              if (cnt > 0) {
                estimatedCascade += cnt;
                previewTargets.push(`${cas.label} (${cnt})`);
              }
            } else {
              const usePeriod = scopeCascadesToPeriod && !cas.noPeriodCol;
              const cntRes = await client.query(
                usePeriod
                  ? `SELECT COUNT(*)::int AS cnt FROM ${cas.table} WHERE branch_id = $1 AND period_id = $2 AND ${cas.col} = ANY($3::text[])`
                  : `SELECT COUNT(*)::int AS cnt FROM ${cas.table} WHERE branch_id = $1 AND ${cas.col} = ANY($2::text[])`,
                usePeriod ? [branchId, periodId, oldNos] : [branchId, oldNos]
              );
              const cnt = Number(cntRes.rows[0]?.cnt || 0);
              if (cnt > 0) {
                estimatedCascade += cnt;
                previewTargets.push(`${cas.label} (${cnt})`);
              }
            }
          } catch {
            // table or column absent on this deployment
          }
        }
      }
      return {
        docType,
        dryRun,
        affectedCount: changedRows.length,
        cascadedRefsCount: estimatedCascade,
        newLastValue,
        previewSamples: plan.slice(0, 15).map((p) => ({ id: p.id, oldNo: p.oldNo, newNo: p.newNo, date: p.date })),
        cascadedTargets: previewTargets,
      };
    }

    await client.query('BEGIN');
    const stageToken = crypto.randomUUID().slice(0, 8);
    let cascadedRefsCount = 0;
    const cascadedTargets: string[] = [];

    const CHUNK_SIZE = 1000;

    if (changedRows.length > 0) {
      // Phase 1: Stage primary document numbers to temporary unique values in batched UNNEST chunks
      for (let offset = 0; offset < changedRows.length; offset += CHUNK_SIZE) {
        const slice = changedRows.slice(offset, offset + CHUNK_SIZE);
        const ids = slice.map((ch) => ch.id);
        if (spec.integerNo) {
          const temps = slice.map((_, idx) => -(1_000_000 + offset + idx));
          await client.query(
            `UPDATE ${spec.table} AS t
             SET ${spec.noCol} = v.tmp_no
             FROM UNNEST($1::text[], $2::int[]) AS v(id, tmp_no)
             WHERE t.id = v.id AND t.branch_id = $3`,
            [ids, temps, branchId]
          );
        } else {
          const temps = slice.map((_, idx) => `__RSQ_${stageToken}_${offset + idx}`);
          await client.query(
            `UPDATE ${spec.table} AS t
             SET ${spec.noCol} = v.tmp_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, tmp_no)
             WHERE t.id = v.id AND t.branch_id = $3`,
            [ids, temps, branchId]
          );
        }
      }

      // Phase 2: Assign final formatted numbers on primary table in batched UNNEST chunks
      // NOTE: External source columns (e.g. external_source_code / sepidar doc_number) are preserved untouched.
      for (let offset = 0; offset < changedRows.length; offset += CHUNK_SIZE) {
        const slice = changedRows.slice(offset, offset + CHUNK_SIZE);
        const ids = slice.map((ch) => ch.id);
        if (spec.integerNo) {
          const finals = slice.map((ch) => ch.seqNum);
          await client.query(
            `UPDATE ${spec.table} AS t
             SET ${spec.noCol} = v.new_no
             FROM UNNEST($1::text[], $2::int[]) AS v(id, new_no)
             WHERE t.id = v.id AND t.branch_id = $3`,
            [ids, finals, branchId]
          );
        } else {
          const finals = slice.map((ch) => ch.newNo);
          await client.query(
            `UPDATE ${spec.table} AS t
             SET ${spec.noCol} = v.new_no
             FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
             WHERE t.id = v.id AND t.branch_id = $3`,
            [ids, finals, branchId]
          );
        }
      }

      // Phase 3: Cascade updated numbers across every referencing table (batched two-phase staging with SAVEPOINT safety)
      const cascadePairs = changedRows
        .map((ch, idx) => ({ oldNo: ch.oldNo, newNo: ch.newNo, stageNo: `__RSQC_${stageToken}_${idx}` }))
        .filter((p) => Boolean(p.oldNo));

      for (let cIdx = 0; cIdx < spec.cascades.length; cIdx++) {
        const cas = spec.cascades[cIdx];
        const usePeriod = scopeCascadesToPeriod && !cas.noPeriodCol;
        const sp = `sp_cas_${cIdx}`;
        await client.query(`SAVEPOINT ${sp}`);
        try {
          let tblCount = 0;
          if (cas.isInteger) {
            const intPairs = cascadePairs
              .map((p, idx) => ({
                oldInt: Number(p.oldNo),
                newInt: Number(p.newNo),
                stageInt: -(1_000_000 + idx),
              }))
              .filter((p) => Number.isInteger(p.oldInt) && Number.isInteger(p.newInt));
            for (let offset = 0; offset < intPairs.length; offset += CHUNK_SIZE) {
              const slice = intPairs.slice(offset, offset + CHUNK_SIZE);
              const oldInts = slice.map((p) => p.oldInt);
              const stageInts = slice.map((p) => p.stageInt);
              const r1 = await client.query(
                usePeriod
                  ? `UPDATE ${cas.table} AS t SET ${cas.col} = v.stage_no
                     FROM UNNEST($1::int[], $2::int[]) AS v(old_no, stage_no)
                     WHERE t.branch_id = $3 AND t.period_id = $4 AND t.${cas.col} = v.old_no`
                  : `UPDATE ${cas.table} AS t SET ${cas.col} = v.stage_no
                     FROM UNNEST($1::int[], $2::int[]) AS v(old_no, stage_no)
                     WHERE t.branch_id = $3 AND t.${cas.col} = v.old_no`,
                usePeriod ? [oldInts, stageInts, branchId, periodId] : [oldInts, stageInts, branchId]
              );
              tblCount += Number(r1.rowCount || 0);
            }
            if (tblCount > 0) {
              for (let offset = 0; offset < intPairs.length; offset += CHUNK_SIZE) {
                const slice = intPairs.slice(offset, offset + CHUNK_SIZE);
                const stageInts = slice.map((p) => p.stageInt);
                const newInts = slice.map((p) => p.newInt);
                await client.query(
                  usePeriod
                    ? `UPDATE ${cas.table} AS t SET ${cas.col} = v.new_no
                       FROM UNNEST($1::int[], $2::int[]) AS v(stage_no, new_no)
                       WHERE t.branch_id = $3 AND t.period_id = $4 AND t.${cas.col} = v.stage_no`
                    : `UPDATE ${cas.table} AS t SET ${cas.col} = v.new_no
                       FROM UNNEST($1::int[], $2::int[]) AS v(stage_no, new_no)
                       WHERE t.branch_id = $3 AND t.${cas.col} = v.stage_no`,
                  usePeriod ? [stageInts, newInts, branchId, periodId] : [stageInts, newInts, branchId]
                );
              }
              cascadedRefsCount += tblCount;
              cascadedTargets.push(`${cas.label} (${tblCount})`);
            }
          } else {
            for (let offset = 0; offset < cascadePairs.length; offset += CHUNK_SIZE) {
              const slice = cascadePairs.slice(offset, offset + CHUNK_SIZE);
              const oldNos = slice.map((p) => p.oldNo);
              const stageNos = slice.map((p) => p.stageNo);
              const r1 = await client.query(
                usePeriod
                  ? `UPDATE ${cas.table} AS t
                     SET ${cas.col} = v.stage_no
                     FROM UNNEST($1::text[], $2::text[]) AS v(old_no, stage_no)
                     WHERE t.branch_id = $3 AND t.period_id = $4 AND t.${cas.col} = v.old_no`
                  : `UPDATE ${cas.table} AS t
                     SET ${cas.col} = v.stage_no
                     FROM UNNEST($1::text[], $2::text[]) AS v(old_no, stage_no)
                     WHERE t.branch_id = $3 AND t.${cas.col} = v.old_no`,
                usePeriod ? [oldNos, stageNos, branchId, periodId] : [oldNos, stageNos, branchId]
              );
              tblCount += Number(r1.rowCount || 0);
            }
            if (tblCount > 0) {
              for (let offset = 0; offset < cascadePairs.length; offset += CHUNK_SIZE) {
                const slice = cascadePairs.slice(offset, offset + CHUNK_SIZE);
                const stageNos = slice.map((p) => p.stageNo);
                const newNos = slice.map((p) => p.newNo);
                await client.query(
                  usePeriod
                    ? `UPDATE ${cas.table} AS t
                       SET ${cas.col} = v.new_no
                       FROM UNNEST($1::text[], $2::text[]) AS v(stage_no, new_no)
                       WHERE t.branch_id = $3 AND t.period_id = $4 AND t.${cas.col} = v.stage_no`
                    : `UPDATE ${cas.table} AS t
                       SET ${cas.col} = v.new_no
                       FROM UNNEST($1::text[], $2::text[]) AS v(stage_no, new_no)
                       WHERE t.branch_id = $3 AND t.${cas.col} = v.stage_no`,
                  usePeriod ? [stageNos, newNos, branchId, periodId] : [stageNos, newNos, branchId]
                );
              }
              cascadedRefsCount += tblCount;
              cascadedTargets.push(`${cas.label} (${tblCount})`);
            }
          }
          await client.query(`RELEASE SAVEPOINT ${sp}`);
        } catch (err: any) {
          await client.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          await client.query(`RELEASE SAVEPOINT ${sp}`);
          if (err?.code !== '42P01' && err?.code !== '42703') {
            throw err;
          }
        }
      }

      // Sync Sepidar staging display label (`suggested_erp_label`) without touching Sepidar `doc_number`
      if (docType === 'sale_invoice' || docType === 'purchase_invoice') {
        const spSep = 'sp_cas_sep_lbl';
        await client.query(`SAVEPOINT ${spSep}`);
        try {
          for (let offset = 0; offset < changedRows.length; offset += CHUNK_SIZE) {
            const slice = changedRows.slice(offset, offset + CHUNK_SIZE);
            await client.query(
              `UPDATE sepidar_staging_records AS s
               SET suggested_erp_label = v.new_no
               FROM UNNEST($1::text[], $2::text[]) AS v(id, new_no)
               WHERE s.branch_id = $3 AND s.erp_record_id = v.id
                 AND COALESCE(s.suggested_erp_label, '') <> v.new_no`,
              [slice.map((c) => c.id), slice.map((c) => c.newNo), branchId]
            );
          }
          await client.query(`RELEASE SAVEPOINT ${spSep}`);
        } catch (err: any) {
          await client.query(`ROLLBACK TO SAVEPOINT ${spSep}`);
          await client.query(`RELEASE SAVEPOINT ${spSep}`);
          if (err?.code !== '42P01' && err?.code !== '42703') {
            throw err;
          }
        }
      }
    }

    // Phase 4: ALWAYS sync sequence counter & config (even when changedRows.length === 0 or rows.length === 0)
    const effectivePeriodKey = effectiveScopeMode === 'branch_global' ? '__global__' : periodId;
    await client.query(
      `INSERT INTO erp_doc_sequences (branch_id, period_id, seq_type, last_value, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (branch_id, period_id, seq_type) DO UPDATE SET
         last_value = EXCLUDED.last_value,
         updated_at = NOW()`,
      [branchId, effectivePeriodKey, `doc_${docType}`, newLastValue]
    );

    if (docType === 'journal_voucher' || docType === 'expense_voucher') {
      const accSeqKey = docType === 'journal_voucher' ? 'journal' : 'expense';
      const spAccSeq = 'sp_rsq_acc_vseq';
      await client.query(`SAVEPOINT ${spAccSeq}`);
      try {
        await client.query(
          `INSERT INTO acc_voucher_sequences (branch_id, period_id, seq_key, last_number, updated_at)
           VALUES ($1, $2, $3, $4, NOW())
           ON CONFLICT (branch_id, period_id, seq_key) DO UPDATE SET
             last_number = EXCLUDED.last_number,
             updated_at = NOW()`,
          [branchId, periodId, accSeqKey, newLastValue]
        );
        await client.query(`RELEASE SAVEPOINT ${spAccSeq}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spAccSeq}`);
        await client.query(`RELEASE SAVEPOINT ${spAccSeq}`);
        if (err?.code !== '42P01' && err?.code !== '42703') throw err;
      }
    }

    const actorStr = actorName(actor);
    await client.query(
      `INSERT INTO erp_doc_sequence_configs (
         branch_id, period_id, doc_type, prefix, separator, pad_length, start_number, scope_mode, updated_by, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
       ON CONFLICT (branch_id, period_id, doc_type) DO UPDATE SET
         prefix = EXCLUDED.prefix,
         separator = EXCLUDED.separator,
         pad_length = EXCLUDED.pad_length,
         start_number = EXCLUDED.start_number,
         scope_mode = EXCLUDED.scope_mode,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [branchId, periodId, docType, prefix, separator, padLength, startNumber, effectiveScopeMode, actorStr]
    );

    await client.query('COMMIT');

    await logAccountingAudit({
      branchId,
      periodId,
      entityType: 'doc_sequence_resequence',
      entityId: `${branchId}:${periodId}:${docType}`,
      action: 'resequence_documents',
      actor,
      details: {
        docType,
        prefix,
        separator,
        padLength,
        startNumber,
        affectedCount: changedRows.length,
        cascadedRefsCount,
        cascadedTargets,
        newLastValue,
      },
    });

    return {
      docType,
      dryRun: false,
      affectedCount: changedRows.length,
      cascadedRefsCount,
      newLastValue,
      previewSamples: plan.slice(0, 15).map((p) => ({ id: p.id, oldNo: p.oldNo, newNo: p.newNo, date: p.date })),
      cascadedTargets,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// ============================================================================
// 11. CHART OF ACCOUNTS (گروه / کل / معین / تفصیلی) NUMBERING CONFIG & RESEQUENCING
// ============================================================================

const COA_NUMBERING_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS erp_coa_numbering_configs (
    branch_id TEXT PRIMARY KEY,
    config_json JSONB NOT NULL,
    updated_by TEXT NOT NULL DEFAULT 'system',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )
`;

const ensuredCoaNumberingPools = new WeakSet<object>();

async function ensureCoaNumberingTable(pool: any): Promise<void> {
  if (!pool || ensuredCoaNumberingPools.has(pool)) return;
  await pool.query(COA_NUMBERING_TABLE_DDL);
  ensuredCoaNumberingPools.add(pool);
}

export async function getCoaNumberingConfig(branchId: string): Promise<ErpCoaNumberingConfig> {
  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    const saved = localSuite.coaNumberingConfigs.get(branchId);
    return saved ? normalizeCoaNumberingConfig(saved, branchId) : createDefaultCoaNumberingConfig(branchId);
  }
  await ensureCoaNumberingTable(pool);
  const res = await pool.query(
    `SELECT config_json, updated_by, updated_at FROM erp_coa_numbering_configs WHERE branch_id = $1`,
    [branchId]
  );
  if (res.rows.length === 0) {
    return createDefaultCoaNumberingConfig(branchId);
  }
  const row = res.rows[0];
  const parsed =
    row.config_json && typeof row.config_json === 'object'
      ? row.config_json
      : typeof row.config_json === 'string'
      ? JSON.parse(row.config_json)
      : {};
  return normalizeCoaNumberingConfig(
    {
      ...parsed,
      updatedBy: String(row.updated_by || 'system'),
      updatedAt: row.updated_at ? new Date(row.updated_at).toISOString() : new Date().toISOString(),
    },
    branchId
  );
}

export async function saveCoaNumberingConfig(
  branchId: string,
  payload: Partial<ErpCoaNumberingConfig>,
  actor: AuthUserLike
): Promise<ErpCoaNumberingConfig> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('تغییر تنظیمات شماره‌گذاری کدینگ حسابداری فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  const prev = await getCoaNumberingConfig(branchId);
  const nowIso = new Date().toISOString();
  const actorStr = actorName(actor);
  const normalized = normalizeCoaNumberingConfig(
    {
      ...payload,
      updatedBy: actorStr,
      updatedAt: nowIso,
    },
    branchId
  );

  const { pg, pool } = await getOpsPool(branchId);
  if (!pg || !pool) {
    localSuite.coaNumberingConfigs.set(branchId, normalized);
  } else {
    await ensureCoaNumberingTable(pool);
    await pool.query(
      `INSERT INTO erp_coa_numbering_configs (branch_id, config_json, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, NOW())
       ON CONFLICT (branch_id) DO UPDATE SET
         config_json = EXCLUDED.config_json,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [branchId, JSON.stringify(normalized), actorStr]
    );
  }

  await logAccountingAudit({
    branchId,
    entityType: 'coa_numbering_config',
    entityId: `${branchId}:coa_numbering`,
    action: 'save_coa_numbering_config',
    actor,
    details: { before: prev, after: normalized },
  });

  return normalized;
}

const VALID_COA_RESEQ_TARGETS = new Set<CoaResequenceTarget>([
  'kol',
  'moin',
  'tafsili_account',
  'subledger',
  'all_coa',
]);

const STANDARD_IRANIAN_COA_CODES = new Set(DEFAULT_IRANIAN_COA_SEED.map((s) => s.code));

export async function resequenceCoaCodes(
  branchId: string,
  payload: {
    target: CoaResequenceTarget;
    dryRun?: boolean;
    protectSystemAccounts?: boolean;
    protectExternalSaman?: boolean;
    configOverride?: Partial<ErpCoaNumberingConfig>;
  },
  actor: AuthUserLike
): Promise<CoaResequenceResult> {
  if (!isAdminUser(actor) && !canApproveAccountingVouchers(actor)) {
    throw new Error('مرتب‌سازی کدهای سرفصل‌های حسابداری فقط برای مدیر سیستم یا تاییدکننده حسابداری مجاز است.');
  }
  if (!VALID_COA_RESEQ_TARGETS.has(payload.target)) {
    throw new Error('محدوده انتخاب‌شده برای مرتب‌سازی کدینگ معتبر نیست.');
  }

  const dryRun = Boolean(payload.dryRun);
  const protectSystem = payload.protectSystemAccounts !== false;
  const protectSaman = payload.protectExternalSaman !== false;

  const savedCfg = await getCoaNumberingConfig(branchId);
  const effectiveCfg = payload.configOverride
    ? normalizeCoaNumberingConfig({ ...savedCfg, ...payload.configOverride }, branchId)
    : savedCfg;

  const accounts = await listAccounts(branchId);
  const subledgers = await listSubledgers(branchId);

  const isSamanAccount = (desc?: string | null) =>
    Boolean(desc && (desc.includes('سامان') || desc.includes('منتقل‌شده از')));
  const isProtectedAccount = (acc: (typeof accounts)[number]) =>
    (protectSystem && (acc.isSystem || STANDARD_IRANIAN_COA_CODES.has(acc.code))) ||
    (protectSaman && isSamanAccount(acc.description));
  const isProtectedSubledger = (sub: (typeof subledgers)[number]) =>
    protectSaman && (sub.externalSource === 'saman' || sub.code.startsWith('SMN-'));

  const targetLevels: Array<2 | 3 | 4> = [];
  if (payload.target === 'kol' || payload.target === 'all_coa') targetLevels.push(2);
  if (payload.target === 'moin' || payload.target === 'all_coa') targetLevels.push(3);
  if (payload.target === 'tafsili_account' || payload.target === 'all_coa') targetLevels.push(4);
  const includeSubledgers = payload.target === 'subledger' || payload.target === 'all_coa';

  const accountChanges: Array<{
    id: string;
    level: number;
    title: string;
    oldCode: string;
    newCode: string;
  }> = [];
  const subledgerChanges: Array<{
    id: string;
    subledgerType: string;
    erpEntityType: string | null;
    erpEntityId: string | null;
    title: string;
    oldCode: string;
    newCode: string;
  }> = [];
  let skippedProtectedCount = 0;

  // Plan account resequencing top-down (Kol -> Moin -> Level-4)
  if (targetLevels.length > 0) {
    const effectiveCodeById = new Map<string, string>(accounts.map((a) => [a.id, a.code]));
    const targetLevelSet = new Set<number>(targetLevels);
    const usedAccountCodes = new Set<string>();

    for (const acc of accounts) {
      if (!targetLevelSet.has(acc.level) || isProtectedAccount(acc)) {
        usedAccountCodes.add(acc.code);
      }
    }

    for (const lvl of targetLevels) {
      const rule = getCoaRuleForLevel(effectiveCfg, lvl);
      const levelAccounts = accounts
        .filter((a) => a.level === lvl)
        .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.id.localeCompare(b.id));

      const grouped = new Map<string, typeof levelAccounts>();
      for (const acc of levelAccounts) {
        if (isProtectedAccount(acc)) {
          skippedProtectedCount++;
          continue;
        }
        const gKey = rule.mode === 'hierarchical' ? acc.parentId || '__root__' : '__global__';
        const bucket = grouped.get(gKey) || [];
        bucket.push(acc);
        grouped.set(gKey, bucket);
      }

      for (const [gKey, bucket] of grouped.entries()) {
        const parentCode =
          rule.mode === 'hierarchical' && gKey !== '__root__' ? effectiveCodeById.get(gKey) || '' : '';
        let seq = rule.startNumber;
        for (const acc of bucket) {
          let nextCode = formatCoaAccountCode(rule, seq, parentCode);
          let guard = 0;
          while (usedAccountCodes.has(nextCode) && guard < 10000) {
            seq += rule.step;
            nextCode = formatCoaAccountCode(rule, seq, parentCode);
            guard++;
          }
          usedAccountCodes.add(nextCode);
          effectiveCodeById.set(acc.id, nextCode);
          if (acc.code !== nextCode) {
            accountChanges.push({
              id: acc.id,
              level: acc.level,
              title: acc.title,
              oldCode: acc.code,
              newCode: nextCode,
            });
          }
          seq += rule.step;
        }
      }
    }
  }

  // Plan floating subledger resequencing
  if (includeSubledgers) {
    const usedSubCodes = new Set<string>();
    const mutableSubs: typeof subledgers = [];
    const sortedSubs = [...subledgers].sort(
      (a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }) || a.id.localeCompare(b.id)
    );
    for (const s of sortedSubs) {
      if (isProtectedSubledger(s)) {
        usedSubCodes.add(s.code);
        skippedProtectedCount++;
      } else {
        mutableSubs.push(s);
      }
    }

    const grouped = new Map<string, typeof mutableSubs>();
    for (const s of mutableSubs) {
      const gKey = effectiveCfg.subledger.strategy === 'unified' ? '__unified__' : s.subledgerType;
      const bucket = grouped.get(gKey) || [];
      bucket.push(s);
      grouped.set(gKey, bucket);
    }

    for (const [gKey, bucket] of grouped.entries()) {
      const rule = getEffectiveSubledgerRule(effectiveCfg, gKey === '__unified__' ? 'other' : gKey);
      let seq = rule.startNumber;
      for (const s of bucket) {
        let nextCode = formatCoaSubledgerCode(rule, seq);
        let guard = 0;
        while (usedSubCodes.has(nextCode) && guard < 20000) {
          seq += rule.step;
          nextCode = formatCoaSubledgerCode(rule, seq);
          guard++;
        }
        usedSubCodes.add(nextCode);
        if (s.code !== nextCode) {
          subledgerChanges.push({
            id: s.id,
            subledgerType: s.subledgerType,
            erpEntityType: s.erpEntityType || null,
            erpEntityId: s.erpEntityId || null,
            title: s.title,
            oldCode: s.code,
            newCode: nextCode,
          });
        }
        seq += rule.step;
      }
    }
  }

  const samples: CoaResequenceSample[] = [
    ...accountChanges.map((c) => ({
      id: c.id,
      kind: 'account' as const,
      levelLabel: ACCOUNT_LEVEL_LABELS_FA[c.level as 1 | 2 | 3 | 4] || `سطح ${c.level}`,
      title: c.title,
      oldCode: c.oldCode,
      newCode: c.newCode,
    })),
    ...subledgerChanges.map((c) => ({
      id: c.id,
      kind: 'subledger' as const,
      levelLabel: `تفصیلی (${SUBLEDGER_TYPE_LABELS_FA[c.subledgerType as keyof typeof SUBLEDGER_TYPE_LABELS_FA] || c.subledgerType})`,
      title: c.title,
      oldCode: c.oldCode,
      newCode: c.newCode,
    })),
  ];

  const totalAffected = accountChanges.length + subledgerChanges.length;

  const { pg, pool } = await getOpsPool(branchId);

  if (dryRun || totalAffected === 0) {
    let estimatedCascade = 0;
    const cascadeTargets: string[] = [];
    if (pg && pool) {
      if (accountChanges.length > 0) {
        const accIds = accountChanges.map((c) => c.id);
        try {
          const polRes = await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM erp_counterparty_account_policies WHERE branch_id = $1 AND control_account_id = ANY($2::text[])`,
            [branchId, accIds]
          );
          const cnt = Number(polRes.rows[0]?.cnt || 0);
          if (cnt > 0) {
            estimatedCascade += cnt;
            cascadeTargets.push(`سیاست حساب‌های کنترلی طرف‌حساب (${cnt})`);
          }
        } catch {
          // optional table
        }
        try {
          const samAccRes = await pool.query(
            `SELECT COUNT(*)::int AS cnt FROM saman_entity_mappings WHERE branch_id = $1 AND erp_target_id = ANY($2::text[])`,
            [branchId, accIds]
          );
          const cnt = Number(samAccRes.rows[0]?.cnt || 0);
          if (cnt > 0) {
            estimatedCascade += cnt;
            cascadeTargets.push(`نگاشت حساب‌های سامان (${cnt})`);
          }
        } catch {
          // optional table
        }
      }

      if (subledgerChanges.length > 0) {
        const subTargetIds = Array.from(
          new Set(subledgerChanges.flatMap((c) => [c.id, c.erpEntityId].filter((x): x is string => Boolean(x))))
        );
        if (subTargetIds.length > 0) {
          try {
            const samSubRes = await pool.query(
              `SELECT COUNT(*)::int AS cnt FROM saman_entity_mappings WHERE branch_id = $1 AND erp_target_id = ANY($2::text[])`,
              [branchId, subTargetIds]
            );
            const cnt = Number(samSubRes.rows[0]?.cnt || 0);
            if (cnt > 0) {
              estimatedCascade += cnt;
              cascadeTargets.push(`کد حساب تفصیلی در نگاشت سامان (${cnt})`);
            }
          } catch {
            // optional table
          }
        }

        const custSubs = subledgerChanges.filter((c) => c.erpEntityType === 'customer' || c.subledgerType === 'customer');
        const supSubs = subledgerChanges.filter((c) => c.erpEntityType === 'supplier' || c.subledgerType === 'supplier');
        const empSubs = subledgerChanges.filter(
          (c) =>
            c.erpEntityType === 'employee' ||
            c.erpEntityType === 'personnel' ||
            c.subledgerType === 'employee'
        );

        const estimateClientCollection = async (
          label: string,
          colKey: string,
          jsonField: string,
          items: typeof subledgerChanges
        ) => {
          if (items.length === 0) return;
          try {
            const entIds = items.map((x) => x.erpEntityId).filter((x): x is string => Boolean(x));
            const oldCodes = items.map((x) => x.oldCode).filter(Boolean);
            const r = await pool.query<{ cnt: number }>(
              `SELECT COUNT(*)::int AS cnt
               FROM app_collection_records
               WHERE collection_key = $1
                 AND (record_id = ANY($2::text[]) OR COALESCE(data->>'${jsonField}', '') = ANY($3::text[]))`,
              [colKey, entIds, oldCodes]
            );
            const cnt = Number(r.rows[0]?.cnt || 0);
            if (cnt > 0) {
              estimatedCascade += cnt;
              cascadeTargets.push(`${label} (${cnt})`);
            }
          } catch {
            // optional
          }
        };

        await estimateClientCollection('کد حسابداری مشتریان', 'customers', 'accountingCode', custSubs);
        await estimateClientCollection('کد حسابداری تأمین‌کنندگان', 'suppliers', 'accountingCode', supSubs);
        await estimateClientCollection('کد حسابداری پرسنل', 'personnel', 'accountCode', empSubs);
      }
    }
    return {
      target: payload.target,
      dryRun,
      affectedCount: totalAffected,
      skippedProtectedCount,
      cascadedRefsCount: estimatedCascade,
      cascadedTargets: cascadeTargets,
      previewSamples: samples.slice(0, 40),
    };
  }

  // Local in-memory fallback
  if (!pg || !pool) {
    const stageToken = crypto.randomUUID().slice(0, 6);
    const accById = new Map(accounts.map((a) => [a.id, a]));
    const subById = new Map(subledgers.map((s) => [s.id, s]));

    // Phase 1 temp codes
    for (let i = 0; i < accountChanges.length; i++) {
      const ch = accountChanges[i];
      const orig = accById.get(ch.id);
      if (orig) {
        await upsertAccount(branchId, { ...orig, code: `__t_${stageToken}_${i}` }, actor, true);
      }
    }
    for (const ch of accountChanges) {
      const orig = accById.get(ch.id);
      if (orig) {
        await upsertAccount(branchId, { ...orig, code: ch.newCode }, actor, true);
      }
    }
    for (let i = 0; i < subledgerChanges.length; i++) {
      const ch = subledgerChanges[i];
      const orig = subById.get(ch.id);
      if (orig) {
        await upsertSubledger(branchId, { ...orig, code: `__ts_${stageToken}_${i}` }, actor, true);
      }
    }
    for (const ch of subledgerChanges) {
      const orig = subById.get(ch.id);
      if (orig) {
        await upsertSubledger(branchId, { ...orig, code: ch.newCode }, actor, true);
      }
    }
    let cascaded = 0;
    const accCodeMap = new Map(accountChanges.map((c) => [c.id, c.newCode]));
    for (const pol of localSuite.counterpartyPolicies) {
      if (pol.branchId === branchId && accCodeMap.has(pol.controlAccountId)) {
        pol.controlAccountCode = accCodeMap.get(pol.controlAccountId)!;
        cascaded++;
      }
    }
    await saveCoaNumberingConfig(branchId, effectiveCfg, actor);
    return {
      target: payload.target,
      dryRun: false,
      affectedCount: totalAffected,
      skippedProtectedCount,
      cascadedRefsCount: cascaded,
      cascadedTargets: cascaded > 0 ? [`سیاست حساب‌های کنترلی طرف‌حساب (${cascaded})`] : [],
      previewSamples: samples.slice(0, 40),
    };
  }

  // PostgreSQL atomic two-phase collision-safe resequencing + cascade
  await ensureCoaNumberingTable(pool);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const stageToken = crypto.randomUUID().slice(0, 8);

    // Phase 1: temp codes for accounts & subledgers
    for (let i = 0; i < accountChanges.length; i++) {
      await client.query(
        `UPDATE acc_accounts SET code = $1, updated_at = NOW() WHERE branch_id = $2 AND id = $3`,
        [`__reseq_${stageToken}_${i}`, branchId, accountChanges[i].id]
      );
    }
    for (let i = 0; i < subledgerChanges.length; i++) {
      await client.query(
        `UPDATE acc_subledgers SET code = $1, updated_at = NOW() WHERE branch_id = $2 AND id = $3`,
        [`__reseq_s_${stageToken}_${i}`, branchId, subledgerChanges[i].id]
      );
    }

    // Phase 2: final codes
    for (const ch of accountChanges) {
      await client.query(
        `UPDATE acc_accounts SET code = $1, updated_at = NOW() WHERE branch_id = $2 AND id = $3`,
        [ch.newCode, branchId, ch.id]
      );
    }
    for (const ch of subledgerChanges) {
      await client.query(
        `UPDATE acc_subledgers SET code = $1, updated_at = NOW() WHERE branch_id = $2 AND id = $3`,
        [ch.newCode, branchId, ch.id]
      );
    }

    // Phase 3: cascade denormalized account & subledger codes across ERP & client collections
    let cascadedRefsCount = 0;
    const cascadedTargets: string[] = [];
    if (accountChanges.length > 0) {
      const spPol = 'sp_coa_reseq_pol';
      await client.query(`SAVEPOINT ${spPol}`);
      try {
        const accIds = accountChanges.map((c) => c.id);
        const newCodes = accountChanges.map((c) => c.newCode);
        const upd = await client.query(
          `UPDATE erp_counterparty_account_policies AS p
           SET control_account_code = v.new_code, updated_at = NOW()
           FROM UNNEST($1::text[], $2::text[]) AS v(id, new_code)
           WHERE p.branch_id = $3 AND p.control_account_id = v.id
             AND p.control_account_code IS DISTINCT FROM v.new_code`,
          [accIds, newCodes, branchId]
        );
        const polCount = Number(upd.rowCount || 0);
        if (polCount > 0) {
          cascadedRefsCount += polCount;
          cascadedTargets.push(`سیاست حساب‌های کنترلی طرف‌حساب (${polCount})`);
        }
        await client.query(`RELEASE SAVEPOINT ${spPol}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spPol}`);
        await client.query(`RELEASE SAVEPOINT ${spPol}`);
        if (err?.code !== '42P01' && err?.code !== '42703') throw err;
      }

      const spSamAcc = 'sp_coa_reseq_sam_acc';
      await client.query(`SAVEPOINT ${spSamAcc}`);
      try {
        const accIds = accountChanges.map((c) => c.id);
        const newCodes = accountChanges.map((c) => c.newCode);
        const upd = await client.query(
          `UPDATE saman_entity_mappings AS m
           SET erp_account_code = v.new_code
           FROM UNNEST($1::text[], $2::text[]) AS v(id, new_code)
           WHERE m.branch_id = $3 AND m.erp_target_id = v.id
             AND m.erp_account_code IS DISTINCT FROM v.new_code`,
          [accIds, newCodes, branchId]
        );
        const samCnt = Number(upd.rowCount || 0);
        if (samCnt > 0) {
          cascadedRefsCount += samCnt;
          cascadedTargets.push(`نگاشت حساب‌های سامان (${samCnt})`);
        }
        await client.query(`RELEASE SAVEPOINT ${spSamAcc}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spSamAcc}`);
        await client.query(`RELEASE SAVEPOINT ${spSamAcc}`);
        if (err?.code !== '42P01' && err?.code !== '42703') throw err;
      }
    }

    if (subledgerChanges.length > 0) {
      const spSamSub = 'sp_coa_reseq_sam_sub';
      await client.query(`SAVEPOINT ${spSamSub}`);
      try {
        const targetIds: string[] = [];
        const targetCodes: string[] = [];
        for (const ch of subledgerChanges) {
          targetIds.push(ch.id);
          targetCodes.push(ch.newCode);
          if (ch.erpEntityId) {
            targetIds.push(ch.erpEntityId);
            targetCodes.push(ch.newCode);
          }
        }
        const upd = await client.query(
          `UPDATE saman_entity_mappings AS m
           SET erp_account_code = v.new_code
           FROM UNNEST($1::text[], $2::text[]) AS v(target_id, new_code)
           WHERE m.branch_id = $3 AND m.erp_target_id = v.target_id
             AND m.erp_account_code IS DISTINCT FROM v.new_code`,
          [targetIds, targetCodes, branchId]
        );
        const samCnt = Number(upd.rowCount || 0);
        if (samCnt > 0) {
          cascadedRefsCount += samCnt;
          cascadedTargets.push(`کد حساب تفصیلی در نگاشت سامان (${samCnt})`);
        }
        await client.query(`RELEASE SAVEPOINT ${spSamSub}`);
      } catch (err: any) {
        await client.query(`ROLLBACK TO SAVEPOINT ${spSamSub}`);
        await client.query(`RELEASE SAVEPOINT ${spSamSub}`);
        if (err?.code !== '42P01' && err?.code !== '42703') throw err;
      }

      const cascadeSubCollection = async (
        label: string,
        colKey: string,
        jsonField: string,
        items: typeof subledgerChanges
      ) => {
        if (items.length === 0) return;
        const spCol = `sp_coa_col_${colKey}`;
        await client.query(`SAVEPOINT ${spCol}`);
        try {
          const entIds = items.map((x) => x.erpEntityId || '');
          const oldCodes = items.map((x) => x.oldCode);
          const newCodes = items.map((x) => x.newCode);

          const verRes = await client.query<{ version: string }>(
            `UPDATE app_collections
             SET version = version + 1, updated_at = NOW()
             WHERE collection_key = $1
             RETURNING version`,
            [colKey]
          );
          const nextVer = Number(verRes.rows[0]?.version || 1);

          const recUpd = await client.query(
            `UPDATE app_collection_records AS r
             SET data = jsonb_set(r.data, $1::text[], to_jsonb(v.new_code), true),
                 record_version = $2,
                 updated_at = NOW()
             FROM UNNEST($3::text[], $4::text[], $5::text[]) AS v(ent_id, old_code, new_code)
             WHERE r.collection_key = $6
               AND (
                 (v.ent_id <> '' AND r.record_id = v.ent_id)
                 OR (v.old_code <> '' AND COALESCE(r.data->>$7, '') = v.old_code)
               )
               AND COALESCE(r.data->>$7, '') IS DISTINCT FROM v.new_code`,
            [[jsonField], nextVer, entIds, oldCodes, newCodes, colKey, jsonField]
          );

          // Also update inline array storage when is_chunked = FALSE
          await client.query(
            `UPDATE app_collections AS c
             SET data = (
               SELECT COALESCE(
                 jsonb_agg(
                   CASE
                     WHEN m.new_code IS NOT NULL
                       THEN jsonb_set(elem, $1::text[], to_jsonb(m.new_code), true)
                     ELSE elem
                   END
                 ),
                 '[]'::jsonb
               )
               FROM jsonb_array_elements(c.data) AS elem
               LEFT JOIN LATERAL (
                 SELECT v.new_code
                 FROM UNNEST($2::text[], $3::text[], $4::text[]) AS v(ent_id, old_code, new_code)
                 WHERE (v.ent_id <> '' AND (elem->>'id') = v.ent_id)
                    OR (v.old_code <> '' AND COALESCE(elem->>$5, '') = v.old_code)
                 LIMIT 1
               ) AS m ON TRUE
             )
             WHERE c.collection_key = $6
               AND c.is_chunked = FALSE
               AND jsonb_typeof(c.data) = 'array'`,
            [[jsonField], entIds, oldCodes, newCodes, jsonField, colKey]
          );

          const cnt = Number(recUpd.rowCount || 0);
          if (cnt > 0) {
            cascadedRefsCount += cnt;
            cascadedTargets.push(`${label} (${cnt})`);
          }
          await client.query(`RELEASE SAVEPOINT ${spCol}`);
        } catch (err: any) {
          await client.query(`ROLLBACK TO SAVEPOINT ${spCol}`);
          await client.query(`RELEASE SAVEPOINT ${spCol}`);
          if (err?.code !== '42P01' && err?.code !== '42703') throw err;
        }
      };

      const custSubs = subledgerChanges.filter((c) => c.erpEntityType === 'customer' || c.subledgerType === 'customer');
      const supSubs = subledgerChanges.filter((c) => c.erpEntityType === 'supplier' || c.subledgerType === 'supplier');
      const empSubs = subledgerChanges.filter(
        (c) =>
          c.erpEntityType === 'employee' ||
          c.erpEntityType === 'personnel' ||
          c.subledgerType === 'employee'
      );

      await cascadeSubCollection('کد حسابداری مشتریان', 'customers', 'accountingCode', custSubs);
      await cascadeSubCollection('کد حسابداری تأمین‌کنندگان', 'suppliers', 'accountingCode', supSubs);
      await cascadeSubCollection('کد حسابداری پرسنل', 'personnel', 'accountCode', empSubs);
    }

    // Phase 4: persist config atomically
    const actorStr = actorName(actor);
    const persistedCfg = normalizeCoaNumberingConfig(
      { ...effectiveCfg, updatedBy: actorStr, updatedAt: new Date().toISOString() },
      branchId
    );
    await client.query(
      `INSERT INTO erp_coa_numbering_configs (branch_id, config_json, updated_by, updated_at)
       VALUES ($1, $2::jsonb, $3, NOW())
       ON CONFLICT (branch_id) DO UPDATE SET
         config_json = EXCLUDED.config_json,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()`,
      [branchId, JSON.stringify(persistedCfg), actorStr]
    );

    await client.query('COMMIT');

    await logAccountingAudit({
      branchId,
      entityType: 'coa_numbering_resequence',
      entityId: `${branchId}:${payload.target}`,
      action: 'resequence_coa_codes',
      actor,
      details: {
        target: payload.target,
        protectSystem,
        protectSaman,
        affectedAccounts: accountChanges.length,
        affectedSubledgers: subledgerChanges.length,
        skippedProtectedCount,
        cascadedRefsCount,
      },
    });

    return {
      target: payload.target,
      dryRun: false,
      affectedCount: totalAffected,
      skippedProtectedCount,
      cascadedRefsCount,
      cascadedTargets,
      previewSamples: samples.slice(0, 40),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

