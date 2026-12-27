/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * ERP Accounting Stage 2 Repository (Phases 3-8):
 * - Phase 3: Saman Controlled Voucher-Level Balanced Posting Bridge (EXCLUDING Saman production per business policy)
 * - Phase 4: Sepidar Selective Posting Bridge (staging_only default; SaleInvoice / Return / Split Receipt / Purchase)
 * - Phase 5-6: ERP Internal Subsystems Bridges (Treasury with EXP-PAY anti-double-counting, Sales, Purchase, ERP Production/COGS, Payroll)
 * - Phase 7: Fixed Assets, Straight-Line Monthly Depreciation & Accountant-Approved Tax/VAT Configuration
 * - Phase 8: 4-Way Reconciliation & Post-Posting Drift Control Dashboard
 *
 * SECURITY & FINANCIAL INVARIANTS:
 * - Strictly parameterized SQL ($1, $2, ...); zero string interpolation.
 * - Never mutates Saman or Sepidar staging tables or ERP operational balances automatically.
 * - Never overwrites posted GL vouchers on external edits; detects SHA-256 drift and requires reversal + repost.
 * - All bridges default to disabled (`isEnabled = false`) and all external posting defaults to `staging_only`.
 * - Saman production data is strictly excluded from posting and reconciliation imports.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Pool } from 'pg';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import {
  DEFAULT_ARTICLE_149_CATEGORIES,
  allocateRialByCostAllocations,
  buildStableSourceKey,
  computeAssetMonthlyDepreciation,
  formatCostCenterKey,
  formatFixedAssetTag,
  normalizeAccountingJalaliDate,
  normalizeAssetCostAllocations,
  normalizeBranchTagCode,
  roundRial,
  type AccAssetCostAllocation,
  type AccAssetCostScope,
  type AccAssetDepreciationMethod,
  type AccAssetDisposalType,
  type AccAssetEventType,
  type AccAssetStatus,
  type AccBridgeKey,
  type AccDepreciationRun,
  type AccExternalPostLink,
  type AccFixedAsset,
  type AccFixedAssetCategory,
  type AccFixedAssetEvent,
  type AccSubsystemBridgeConfig,
  type AccTaxSettings,
  type AccVoucherType,
} from '../shared/accounting.ts';
import { getTodayJalali, matchPersianString } from '../utils/persianUtils.ts';
import { normalizePersianSearchParam, pgNormalizePersianSql } from './sqlPersian.ts';
import {
  approveAndPostVoucher,
  createOrUpdateJournalVoucher,
  getTrialBalance,
  listAccounts,
  listExpenseVouchers,
  listExternalAccountMappings,
  listJournalVouchers,
  listSourceOwnershipRules,
  logAccountingAudit,
  registerLocalDepreciationRollbackHook,
  reversePostedVoucher,
} from './accountingRepo.ts';
import { listSamanStagingRecords } from './samanRepo.ts';
import { listSepidarStagingRecords, listSepidarStatusMappings } from './sepidarPosRepo.ts';
import type { SamanStagingRow } from '../shared/samanAccounting.ts';
import {
  extractReceiptChannelBreakdown,
  type SepidarStagingRecord,
  type SepidarStatusCodeGroup,
  type SepidarStatusMappingRecord,
} from '../shared/sepidarPos.ts';

export interface Stage2Actor {
  id: string;
  name: string;
  isAdmin: boolean;
}

const ALL_BRIDGE_KEYS: AccBridgeKey[] = [
  'treasury_receipt',
  'treasury_payment',
  'treasury_transfer',
  'erp_sales',
  'erp_purchase',
  'erp_inventory_adjustment',
  'erp_production_cogs',
  'erp_payroll',
  'sepidar_sales',
  'sepidar_receipts',
  'sepidar_purchases',
  'sepidar_payments',
];

const initializedStage2Schemas = new Set<string>();

interface LocalStage2Store {
  bridgeConfigs: AccSubsystemBridgeConfig[];
  postLinks: AccExternalPostLink[];
  fixedAssetCategories: AccFixedAssetCategory[];
  fixedAssets: AccFixedAsset[];
  fixedAssetEvents: AccFixedAssetEvent[];
  depreciationRuns: AccDepreciationRun[];
  taxSettings: AccTaxSettings[];
}

const localStage2Store: LocalStage2Store = {
  bridgeConfigs: [],
  postLinks: [],
  fixedAssetCategories: [],
  fixedAssets: [],
  fixedAssetEvents: [],
  depreciationRuns: [],
  taxSettings: [],
};

registerLocalDepreciationRollbackHook((branchId, periodId, voucherId) => {
  const removed = localStage2Store.depreciationRuns.filter(
    (r) => r.branchId === branchId && r.periodId === periodId && r.journalVoucherId === voucherId
  );
  if (removed.length === 0) return;
  const removedIds = new Set(removed.map((r) => r.id));
  localStage2Store.depreciationRuns = localStage2Store.depreciationRuns.filter((r) => !removedIds.has(r.id));
  const nowIso = new Date().toISOString();
  const todayJalali = getTodayJalali();
  for (const r of removed) {
    const asset = localStage2Store.fixedAssets.find((a) => a.id === r.assetId && a.branchId === branchId);
    if (asset) {
      asset.accumulatedDepreciation = Math.max(0, asset.accumulatedDepreciation - r.depreciationAmount);
      if (
        asset.status === 'fully_depreciated' &&
        asset.accumulatedDepreciation < asset.acquisitionCost - asset.salvageValue
      ) {
        asset.status = 'active';
      }
      asset.updatedAt = nowIso;
    }
    localStage2Store.fixedAssetEvents.push({
      id: uid('fae'),
      branchId,
      assetId: r.assetId,
      eventType: 'depreciation',
      eventDate: todayJalali,
      amountRial: -r.depreciationAmount,
      voucherId,
      voucherNo: r.journalVoucherNo,
      description: `برگشت سند استهلاک ماه ${r.jalaliMonth} (${r.journalVoucherNo})`,
      createdBy: 'system',
      createdAt: nowIso,
    });
  }
});

async function getStage2Pool(branchId: string): Promise<Pool | null> {
  if (!isPostgresModeActive()) return null;
  const pool = await getPgPoolAsync(branchId);
  if (!pool) return null;
  if (!initializedStage2Schemas.has(branchId)) {
    await runTrackedBranchMigrations(pool, branchId);
    initializedStage2Schemas.add(branchId);
  }
  return pool;
}

function sha256Payload(payload: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function uid(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function toAuthUser(actor: Stage2Actor, forceAdmin = false): AuthUserLike {
  return {
    id: actor.id,
    username: actor.name,
    fullName: actor.name,
    role: forceAdmin || actor.isAdmin ? 'admin' : 'accountant',
  };
}

function toBridgeMakerUser(bridgeTag: string): AuthUserLike {
  return {
    id: `bridge:${bridgeTag}`,
    username: `bridge:${bridgeTag}`,
    fullName: `پل کنترل‌شده (${bridgeTag})`,
    role: 'accountant',
  };
}

function bridgeKeyToVoucherType(bridgeKey: AccBridgeKey): AccVoucherType {
  if (bridgeKey.startsWith('treasury_')) return 'treasury';
  if (bridgeKey === 'erp_sales') return 'sale';
  if (bridgeKey === 'erp_purchase') return 'purchase';
  if (bridgeKey === 'erp_inventory_adjustment' || bridgeKey === 'erp_production_cogs') return 'inventory';
  if (bridgeKey === 'erp_payroll') return 'payroll';
  if (bridgeKey.startsWith('sepidar_')) return 'external_sepidar';
  return 'normal';
}

function isSamanProductionRow(row: SamanStagingRow): boolean {
  // Explicitly exclude Saman production group (Gorooh = 3) per business policy
  if (row.gorooh !== null && row.gorooh !== undefined && Number(row.gorooh) === 3) {
    return true;
  }
  const et = String(row.entityType || '').toLowerCase();
  const sharh = String(row.sharh || '').toLowerCase();
  // Explicitly exclude any production / manufacturing records from Saman
  if (et.includes('production') || et.includes('manufactur') || et.includes('bom') || et.includes('wip')) {
    return true;
  }
  // Check common Saman production kol/moin markers if entityType isn't explicitly purchase/expense/voucher_line
  if (et === 'other' && (sharh.includes('تولید') || sharh.includes('مصرف تولید') || sharh.includes('ساخت'))) {
    return true;
  }
  return false;
}

// ============================================================================
// 1. SUBSYSTEM BRIDGE CONFIGS (All Default Disabled Until Accountant Approves)
// ============================================================================

export async function listSubsystemBridgeConfigs(
  branchId: string,
  periodId: string
): Promise<AccSubsystemBridgeConfig[]> {
  const pool = await getStage2Pool(branchId);
  const existingMap = new Map<AccBridgeKey, AccSubsystemBridgeConfig>();

  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, bridge_key, is_enabled, debit_account_id, credit_account_id,
              secondary_account_id, tertiary_account_id, quaternary_account_id, notes, approved_by, approved_at, updated_at
       FROM acc_subsystem_bridge_configs
       WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    for (const r of res.rows) {
      existingMap.set(r.bridge_key as AccBridgeKey, {
        id: r.id,
        branchId: r.branch_id,
        periodId: r.period_id,
        bridgeKey: r.bridge_key,
        isEnabled: Boolean(r.is_enabled),
        debitAccountId: r.debit_account_id || null,
        creditAccountId: r.credit_account_id || null,
        secondaryAccountId: r.secondary_account_id || null,
        tertiaryAccountId: r.tertiary_account_id || null,
        quaternaryAccountId: r.quaternary_account_id || null,
        notes: r.notes || null,
        approvedBy: r.approved_by || null,
        approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
        updatedAt: new Date(r.updated_at).toISOString(),
      });
    }
  } else {
    for (const c of localStage2Store.bridgeConfigs) {
      if (c.branchId === branchId && c.periodId === periodId) {
        existingMap.set(c.bridgeKey, c);
      }
    }
  }

  const now = new Date().toISOString();
  return ALL_BRIDGE_KEYS.map((bridgeKey) => {
    const found = existingMap.get(bridgeKey);
    if (found) return found;
    return {
      id: `bcfg_${branchId}_${periodId}_${bridgeKey}`,
      branchId,
      periodId,
      bridgeKey,
      isEnabled: false,
      debitAccountId: null,
      creditAccountId: null,
      secondaryAccountId: null,
      tertiaryAccountId: null,
      quaternaryAccountId: null,
      notes: null,
      approvedBy: null,
      approvedAt: null,
      updatedAt: now,
    };
  });
}

export async function saveSubsystemBridgeConfig(
  branchId: string,
  periodId: string,
  payload: {
    bridgeKey: AccBridgeKey;
    isEnabled: boolean;
    debitAccountId?: string | null;
    creditAccountId?: string | null;
    secondaryAccountId?: string | null;
    tertiaryAccountId?: string | null;
    quaternaryAccountId?: string | null;
    notes?: string | null;
  },
  actor: Stage2Actor
): Promise<AccSubsystemBridgeConfig> {
  if (!ALL_BRIDGE_KEYS.includes(payload.bridgeKey)) {
    throw new Error('کلید پل زیرسیستم نامعتبر است.');
  }
  if (payload.isEnabled && (!payload.debitAccountId || !payload.creditAccountId)) {
    throw new Error('برای فعال‌سازی پل ثبت سند، تعیین حداقل حساب بدهکار و حساب بستانکار الزامی است.');
  }

  const now = new Date().toISOString();
  const id = `bcfg_${branchId}_${periodId}_${payload.bridgeKey}`;
  const rec: AccSubsystemBridgeConfig = {
    id,
    branchId,
    periodId,
    bridgeKey: payload.bridgeKey,
    isEnabled: Boolean(payload.isEnabled),
    debitAccountId: payload.debitAccountId || null,
    creditAccountId: payload.creditAccountId || null,
    secondaryAccountId: payload.secondaryAccountId || null,
    tertiaryAccountId: payload.tertiaryAccountId || null,
    quaternaryAccountId: payload.quaternaryAccountId || null,
    notes: payload.notes?.trim() || null,
    approvedBy: payload.isEnabled ? actor.name : null,
    approvedAt: payload.isEnabled ? now : null,
    updatedAt: now,
  };

  const pool = await getStage2Pool(branchId);
  if (pool) {
    await pool.query(
      `INSERT INTO acc_subsystem_bridge_configs (
         id, branch_id, period_id, bridge_key, is_enabled, debit_account_id, credit_account_id,
         secondary_account_id, tertiary_account_id, quaternary_account_id, notes, approved_by, approved_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,NOW())
       ON CONFLICT (branch_id, period_id, bridge_key) DO UPDATE SET
         is_enabled = EXCLUDED.is_enabled,
         debit_account_id = EXCLUDED.debit_account_id,
         credit_account_id = EXCLUDED.credit_account_id,
         secondary_account_id = EXCLUDED.secondary_account_id,
         tertiary_account_id = EXCLUDED.tertiary_account_id,
         quaternary_account_id = EXCLUDED.quaternary_account_id,
         notes = EXCLUDED.notes,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         updated_at = NOW()`,
      [
        rec.id,
        rec.branchId,
        rec.periodId,
        rec.bridgeKey,
        rec.isEnabled,
        rec.debitAccountId,
        rec.creditAccountId,
        rec.secondaryAccountId,
        rec.tertiaryAccountId,
        rec.quaternaryAccountId,
        rec.notes,
        rec.approvedBy,
        rec.approvedAt,
      ]
    );
  } else {
    const idx = localStage2Store.bridgeConfigs.findIndex(
      (x) => x.branchId === branchId && x.periodId === periodId && x.bridgeKey === payload.bridgeKey
    );
    if (idx >= 0) localStage2Store.bridgeConfigs[idx] = rec;
    else localStage2Store.bridgeConfigs.push(rec);
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'bridge_config',
    entityId: payload.bridgeKey,
    action: rec.isEnabled ? 'enable_bridge' : 'save_bridge_disabled',
    actor: toAuthUser(actor),
    details: { reason: `تنظیم پل ${payload.bridgeKey} (${rec.isEnabled ? 'فعال' : 'غیرفعال'})` },
  });

  return rec;
}

// ============================================================================
// 2. EXTERNAL POST LINKS & POST-POSTING DRIFT DETECTION
// ============================================================================

export async function listExternalPostLinks(
  branchId: string,
  periodId: string,
  sourceSystem?: 'saman' | 'sepidar' | 'erp_subsystem'
): Promise<AccExternalPostLink[]> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const conds = ['branch_id = $1', 'period_id = $2'];
    const vals: unknown[] = [branchId, periodId];
    if (sourceSystem) {
      conds.push('source_system = $3');
      vals.push(sourceSystem);
    }
    const res = await pool.query(
      `SELECT id, branch_id, period_id, source_system, source_doc_type, source_doc_id, source_key,
              source_payload_hash, latest_payload_hash, journal_voucher_id, journal_voucher_no,
              drift_status, drift_detail, posted_by, posted_at, last_checked_at
       FROM acc_external_post_links
       WHERE ${conds.join(' AND ')}
       ORDER BY posted_at DESC`,
      vals
    );
    return res.rows.map((r) => ({
      id: r.id,
      branchId: r.branch_id,
      periodId: r.period_id,
      sourceSystem: r.source_system,
      sourceDocType: r.source_doc_type,
      sourceDocId: r.source_doc_id,
      sourceKey: r.source_key,
      sourcePayloadHash: r.source_payload_hash,
      latestPayloadHash: r.latest_payload_hash,
      journalVoucherId: r.journal_voucher_id,
      journalVoucherNo: r.journal_voucher_no,
      driftStatus: r.drift_status,
      driftDetail: r.drift_detail || null,
      postedBy: r.posted_by,
      postedAt: new Date(r.posted_at).toISOString(),
      lastCheckedAt: new Date(r.last_checked_at).toISOString(),
    }));
  }

  return localStage2Store.postLinks
    .filter(
      (l) =>
        l.branchId === branchId &&
        l.periodId === periodId &&
        (!sourceSystem || l.sourceSystem === sourceSystem)
    )
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt));
}

async function saveExternalPostLink(link: AccExternalPostLink): Promise<AccExternalPostLink> {
  const pool = await getStage2Pool(link.branchId);
  if (pool) {
    await pool.query(
      `INSERT INTO acc_external_post_links (
         id, branch_id, period_id, source_system, source_doc_type, source_doc_id, source_key,
         source_payload_hash, latest_payload_hash, journal_voucher_id, journal_voucher_no,
         drift_status, drift_detail, posted_by, posted_at, last_checked_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (branch_id, period_id, source_key) DO UPDATE SET
         source_payload_hash = EXCLUDED.source_payload_hash,
         latest_payload_hash = EXCLUDED.latest_payload_hash,
         journal_voucher_id = EXCLUDED.journal_voucher_id,
         journal_voucher_no = EXCLUDED.journal_voucher_no,
         drift_status = EXCLUDED.drift_status,
         drift_detail = EXCLUDED.drift_detail,
         posted_by = EXCLUDED.posted_by,
         posted_at = EXCLUDED.posted_at,
         last_checked_at = EXCLUDED.last_checked_at`,
      [
        link.id,
        link.branchId,
        link.periodId,
        link.sourceSystem,
        link.sourceDocType,
        link.sourceDocId,
        link.sourceKey,
        link.sourcePayloadHash,
        link.latestPayloadHash,
        link.journalVoucherId,
        link.journalVoucherNo,
        link.driftStatus,
        link.driftDetail || null,
        link.postedBy,
        link.postedAt,
        link.lastCheckedAt,
      ]
    );
  } else {
    const idx = localStage2Store.postLinks.findIndex(
      (x) => x.branchId === link.branchId && x.periodId === link.periodId && x.sourceKey === link.sourceKey
    );
    if (idx >= 0) localStage2Store.postLinks[idx] = link;
    else localStage2Store.postLinks.push(link);
  }
  return link;
}

async function markPostLinkDrift(
  branchId: string,
  periodId: string,
  sourceKey: string,
  latestPayloadHash: string,
  driftDetail: string
): Promise<void> {
  const now = new Date().toISOString();
  const pool = await getStage2Pool(branchId);
  if (pool) {
    await pool.query(
      `UPDATE acc_external_post_links
       SET latest_payload_hash = $1, drift_status = 'drift_detected', drift_detail = $2, last_checked_at = $3
       WHERE branch_id = $4 AND period_id = $5 AND source_key = $6`,
      [latestPayloadHash, driftDetail, now, branchId, periodId, sourceKey]
    );
  } else {
    const found = localStage2Store.postLinks.find(
      (x) => x.branchId === branchId && x.periodId === periodId && x.sourceKey === sourceKey
    );
    if (found) {
      found.latestPayloadHash = latestPayloadHash;
      found.driftStatus = 'drift_detected';
      found.driftDetail = driftDetail;
      found.lastCheckedAt = now;
    }
  }
}

// ============================================================================
// 3. PHASE 3: SAMAN CONTROLLED VOUCHER-LEVEL BRIDGE (EXCLUDING SAMAN PRODUCTION)
// ============================================================================

export interface SamanVoucherBridgeCandidate {
  sanadCode: string;
  sanadNumber: string | null;
  jalaliDate: string;
  lineCount: number;
  totalDebit: number;
  totalCredit: number;
  isBalanced: boolean;
  isTemporary: boolean;
  temporaryRaw: string | null;
  allLinesMapped: boolean;
  unmappedAccountKeys: string[];
  sourceKey: string;
  payloadHash: string;
  ownershipAllowed: boolean;
  ownershipReason: string | null;
  postingStatus: 'ready' | 'blocked' | 'posted' | 'drift_detected';
  blockReasons: string[];
  postedVoucherId?: string | null;
  postedVoucherNo?: string | null;
  lines: Array<{
    radifSerial: string;
    samanAccountKey: string;
    samanTitle: string;
    erpAccountId: string | null;
    erpAccountCode: string | null;
    erpAccountTitle: string | null;
    erpSubledgerId: string | null;
    debit: number;
    credit: number;
    description: string;
  }>;
}

export async function previewSamanVouchersForPosting(
  branchId: string,
  periodId: string
): Promise<{
  excludedProductionCount: number;
  totalRowsScanned: number;
  ownershipRuleStatus: string;
  vouchers: SamanVoucherBridgeCandidate[];
}> {
  // True paginated scan — removes hard 5000-row cap so incomplete data is never treated as complete
  const fetchAllSamanStaging = async (): Promise<SamanStagingRow[]> => {
    const all: SamanStagingRow[] = [];
    const pageSize = 2000;
    let offset = 0;
    while (offset < 200000) {
      const batch = await listSamanStagingRecords({ branchId, periodId, limit: pageSize, offset }).catch(
        () => [] as SamanStagingRow[]
      );
      if (batch.length === 0) break;
      all.push(...batch);
      if (batch.length < pageSize) break;
      offset += pageSize;
    }
    return all;
  };

  const [rawRows, extMappings, accounts, ownershipRules, postLinks] = await Promise.all([
    fetchAllSamanStaging(),
    listExternalAccountMappings(branchId, 'saman'),
    listAccounts(branchId),
    listSourceOwnershipRules(branchId, periodId),
    listExternalPostLinks(branchId, periodId, 'saman'),
  ]);

  const accountById = new Map(accounts.map((a) => [a.id, a]));
  // Group-scoped mapping keys (Gorooh/Kol/Moin/Tafsili) prevent cross-group collisions;
  // Kol/Moin-only fallback is honored only when user explicitly created a group-agnostic mapping.
  const approvedMappingByKey = new Map<string, { erpAccountId: string; erpSubledgerId: string | null }>();
  for (const m of extMappings) {
    if (m.mappingStatus !== 'approved' || !m.erpAccountId) continue;
    const grp = m.externalGroupCode ? String(m.externalGroupCode).trim() : '';
    const kol = m.externalKolCode ? String(m.externalKolCode).trim() : '';
    const moin = m.externalMoinCode ? String(m.externalMoinCode).trim() : '';
    const taf = m.externalTafsiliCode ? String(m.externalTafsiliCode).trim() : '';

    const keys = grp
      ? [
          `${grp}|${kol}/${moin}/${taf}`,
          !taf ? `${grp}|${kol}/${moin}/` : '',
          !moin && !taf ? `${grp}|${kol}//` : '',
        ]
      : [
          `*|${kol}/${moin}/${taf}`,
          !taf ? `*|${kol}/${moin}/` : '',
          !moin && !taf ? `*|${kol}//` : '',
        ];
    for (const k of keys) {
      if (k && !approvedMappingByKey.has(k)) {
        approvedMappingByKey.set(k, {
          erpAccountId: m.erpAccountId,
          erpSubledgerId: m.erpSubledgerId || null,
        });
      }
    }
  }

  // Check Source Ownership for Saman (purchases / expenses)
  const samanAllowedRules = ownershipRules.filter(
    (r) =>
      r.status === 'approved' &&
      (r.authoritativeSource === 'saman' || r.allowDualPostingOverride) &&
      r.transferMode !== 'staging_only' &&
      r.transferMode !== 'report_only'
  );
  const ownershipAllowed = samanAllowedRules.length > 0;
  const ownershipReason = ownershipAllowed
    ? null
    : 'در ماتریس مرجعیت (فاز صفر)، هنوز هیچ خانواده سندی با مرجع «سامان» برای ثبت سند دفترکل تأیید نشده است (پیش‌فرض امن: فقط Staging).';

  const linkBySourceKey = new Map(postLinks.map((l) => [l.sourceKey, l]));

  let excludedProductionCount = 0;
  const grouped = new Map<string, SamanStagingRow[]>();
  for (const row of rawRows) {
    if (isSamanProductionRow(row)) {
      excludedProductionCount++;
      continue;
    }
    const key = String(row.sanadCode || '').trim();
    if (!key) continue;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(row);
  }

  const vouchers: SamanVoucherBridgeCandidate[] = [];

  for (const [sanadCode, rows] of grouped.entries()) {
    const first = rows[0];
    const isTemporary = rows.some(
      (r) => r.isTemporary || (r.sanadTemporaryRaw !== null && r.sanadTemporaryRaw !== '0')
    );
    const temporaryRaw = first.sanadTemporaryRaw || '0';
    const jalaliDate = normalizeAccountingJalaliDate(first.jalaliDate || '') || first.jalaliDate || '';

    const mappedLines: SamanVoucherBridgeCandidate['lines'] = [];
    const unmappedSet = new Set<string>();
    const blockingRowStatuses = new Set<string>();
    const ambiguousRtypeRows: string[] = [];
    let totalDebit = 0;
    let totalCredit = 0;

    for (const r of rows) {
      if (r.status === 'needs_review' || r.status === 'rejected') {
        blockingRowStatuses.add(`${r.radifSerial} (${r.status})`);
      }

      const rawAmt = roundRial(r.amountRial || 0);
      const absAmt = Math.abs(rawAmt);
      const rtypeStr = String(r.rtypeRaw ?? '').trim();

      // Proven Saman Rtype semantics: '1' = Debit, '2' = Credit, '0' = Neutral (blocked), unknown = blocked
      let debit = 0;
      let credit = 0;
      if (rtypeStr === '1') {
        debit = absAmt;
      } else if (rtypeStr === '2') {
        credit = absAmt;
      } else if (rtypeStr === '0') {
        ambiguousRtypeRows.push(`${r.radifSerial} (Rtype=0 خنثی)`);
      } else if (rtypeStr === '') {
        // Fallback when Rtype is omitted: strictly signed amount
        if (rawAmt >= 0) debit = rawAmt;
        else credit = absAmt;
      } else {
        ambiguousRtypeRows.push(`${r.radifSerial} (Rtype=${rtypeStr} نامشخص)`);
      }

      totalDebit += debit;
      totalCredit += credit;

      const grp = r.gorooh != null ? String(r.gorooh) : '';
      const kol = r.kol != null ? String(r.kol) : '';
      const moin = r.moin != null ? String(r.moin) : '';
      const taf = r.tafsiliCode || r.tafsiliId || '';

      const mapping =
        approvedMappingByKey.get(`${grp}|${kol}/${moin}/${taf}`) ||
        approvedMappingByKey.get(`${grp}|${kol}/${moin}/`) ||
        approvedMappingByKey.get(`${grp}|${kol}//`) ||
        approvedMappingByKey.get(`*|${kol}/${moin}/${taf}`) ||
        approvedMappingByKey.get(`*|${kol}/${moin}/`) ||
        approvedMappingByKey.get(`*|${kol}//`) ||
        null;

      const erpAcc = mapping ? accountById.get(mapping.erpAccountId) : undefined;
      if (!erpAcc || !erpAcc.isPostable) {
        unmappedSet.add(`${grp || '?'}/${kol || '?'}/${moin || '?'}`);
      }

      mappedLines.push({
        radifSerial: String(r.radifSerial || r.id),
        samanAccountKey: `${grp || '-'}/${kol || '-'}/${moin || '-'}${taf ? `/${taf}` : ''}`,
        samanTitle: r.tafsiliName || r.supplierName || r.sharh || `کد ${grp}/${kol}/${moin}`,
        erpAccountId: erpAcc?.id || null,
        erpAccountCode: erpAcc?.code || null,
        erpAccountTitle: erpAcc?.title || null,
        erpSubledgerId: mapping?.erpSubledgerId || null,
        debit,
        credit,
        description: r.sharh || `سند سامان ${sanadCode}`,
      });
    }

    const isBalanced = totalDebit > 0 && totalDebit === totalCredit;
    const allLinesMapped = unmappedSet.size === 0 && mappedLines.length >= 2;
    const sourceKey = buildStableSourceKey({
      sourceSystem: 'saman',
      installationId: first.installationId || 'default',
      branchId,
      periodId,
      sourceType: 'voucher',
      sourceDocumentId: sanadCode,
    });
    const payloadHash = sha256Payload(
      mappedLines.map((l) => ({
        s: l.radifSerial,
        k: l.samanAccountKey,
        d: l.debit,
        c: l.credit,
      }))
    );

    const existingLink = linkBySourceKey.get(sourceKey);
    const blockReasons: string[] = [];
    if (isTemporary) blockReasons.push(`وضعیت سند در سامان موقت/نامعلوم است (temporary=${temporaryRaw})`);
    if (blockingRowStatuses.size > 0) {
      blockReasons.push(`دارای ردیف نیازمند بررسی/ردشده: ${Array.from(blockingRowStatuses).slice(0, 4).join('، ')}`);
    }
    if (ambiguousRtypeRows.length > 0) {
      blockReasons.push(`ماهیت Rtype نامشخص/خنثی در ردیف‌ها: ${ambiguousRtypeRows.slice(0, 4).join('، ')}`);
    }
    if (!isBalanced) blockReasons.push(`سند تراز نیست (بدهکار ${totalDebit} ≠ بستانکار ${totalCredit})`);
    if (!allLinesMapped) blockReasons.push(`حساب‌های نگاشت‌نشده (گروه/کل/معین): ${Array.from(unmappedSet).join('، ')}`);
    if (!ownershipAllowed && ownershipReason) blockReasons.push(ownershipReason);

    let postingStatus: SamanVoucherBridgeCandidate['postingStatus'] =
      blockReasons.length === 0 ? 'ready' : 'blocked';

    if (existingLink) {
      if (existingLink.sourcePayloadHash !== payloadHash) {
        postingStatus = 'drift_detected';
        await markPostLinkDrift(
          branchId,
          periodId,
          sourceKey,
          payloadHash,
          'ردیف‌ها یا مبالغ این سند پس از قطعی‌سازی در سامان تغییر کرده است.'
        );
      } else {
        postingStatus = 'posted';
      }
    }

    vouchers.push({
      sanadCode,
      sanadNumber: first.sanadNumber || null,
      jalaliDate,
      lineCount: mappedLines.length,
      totalDebit,
      totalCredit,
      isBalanced,
      isTemporary,
      temporaryRaw,
      allLinesMapped,
      unmappedAccountKeys: Array.from(unmappedSet),
      sourceKey,
      payloadHash,
      ownershipAllowed,
      ownershipReason,
      postingStatus,
      blockReasons,
      postedVoucherId: existingLink?.journalVoucherId || null,
      postedVoucherNo: existingLink?.journalVoucherNo || null,
      lines: mappedLines,
    });
  }

  vouchers.sort((a, b) => b.jalaliDate.localeCompare(a.jalaliDate) || b.sanadCode.localeCompare(a.sanadCode));

  return {
    excludedProductionCount,
    totalRowsScanned: rawRows.length,
    ownershipRuleStatus: ownershipAllowed ? 'approved' : 'staging_only',
    vouchers,
  };
}

export async function postSamanVoucherToGl(
  branchId: string,
  periodId: string,
  sanadCode: string,
  actor: Stage2Actor,
  options?: { allowRepostAfterReverse?: boolean; repostReason?: string }
): Promise<{ journalVoucherId: string; journalVoucherNo: string; link: AccExternalPostLink }> {
  const preview = await previewSamanVouchersForPosting(branchId, periodId);
  const candidate = preview.vouchers.find((v) => v.sanadCode === sanadCode);
  if (!candidate) {
    throw new Error(`سند سامان با کد ${sanadCode} در Staging یافت نشد (یا جزو اسناد تولید مستثنی‌شده است).`);
  }
  if (candidate.postingStatus === 'posted') {
    throw new Error(`سند سامان ${sanadCode} قبلاً با شماره ${candidate.postedVoucherNo} در دفترکل ثبت شده است (جلوگیری از ثبت تکراری).`);
  }
  if (candidate.blockReasons.length > 0) {
    throw new Error(`امکان ثبت سند سامان ${sanadCode} نیست: ${candidate.blockReasons.join(' | ')}`);
  }

  let effectiveSourceKey = candidate.sourceKey;

  // Handle post-posting drift via immutable reversal + repost (NEVER silently overwrite posted GL)
  if (candidate.postingStatus === 'drift_detected') {
    if (!options?.allowRepostAfterReverse || !candidate.postedVoucherId) {
      throw new Error(
        'این سند پس از ثبت در ERP در مبدأ سامان تغییر کرده است (Drift). برای اصلاح، باید ابتدا سند قبلی برگشت داده شود و سپس نسخه جدید ثبت گردد.'
      );
    }
    const reason = options.repostReason?.trim() || `اصلاح مغایرت پس از ویرایش سند سامان ${sanadCode}`;
    await reversePostedVoucher(branchId, periodId, candidate.postedVoucherId, reason, candidate.jalaliDate, toAuthUser(actor, true));
    effectiveSourceKey = `${candidate.sourceKey}::rev::${Date.now()}`;
  }

  const saved = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: candidate.jalaliDate,
      effectiveDate: candidate.jalaliDate,
      voucherType: 'external_saman',
      description: `انتقال کنترل‌شده سند سامان کد ${candidate.sanadCode}${candidate.sanadNumber ? ` (شماره ${candidate.sanadNumber})` : ''}`,
      referenceNo: candidate.sanadNumber || candidate.sanadCode,
      sourceSystem: 'saman',
      sourceType: 'saman_voucher',
      sourceDocumentId: candidate.sanadCode,
      sourceKey: effectiveSourceKey,
      submitForApproval: true,
      lines: candidate.lines.map((l) => ({
        accountId: l.erpAccountId!,
        subledgerId: l.erpSubledgerId,
        description: l.description,
        debit: l.debit,
        credit: l.credit,
      })),
    },
    toBridgeMakerUser('saman')
  );

  // Approve & post (controlled explicit action by authorized Checker)
  const posted = await approveAndPostVoucher(branchId, periodId, saved.voucher.id, toAuthUser(actor));

  const now = new Date().toISOString();
  const voucherNoStr = String(posted.voucherNo);
  const link = await saveExternalPostLink({
    id: uid('extlnk'),
    branchId,
    periodId,
    sourceSystem: 'saman',
    sourceDocType: 'voucher',
    sourceDocId: candidate.sanadCode,
    sourceKey: candidate.sourceKey,
    sourcePayloadHash: candidate.payloadHash,
    latestPayloadHash: candidate.payloadHash,
    journalVoucherId: posted.id,
    journalVoucherNo: voucherNoStr,
    driftStatus: 'synced',
    driftDetail: null,
    postedBy: actor.name,
    postedAt: now,
    lastCheckedAt: now,
  });

  return { journalVoucherId: posted.id, journalVoucherNo: voucherNoStr, link };
}

// ============================================================================
// 4. PHASE 4: SEPIDAR SELECTIVE POSTING BRIDGE (Default staging_only)
// ============================================================================

export type SepidarBridgeDocKind =
  | 'sepidar_sales'
  | 'sepidar_receipts'
  | 'sepidar_purchases'
  | 'sepidar_payments';

export interface SepidarBridgeCandidate {
  sourceId: string;
  docNumber: string;
  jalaliDate: string;
  isReturn: boolean;
  rawStateCode: string | null;
  mappedStatusMeaning?: string | null;
  matchStatus: string;
  netAmountRial: number;
  cashPartRial: number;
  posPartRial: number;
  bankPartRial: number;
  taxRial: number;
  discountRial: number;
  sourceKey: string;
  payloadHash: string;
  postingStatus: 'ready' | 'blocked' | 'posted' | 'drift_detected';
  blockReasons: string[];
  postedVoucherId?: string | null;
  postedVoucherNo?: string | null;
  previewLines: Array<{ accountId: string; accountCode: string; accountTitle: string; debit: number; credit: number; description: string }>;
}

export async function previewSepidarDocumentsForPosting(
  branchId: string,
  periodId: string,
  docKind: SepidarBridgeDocKind
): Promise<{
  bridgeEnabled: boolean;
  ownershipAllowed: boolean;
  quarantinedUnknownStatusCount: number;
  candidates: SepidarBridgeCandidate[];
}> {
  const entityType =
    docKind === 'sepidar_sales'
      ? 'sale_invoice'
      : docKind === 'sepidar_receipts'
        ? 'receipt'
        : docKind === 'sepidar_payments'
          ? 'payment'
          : 'purchase_invoice';

  const docFamily =
    docKind === 'sepidar_sales'
      ? 'sales'
      : docKind === 'sepidar_receipts'
        ? 'treasury_receipts'
        : docKind === 'sepidar_payments'
          ? 'treasury_payments'
          : 'purchases';

  const stateCodeGroup: SepidarStatusCodeGroup =
    docKind === 'sepidar_sales'
      ? 'sale_state'
      : docKind === 'sepidar_receipts'
        ? 'receipt_state'
        : docKind === 'sepidar_payments'
          ? 'payment_state'
          : 'purchase_state';

  // True paginated fetch — removes hard 500-doc cap so no Sepidar documents are silently dropped
  const fetchAllSepidarDocs = async (): Promise<SepidarStagingRecord[]> => {
    const all: SepidarStagingRecord[] = [];
    const pageSize = 500;
    let offset = 0;
    while (offset < 100000) {
      const page = await listSepidarStagingRecords({
        branchId,
        entityGroup: 'document',
        entityType,
        limit: pageSize,
        offset,
      }).catch(() => ({ records: [] as SepidarStagingRecord[], total: 0, titleMismatchCount: 0 }));
      if (!page.records.length) break;
      all.push(...page.records);
      if (page.records.length < pageSize || all.length >= page.total) break;
      offset += pageSize;
    }
    return all;
  };

  const [stagingRecords, configs, accounts, ownershipRules, postLinks, statusMappings] = await Promise.all([
    fetchAllSepidarDocs(),
    listSubsystemBridgeConfigs(branchId, periodId),
    listAccounts(branchId),
    listSourceOwnershipRules(branchId, periodId),
    listExternalPostLinks(branchId, periodId, 'sepidar'),
    listSepidarStatusMappings(branchId).catch(() => [] as SepidarStatusMappingRecord[]),
  ]);

  const statusMappingByKey = new Map<string, SepidarStatusMappingRecord>();
  for (const sm of statusMappings) {
    statusMappingByKey.set(`${sm.codeGroup}:${String(sm.rawCode).trim()}`, sm);
  }

  const cfg = configs.find((c) => c.bridgeKey === docKind);
  const bridgeEnabled = Boolean(cfg?.isEnabled);
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const rule = ownershipRules.find((r) => r.documentFamily === docFamily);
  const ownershipAllowed = Boolean(
    rule &&
      rule.status === 'approved' &&
      (rule.authoritativeSource === 'sepidar' || rule.allowDualPostingOverride) &&
      rule.transferMode !== 'staging_only' &&
      rule.transferMode !== 'report_only'
  );

  const linkBySourceKey = new Map(postLinks.map((l) => [l.sourceKey, l]));
  let quarantinedUnknownStatusCount = 0;
  const candidates: SepidarBridgeCandidate[] = [];

  for (const r of stagingRecords) {
    const p = r.payload || {};
    const jalaliDate = normalizeAccountingJalaliDate(r.jalaliDate || '') || r.jalaliDate || '';
    const netAmt = Math.max(0, roundRial(r.netAmountRial || r.totalAmountRial || 0));
    const taxAmt = Math.max(0, roundRial(Number(p.TotalTax || 0) + Number(p.TotalDuty || 0)));
    const discountAmt = Math.max(0, roundRial(Number(p.TotalDiscount || 0) + Number(p.TotalLoyaltyDiscount || 0)));

    // Use real Sepidar detail breakdown (Cash + PosItems + BankReceiptItems) — never guess PosTotal/BankTotal
    const channelBreakdown = extractReceiptChannelBreakdown(p);
    const cashPart = Math.max(0, roundRial(channelBreakdown.cashRial));
    const posPart = Math.max(0, roundRial(channelBreakdown.posCardRial));
    const bankPart = Math.max(0, roundRial(channelBreakdown.bankTransferRial));
    const otherPart = Math.max(0, roundRial(channelBreakdown.otherIdentifiedRial));

    const ms = String(r.matchStatus || '');
    const rawStateTrimmed = r.rawStateCode !== null && r.rawStateCode !== undefined ? String(r.rawStateCode).trim() : '';
    const statusMapEntry = rawStateTrimmed
      ? statusMappingByKey.get(`${stateCodeGroup}:${rawStateTrimmed}`)
      : undefined;

    // Strictly block 'new' and 'needs_review' in addition to conflict/rejected/unknown_status/error
    const isQuarantinedByMatchStatus =
      ms === 'new' ||
      ms === 'needs_review' ||
      ms === 'conflict' ||
      ms === 'rejected' ||
      ms === 'unknown_status' ||
      ms === 'error';
    const isUnmappedRawState = Boolean(
      rawStateTrimmed &&
        (!statusMapEntry || !statusMapEntry.isConfirmed || statusMapEntry.mappedMeaning === 'unmapped')
    );
    const isNonPostableMappedState = Boolean(
      statusMapEntry &&
        statusMapEntry.isConfirmed &&
        statusMapEntry.mappedMeaning !== 'confirmed' &&
        !(statusMapEntry.mappedMeaning === 'returned' && r.isReturn && docKind === 'sepidar_sales')
    );

    // For receipts, enforce exact channel reconciliation — NEVER dump mismatch into Cash!
    const sumReceiptSplit = cashPart + posPart + bankPart + otherPart;
    const hasReceiptChannelMismatch =
      docKind === 'sepidar_receipts' && netAmt > 0 && sumReceiptSplit !== netAmt;

    const isUnknownStatus = isQuarantinedByMatchStatus || isUnmappedRawState || hasReceiptChannelMismatch;
    if (isUnknownStatus) quarantinedUnknownStatusCount++;

    const blockReasons: string[] = [];
    if (!ownershipAllowed) {
      blockReasons.push('در ماتریس مرجعیت (فاز صفر)، ثبت دفترکل از سپیدار برای این خانواده سند هنوز تأیید نشده است (پیش‌فرض Staging only).');
    }
    if (!bridgeEnabled || !cfg?.debitAccountId || !cfg?.creditAccountId) {
      blockReasons.push('تنظیمات پل سپیدار در تب پل‌ها هنوز پیکربندی و فعال نشده است.');
    }
    if (isUnmappedRawState) {
      blockReasons.push(
        `کد وضعیت خام سپیدار (${rawStateTrimmed}) در جدول نگاشت وضعیت‌ها (${stateCodeGroup}) تأیید نشده و در قرنطینه است.`
      );
    } else if (isNonPostableMappedState && statusMapEntry) {
      blockReasons.push(
        `وضعیت سند در سپیدار «${statusMapEntry.labelFa || statusMapEntry.mappedMeaning}» (کد ${rawStateTrimmed}) است و مجاز به ثبت قطعی نیست.`
      );
    } else if (isQuarantinedByMatchStatus) {
      blockReasons.push(`سند در Staging سپیدار در وضعیت مسدود/نیازمند بررسی (${ms}) قرار دارد و مجاز به ثبت قطعی نیست.`);
    }
    if (hasReceiptChannelMismatch) {
      blockReasons.push(
        `مجموع اجزای دریافت (نقد ${cashPart} + کارت‌خوان ${posPart} + بانک ${bankPart} + سایر ${otherPart} = ${sumReceiptSplit}) با مبلغ سند (${netAmt}) برابر نیست؛ سند قرنطینه شد و به نقدی منتقل نمی‌شود.`
      );
    }
    if (netAmt <= 0) {
      blockReasons.push('مبلغ خالص سند صفر است.');
    }

    const previewLines: SepidarBridgeCandidate['previewLines'] = [];
    const debitAcc = cfg?.debitAccountId ? accById.get(cfg.debitAccountId) : undefined;
    const creditAcc = cfg?.creditAccountId ? accById.get(cfg.creditAccountId) : undefined;
    const secAcc = cfg?.secondaryAccountId ? accById.get(cfg.secondaryAccountId) : undefined;
    const terAcc = cfg?.tertiaryAccountId ? accById.get(cfg.tertiaryAccountId) : undefined;

    if (debitAcc && creditAcc && netAmt > 0) {
      if (docKind === 'sepidar_sales') {
        const effectiveTaxAmt = terAcc && taxAmt > 0 ? Math.min(taxAmt, netAmt) : 0;
        if (r.isReturn) {
          // Return: Debit Return Account + Debit VAT Output (proportional reversal), Credit Receivable
          const retAcc = secAcc || creditAcc;
          const retNet = effectiveTaxAmt > 0 ? netAmt - effectiveTaxAmt : netAmt;
          if (retNet > 0) {
            previewLines.push({
              accountId: retAcc.id,
              accountCode: retAcc.code,
              accountTitle: retAcc.title,
              debit: retNet,
              credit: 0,
              description: `برگشت از فروش سپیدار شماره ${r.docNumber || r.sourceId}`,
            });
          }
          if (effectiveTaxAmt > 0 && terAcc) {
            previewLines.push({
              accountId: terAcc.id,
              accountCode: terAcc.code,
              accountTitle: terAcc.title,
              debit: effectiveTaxAmt,
              credit: 0,
              description: `برگشت مالیات فروش بابت مرجوعی سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          previewLines.push({
            accountId: debitAcc.id,
            accountCode: debitAcc.code,
            accountTitle: debitAcc.title,
            debit: 0,
            credit: netAmt,
            description: `کاهش دریافتنی بابت مرجوعی سپیدار ${r.docNumber || r.sourceId}`,
          });
        } else {
          // Sale: Debit Receivable, Credit Revenue (+ optional VAT Output)
          const revNet = effectiveTaxAmt > 0 ? netAmt - effectiveTaxAmt : netAmt;
          previewLines.push({
            accountId: debitAcc.id,
            accountCode: debitAcc.code,
            accountTitle: debitAcc.title,
            debit: netAmt,
            credit: 0,
            description: `فاکتور فروش سپیدار شماره ${r.docNumber || r.sourceId}`,
          });
          if (revNet > 0) {
            previewLines.push({
              accountId: creditAcc.id,
              accountCode: creditAcc.code,
              accountTitle: creditAcc.title,
              debit: 0,
              credit: revNet,
              description: `درآمد فروش سپیدار شماره ${r.docNumber || r.sourceId}`,
            });
          }
          if (effectiveTaxAmt > 0 && terAcc) {
            previewLines.push({
              accountId: terAcc.id,
              accountCode: terAcc.code,
              accountTitle: terAcc.title,
              debit: 0,
              credit: effectiveTaxAmt,
              description: `مالیات و عوارض فروش سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
        }
      } else if (docKind === 'sepidar_receipts') {
        // Strict Split Cash / POS / Bank -> Credit Receivable (only when exact split reconciles)
        if (!hasReceiptChannelMismatch && sumReceiptSplit === netAmt) {
          if (cashPart > 0) {
            previewLines.push({
              accountId: debitAcc.id,
              accountCode: debitAcc.code,
              accountTitle: debitAcc.title,
              debit: cashPart,
              credit: 0,
              description: `دریافت نقدی سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          if (posPart > 0) {
            const posAcc = secAcc || debitAcc;
            previewLines.push({
              accountId: posAcc.id,
              accountCode: posAcc.code,
              accountTitle: posAcc.title,
              debit: posPart,
              credit: 0,
              description: `دریافت کارت‌خوان (POS) سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          if (bankPart > 0) {
            const bnkAcc = terAcc || debitAcc;
            previewLines.push({
              accountId: bnkAcc.id,
              accountCode: bnkAcc.code,
              accountTitle: bnkAcc.title,
              debit: bankPart,
              credit: 0,
              description: `دریافت حواله بانکی سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          if (otherPart > 0) {
            const othAcc = cfg?.quaternaryAccountId ? accById.get(cfg.quaternaryAccountId) || debitAcc : debitAcc;
            previewLines.push({
              accountId: othAcc.id,
              accountCode: othAcc.code,
              accountTitle: othAcc.title,
              debit: otherPart,
              credit: 0,
              description: `سایر اجزای دریافت سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          previewLines.push({
            accountId: creditAcc.id,
            accountCode: creditAcc.code,
            accountTitle: creditAcc.title,
            debit: 0,
            credit: netAmt,
            description: `تسویه حساب مشتریان — دریافت سپیدار ${r.docNumber || r.sourceId}`,
          });
        }
      } else if (docKind === 'sepidar_payments') {
        // Payment: Debit Payable/Counterparty (debitAcc), Credit Cash/Bank/Cheque (creditAcc or split)
        previewLines.push({
          accountId: debitAcc.id,
          accountCode: debitAcc.code,
          accountTitle: debitAcc.title,
          debit: netAmt,
          credit: 0,
          description: `پرداخت سپیدار شماره ${r.docNumber || r.sourceId}`,
        });
        const sumPaySplit = cashPart + bankPart;
        if (sumPaySplit === netAmt && cashPart > 0 && bankPart > 0 && secAcc) {
          previewLines.push({
            accountId: creditAcc.id,
            accountCode: creditAcc.code,
            accountTitle: creditAcc.title,
            debit: 0,
            credit: cashPart,
            description: `پرداخت نقدی سپیدار ${r.docNumber || r.sourceId}`,
          });
          previewLines.push({
            accountId: secAcc.id,
            accountCode: secAcc.code,
            accountTitle: secAcc.title,
            debit: 0,
            credit: bankPart,
            description: `پرداخت بانکی/حواله سپیدار ${r.docNumber || r.sourceId}`,
          });
        } else {
          previewLines.push({
            accountId: creditAcc.id,
            accountCode: creditAcc.code,
            accountTitle: creditAcc.title,
            debit: 0,
            credit: netAmt,
            description: `خروج وجه نقد/بانک — پرداخت سپیدار ${r.docNumber || r.sourceId}`,
          });
        }
      } else {
        // Purchase invoice (supports return reversal and optional VAT Input via terAcc)
        const effectivePurchaseVat = terAcc && taxAmt > 0 ? Math.min(taxAmt, netAmt) : 0;
        const purchaseNetExclVat = effectivePurchaseVat > 0 ? netAmt - effectivePurchaseVat : netAmt;
        if (r.isReturn) {
          previewLines.push({
            accountId: creditAcc.id,
            accountCode: creditAcc.code,
            accountTitle: creditAcc.title,
            debit: netAmt,
            credit: 0,
            description: `برگشت از خرید سپیدار شماره ${r.docNumber || r.sourceId}`,
          });
          if (purchaseNetExclVat > 0) {
            previewLines.push({
              accountId: debitAcc.id,
              accountCode: debitAcc.code,
              accountTitle: debitAcc.title,
              debit: 0,
              credit: purchaseNetExclVat,
              description: `کاهش موجودی/هزینه بابت برگشت خرید سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          if (effectivePurchaseVat > 0 && terAcc) {
            previewLines.push({
              accountId: terAcc.id,
              accountCode: terAcc.code,
              accountTitle: terAcc.title,
              debit: 0,
              credit: effectivePurchaseVat,
              description: `برگشت مالیات خرید سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
        } else {
          if (purchaseNetExclVat > 0) {
            previewLines.push({
              accountId: debitAcc.id,
              accountCode: debitAcc.code,
              accountTitle: debitAcc.title,
              debit: purchaseNetExclVat,
              credit: 0,
              description: `خرید سپیدار شماره ${r.docNumber || r.sourceId}`,
            });
          }
          if (effectivePurchaseVat > 0 && terAcc) {
            previewLines.push({
              accountId: terAcc.id,
              accountCode: terAcc.code,
              accountTitle: terAcc.title,
              debit: effectivePurchaseVat,
              credit: 0,
              description: `مالیات و عوارض خرید سپیدار ${r.docNumber || r.sourceId}`,
            });
          }
          previewLines.push({
            accountId: creditAcc.id,
            accountCode: creditAcc.code,
            accountTitle: creditAcc.title,
            debit: 0,
            credit: netAmt,
            description: `بستانکاری تأمین‌کننده — خرید سپیدار ${r.docNumber || r.sourceId}`,
          });
        }
      }
    }

    const sourceKey = buildStableSourceKey({
      sourceSystem: 'sepidar',
      installationId: r.sourceDbName || 'Sepidar01',
      branchId,
      periodId,
      sourceType: entityType,
      sourceDocumentId: r.sourceId,
    });
    const payloadHash = r.payloadHash || sha256Payload({ netAmt, taxAmt, cashPart, posPart, bankPart, isReturn: r.isReturn });
    const existingLink = linkBySourceKey.get(sourceKey);

    let postingStatus: SepidarBridgeCandidate['postingStatus'] =
      blockReasons.length === 0 ? 'ready' : 'blocked';

    if (existingLink) {
      if (existingLink.sourcePayloadHash !== payloadHash) {
        postingStatus = 'drift_detected';
        await markPostLinkDrift(
          branchId,
          periodId,
          sourceKey,
          payloadHash,
          'سند سپیدار پس از ثبت در دفترکل ERP در مبدأ تغییر کرده است.'
        );
      } else {
        postingStatus = 'posted';
      }
    }

    candidates.push({
      sourceId: r.sourceId,
      docNumber: r.docNumber || r.sourceId,
      jalaliDate,
      isReturn: Boolean(r.isReturn),
      rawStateCode: r.rawStateCode || null,
      mappedStatusMeaning: statusMapEntry?.isConfirmed ? statusMapEntry.mappedMeaning : null,
      matchStatus: r.matchStatus,
      netAmountRial: netAmt,
      cashPartRial: cashPart,
      posPartRial: posPart,
      bankPartRial: bankPart,
      taxRial: taxAmt,
      discountRial: discountAmt,
      sourceKey,
      payloadHash,
      postingStatus,
      blockReasons,
      postedVoucherId: existingLink?.journalVoucherId || null,
      postedVoucherNo: existingLink?.journalVoucherNo || null,
      previewLines,
    });
  }

  return {
    bridgeEnabled,
    ownershipAllowed,
    quarantinedUnknownStatusCount,
    candidates,
  };
}

export async function postSepidarDocumentToGl(
  branchId: string,
  periodId: string,
  docKind: SepidarBridgeDocKind,
  sourceId: string,
  actor: Stage2Actor,
  options?: { allowRepostAfterReverse?: boolean; repostReason?: string }
): Promise<{ journalVoucherId: string; journalVoucherNo: string; link: AccExternalPostLink }> {
  const preview = await previewSepidarDocumentsForPosting(branchId, periodId, docKind);
  const candidate = preview.candidates.find((c) => c.sourceId === sourceId);
  if (!candidate) {
    throw new Error(`سند سپیدار با شناسه ${sourceId} یافت نشد.`);
  }
  if (candidate.postingStatus === 'posted') {
    throw new Error(`سند سپیدار ${candidate.docNumber} قبلاً با شماره ${candidate.postedVoucherNo} ثبت شده است.`);
  }
  if (candidate.blockReasons.length > 0) {
    throw new Error(`امکان ثبت سند سپیدار نیست: ${candidate.blockReasons.join(' | ')}`);
  }

  let effectiveSourceKey = candidate.sourceKey;
  if (candidate.postingStatus === 'drift_detected') {
    if (!options?.allowRepostAfterReverse || !candidate.postedVoucherId) {
      throw new Error('تغییر پس از ثبت (Drift) شناسایی شده؛ ابتدا باید سند قبلی برگشت داده شود.');
    }
    const reason = options.repostReason?.trim() || `اصلاح Drift سند سپیدار ${candidate.docNumber}`;
    await reversePostedVoucher(branchId, periodId, candidate.postedVoucherId, reason, candidate.jalaliDate, toAuthUser(actor, true));
    effectiveSourceKey = `${candidate.sourceKey}::rev::${Date.now()}`;
  }

  const saved = await createOrUpdateJournalVoucher(
    branchId,
    periodId,
    {
      voucherDate: candidate.jalaliDate,
      effectiveDate: candidate.jalaliDate,
      voucherType: 'external_sepidar',
      description: `ثبت کنترل‌شده سند سپیدار (${docKind}) شماره ${candidate.docNumber}`,
      referenceNo: candidate.docNumber,
      sourceSystem: 'sepidar',
      sourceType: docKind,
      sourceDocumentId: candidate.sourceId,
      sourceKey: effectiveSourceKey,
      submitForApproval: true,
      lines: candidate.previewLines.map((l) => ({
        accountId: l.accountId,
        description: l.description,
        debit: l.debit,
        credit: l.credit,
      })),
    },
    toBridgeMakerUser('sepidar')
  );

  const posted = await approveAndPostVoucher(branchId, periodId, saved.voucher.id, toAuthUser(actor));

  const now = new Date().toISOString();
  const voucherNoStr = String(posted.voucherNo);
  const link = await saveExternalPostLink({
    id: uid('extlnk'),
    branchId,
    periodId,
    sourceSystem: 'sepidar',
    sourceDocType: docKind,
    sourceDocId: candidate.sourceId,
    sourceKey: candidate.sourceKey,
    sourcePayloadHash: candidate.payloadHash,
    latestPayloadHash: candidate.payloadHash,
    journalVoucherId: posted.id,
    journalVoucherNo: voucherNoStr,
    driftStatus: 'synced',
    driftDetail: null,
    postedBy: actor.name,
    postedAt: now,
    lastCheckedAt: now,
  });

  return { journalVoucherId: posted.id, journalVoucherNo: voucherNoStr, link };
}

// ============================================================================
// 5. PHASES 5 & 6: ERP INTERNAL SUBSYSTEM BRIDGES (Treasury, Sales, Purchase, Production ERP, Payroll)
// ============================================================================

export interface ErpBridgeInputRecord {
  id: string;
  date: string;
  docNo: string;
  title: string;
  amount: number;
  secondaryAmount?: number; // e.g., discount / tax / worker insurance 7%
  tertiaryAmount?: number; // e.g., payroll tax
  quaternaryAmount?: number; // e.g., employer insurance 23%
  otherDeductionsAmount?: number; // e.g., supplementary insurance / fines / other payroll deductions
  grossAmount?: number; // real payroll gross salary
  employeeCount?: number;
  isFinalized?: boolean; // required true for payroll periods
  payrollStatus?: string;
  linkedExpenseNo?: string | null;
  linkedPayrollNo?: string | null;
  debitSubledgerId?: string | null;
  creditSubledgerId?: string | null;
  // Multi-line composite treasury receipt channel breakdown (Rials)
  cashPartRial?: number;
  posPartRial?: number;
  bankPartRial?: number;
  chequePartRial?: number;
  // Optional Sepidar source link to prevent double posting between Phase 4 (sepidar_*) and Phase 5 (ERP)
  sepidarSourceId?: string | null;
}

export interface ErpBridgePreviewItem {
  recordId: string;
  docNo: string;
  date: string;
  title: string;
  amount: number;
  sourceKey: string;
  status: 'ready' | 'already_posted' | 'skipped_expense_linked' | 'blocked';
  reason: string | null;
  postedVoucherNo?: string | null;
  lines: Array<{
    accountId: string;
    accountCode: string;
    accountTitle: string;
    subledgerId?: string | null;
    debit: number;
    credit: number;
    description: string;
  }>;
}

export async function previewErpSubsystemBridge(
  branchId: string,
  periodId: string,
  bridgeKey: AccBridgeKey,
  records: ErpBridgeInputRecord[]
): Promise<{
  bridgeEnabled: boolean;
  config: AccSubsystemBridgeConfig;
  items: ErpBridgePreviewItem[];
}> {
  const [configs, accounts, postLinks, sepidarPostLinks, taxSettings] = await Promise.all([
    listSubsystemBridgeConfigs(branchId, periodId),
    listAccounts(branchId),
    listExternalPostLinks(branchId, periodId, 'erp_subsystem'),
    listExternalPostLinks(branchId, periodId, 'sepidar'),
    getTaxSettings(branchId, periodId),
  ]);

  const config = configs.find((c) => c.bridgeKey === bridgeKey)!;
  const accById = new Map(accounts.map((a) => [a.id, a]));
  const linkBySourceKey = new Map(postLinks.map((l) => [l.sourceKey, l]));
  const sepidarDocKindForErpBridge: string | null =
    bridgeKey === 'treasury_receipt'
      ? 'sepidar_receipts'
      : bridgeKey === 'treasury_payment'
        ? 'sepidar_payments'
        : bridgeKey === 'erp_sales'
          ? 'sepidar_sales'
          : bridgeKey === 'erp_purchase'
            ? 'sepidar_purchases'
            : null;
  const sepidarPostedByDocId = new Map(
    sepidarPostLinks
      .filter((l) => !sepidarDocKindForErpBridge || l.sourceDocType === sepidarDocKindForErpBridge)
      .map((l) => [String(l.sourceDocId || ''), l])
  );

  const debitAcc = config.debitAccountId ? accById.get(config.debitAccountId) : undefined;
  const creditAcc = config.creditAccountId ? accById.get(config.creditAccountId) : undefined;
  const secAcc = config.secondaryAccountId ? accById.get(config.secondaryAccountId) : undefined;
  const terAcc = config.tertiaryAccountId ? accById.get(config.tertiaryAccountId) : undefined;
  const quatAcc = config.quaternaryAccountId ? accById.get(config.quaternaryAccountId) : undefined;

  const items: ErpBridgePreviewItem[] = [];

  for (const r of records) {
    const amount = roundRial(r.amount || 0);
    const secAmt = Math.max(0, roundRial(r.secondaryAmount || 0));
    const terAmt = Math.max(0, roundRial(r.tertiaryAmount || 0));
    const quatAmt = Math.max(0, roundRial(r.quaternaryAmount || 0));
    const otherDedAmt = Math.max(0, roundRial(r.otherDeductionsAmount || 0));
    const jalaliDate = normalizeAccountingJalaliDate(r.date || '') || r.date || '';
    const sourceKey = buildStableSourceKey({
      sourceSystem: 'erp',
      installationId: 'erp',
      branchId,
      periodId,
      sourceType: bridgeKey,
      sourceDocumentId: r.id,
    });

    // Anti-double-counting: Skip treasury payments already posted from Phase 2 Real Expense Ledger OR Payroll Settlement!
    if (
      bridgeKey === 'treasury_payment' &&
      (String(r.docNo || '').startsWith('EXP-PAY-') ||
        Boolean(r.linkedExpenseNo) ||
        String(r.docNo || '').startsWith('PAYROLL-PAY-') ||
        Boolean(r.linkedPayrollNo))
    ) {
      items.push({
        recordId: r.id,
        docNo: r.docNo,
        date: jalaliDate,
        title: r.title,
        amount,
        sourceKey,
        status: 'skipped_expense_linked',
        reason:
          String(r.docNo || '').startsWith('PAYROLL-PAY-') || Boolean(r.linkedPayrollNo)
            ? 'این پرداخت متصل به تسویه حقوق پرسنل است و سند تسویه آن جداگانه کنترل می‌شود (جلوگیری از دوباره‌شماری هزینه حقوق).'
            : 'این پرداخت متصل به «دفتر هزینه واقعی» است و سند حسابداری آن قبلاً ثبت شده (کنترل عدم دوباره‌شماری).',
        lines: [],
      });
      continue;
    }

    const existing = linkBySourceKey.get(sourceKey);
    if (existing) {
      items.push({
        recordId: r.id,
        docNo: r.docNo,
        date: jalaliDate,
        title: r.title,
        amount,
        sourceKey,
        status: 'already_posted',
        reason: `قبلاً با سند ${existing.journalVoucherNo} در دفترکل قطعی شده است.`,
        postedVoucherNo: existing.journalVoucherNo,
        lines: [],
      });
      continue;
    }

    // Anti-double-counting with Phase 4 Sepidar Selective Bridge:
    // If this ERP record was auto-synced from Sepidar AND already posted via Phase 4 (`sepidar_*`), skip it!
    const sepSourceId = String(r.sepidarSourceId || '').trim();
    const existingSepidarLink = sepSourceId ? sepidarPostedByDocId.get(sepSourceId) : undefined;
    if (existingSepidarLink) {
      items.push({
        recordId: r.id,
        docNo: r.docNo,
        date: jalaliDate,
        title: r.title,
        amount,
        sourceKey,
        status: 'already_posted',
        reason: `این سند منتقله از سپیدار قبلاً از طریق پل فاز ۴ با سند ${existingSepidarLink.journalVoucherNo} در دفترکل ثبت شده است (جلوگیری از ثبت تکراری).`,
        postedVoucherNo: existingSepidarLink.journalVoucherNo,
        lines: [],
      });
      continue;
    }

    if (!config.isEnabled || !debitAcc || !creditAcc) {
      items.push({
        recordId: r.id,
        docNo: r.docNo,
        date: jalaliDate,
        title: r.title,
        amount,
        sourceKey,
        status: 'blocked',
        reason: 'پل این زیرسیستم هنوز پیکربندی و فعال نشده است.',
        lines: [],
      });
      continue;
    }

    if (bridgeKey === 'erp_payroll') {
      const rawSt = String(r.payrollStatus || (r as { status?: string }).status || '').trim();
      const statusLooksFinal =
        rawSt === 'ثبت شده' ||
        rawSt === 'بسته شده' ||
        rawSt === 'تأیید شده' ||
        rawSt === 'finalized' ||
        rawSt === 'closed';
      const explicitlyBlocked = r.isFinalized === false || (rawSt !== '' && !statusLooksFinal);
      const missingConfirmation = r.isFinalized !== true && !statusLooksFinal;
      if (explicitlyBlocked || missingConfirmation) {
        items.push({
          recordId: r.id,
          docNo: r.docNo,
          date: jalaliDate,
          title: r.title,
          amount,
          sourceKey,
          status: 'blocked',
          reason: `لیست حقوق در وضعیت «${rawSt || 'پیش‌نویس'}» است؛ فقط لیست ثبت/نهایی‌شده مجاز به انتقال به دفترکل است.`,
          lines: [],
        });
        continue;
      }
    }

    if (amount <= 0) {
      items.push({
        recordId: r.id,
        docNo: r.docNo,
        date: jalaliDate,
        title: r.title,
        amount,
        sourceKey,
        status: 'blocked',
        reason: 'مبلغ باید بزرگ‌تر از صفر باشد.',
        lines: [],
      });
      continue;
    }

    const lines: ErpBridgePreviewItem['lines'] = [];

    if (bridgeKey === 'erp_payroll') {
      // Real double-entry payroll accrual:
      // Debit 1: Salary Expense (gross = netPayable + workerInsurance7 + payrollTax + otherDeductions)
      // Debit 2: Employer Insurance 23% Expense (SEPARATE employer cost — never mixed with 7% worker share!)
      // Credit 1: Net Payroll Payable (`payableAmount`)
      // Credit 2: Worker Insurance 7% Payable
      // Credit 3: Employer Insurance 23% Payable
      // Credit 4: Payroll Tax Payable
      // Credit 5: Other Deductions Payable
      const workerInsAcc =
        (taxSettings.workerInsurancePayableAccountId ? accById.get(taxSettings.workerInsurancePayableAccountId) : undefined) ||
        secAcc;
      const empInsExpAcc =
        (taxSettings.employerInsuranceExpenseAccountId ? accById.get(taxSettings.employerInsuranceExpenseAccountId) : undefined) ||
        quatAcc;
      const empInsPayAcc =
        (taxSettings.employerInsurancePayableAccountId ? accById.get(taxSettings.employerInsurancePayableAccountId) : undefined) ||
        secAcc;
      const pTaxAcc =
        (taxSettings.payrollTaxAccountId ? accById.get(taxSettings.payrollTaxAccountId) : undefined) ||
        terAcc;
      const otherDedAcc =
        taxSettings.otherDeductionsPayableAccountId
          ? accById.get(taxSettings.otherDeductionsPayableAccountId)
          : undefined;

      const missingAccReasons: string[] = [];
      if (secAmt > 0 && !workerInsAcc) missingAccReasons.push('حساب بیمه سهم کارگر ۷٪ (پرداختنی)');
      if (quatAmt > 0 && !empInsExpAcc) missingAccReasons.push('حساب هزینه بیمه سهم کارفرما ۲۳٪');
      if (quatAmt > 0 && !empInsPayAcc) missingAccReasons.push('حساب بیمه سهم کارفرما ۲۳٪ (پرداختنی)');
      if (terAmt > 0 && !pTaxAcc) missingAccReasons.push('حساب مالیات حقوق پرداختنی');
      if (otherDedAmt > 0 && !otherDedAcc) missingAccReasons.push('حساب سایر کسورات حقوق پرداختنی');

      const grossExpected = amount + secAmt + terAmt + otherDedAmt;
      const grossProvided = r.grossAmount !== undefined ? roundRial(r.grossAmount) : grossExpected;

      if (missingAccReasons.length > 0) {
        items.push({
          recordId: r.id,
          docNo: r.docNo,
          date: jalaliDate,
          title: r.title,
          amount: grossProvided + quatAmt,
          sourceKey,
          status: 'blocked',
          reason: `حساب‌های الزامی حقوق پیکربندی نشده‌اند: ${missingAccReasons.join('، ')}`,
          lines: [],
        });
        continue;
      }

      if (grossProvided !== grossExpected) {
        items.push({
          recordId: r.id,
          docNo: r.docNo,
          date: jalaliDate,
          title: r.title,
          amount: grossProvided + quatAmt,
          sourceKey,
          status: 'blocked',
          reason: `عدم توازن اجزای حقوق (ناخالص ${grossProvided} ≠ جمع خالص + بیمه کارگر + مالیات + کسورات ${grossExpected})؛ پیش از ثبت اصلاح کنید.`,
          lines: [],
        });
        continue;
      }

      const empSuffix = r.employeeCount ? ` (${r.employeeCount} نفر)` : '';
      lines.push({
        accountId: debitAcc.id,
        accountCode: debitAcc.code,
        accountTitle: debitAcc.title,
        debit: grossProvided,
        credit: 0,
        description: `هزینه حقوق و مزایای ناخالص — ${r.title}${empSuffix}`,
      });
      if (quatAmt > 0 && empInsExpAcc) {
        lines.push({
          accountId: empInsExpAcc.id,
          accountCode: empInsExpAcc.code,
          accountTitle: empInsExpAcc.title,
          debit: quatAmt,
          credit: 0,
          description: `هزینه بیمه سهم کارفرما (۲۳٪) — ${r.title}`,
        });
      }
      lines.push({
        accountId: creditAcc.id,
        accountCode: creditAcc.code,
        accountTitle: creditAcc.title,
        debit: 0,
        credit: amount,
        description: `خالص حقوق پرداختنی به پرسنل — ${r.title}`,
      });
      if (secAmt > 0 && workerInsAcc) {
        lines.push({
          accountId: workerInsAcc.id,
          accountCode: workerInsAcc.code,
          accountTitle: workerInsAcc.title,
          debit: 0,
          credit: secAmt,
          description: `حق بیمه تامین اجتماعی سهم کارگر (۷٪) — ${r.title}`,
        });
      }
      if (quatAmt > 0 && empInsPayAcc) {
        lines.push({
          accountId: empInsPayAcc.id,
          accountCode: empInsPayAcc.code,
          accountTitle: empInsPayAcc.title,
          debit: 0,
          credit: quatAmt,
          description: `حق بیمه تامین اجتماعی سهم کارفرما (۲۳٪) — ${r.title}`,
        });
      }
      if (terAmt > 0 && pTaxAcc) {
        lines.push({
          accountId: pTaxAcc.id,
          accountCode: pTaxAcc.code,
          accountTitle: pTaxAcc.title,
          debit: 0,
          credit: terAmt,
          description: `مالیات حقوق پرداختنی — ${r.title}`,
        });
      }
      if (otherDedAmt > 0 && otherDedAcc) {
        lines.push({
          accountId: otherDedAcc.id,
          accountCode: otherDedAcc.code,
          accountTitle: otherDedAcc.title,
          debit: 0,
          credit: otherDedAmt,
          description: `سایر کسورات حقوقی (بیمه تکمیلی/کسورات) — ${r.title}`,
        });
      }
    } else if (
      bridgeKey === 'treasury_receipt' &&
      (r.cashPartRial !== undefined ||
        r.posPartRial !== undefined ||
        r.bankPartRial !== undefined ||
        r.chequePartRial !== undefined)
    ) {
      // Multi-line composite receipt posting: split debit lines per channel (Cash / POS / Bank / Cheque) -> single Credit AR
      const cashPart = Math.max(0, roundRial(r.cashPartRial || 0));
      const posPart = Math.max(0, roundRial(r.posPartRial || 0));
      const bankPart = Math.max(0, roundRial(r.bankPartRial || 0));
      const chequePart = Math.max(0, roundRial(r.chequePartRial || 0));
      const splitSum = cashPart + posPart + bankPart + chequePart;

      if (splitSum !== amount) {
        items.push({
          recordId: r.id,
          docNo: r.docNo,
          date: jalaliDate,
          title: r.title,
          amount,
          sourceKey,
          status: 'blocked',
          reason: `مجموع اقلام تفکیکی دریافت (نقد ${cashPart} + کارتخوان ${posPart} + بانک ${bankPart} + چک ${chequePart} = ${splitSum}) با مبلغ کل سند (${amount}) برابر نیست.`,
          lines: [],
        });
        continue;
      }

      if (cashPart > 0) {
        lines.push({
          accountId: debitAcc.id,
          accountCode: debitAcc.code,
          accountTitle: debitAcc.title,
          subledgerId: r.debitSubledgerId || null,
          debit: cashPart,
          credit: 0,
          description: `بخش نقدی — ${r.title}`,
        });
      }
      if (posPart > 0) {
        const posAcc = secAcc || debitAcc;
        lines.push({
          accountId: posAcc.id,
          accountCode: posAcc.code,
          accountTitle: posAcc.title,
          subledgerId: r.debitSubledgerId || null,
          debit: posPart,
          credit: 0,
          description: `بخش کارتخوان (POS) — ${r.title}`,
        });
      }
      if (bankPart > 0) {
        const bnkAcc = terAcc || debitAcc;
        lines.push({
          accountId: bnkAcc.id,
          accountCode: bnkAcc.code,
          accountTitle: bnkAcc.title,
          subledgerId: r.debitSubledgerId || null,
          debit: bankPart,
          credit: 0,
          description: `بخش حواله بانکی — ${r.title}`,
        });
      }
      if (chequePart > 0) {
        const chqAcc = quatAcc || debitAcc;
        lines.push({
          accountId: chqAcc.id,
          accountCode: chqAcc.code,
          accountTitle: chqAcc.title,
          subledgerId: r.debitSubledgerId || null,
          debit: chequePart,
          credit: 0,
          description: `بخش چک دریافتنی — ${r.title}`,
        });
      }
      lines.push({
        accountId: creditAcc.id,
        accountCode: creditAcc.code,
        accountTitle: creditAcc.title,
        subledgerId: r.creditSubledgerId || null,
        debit: 0,
        credit: amount,
        description: r.title,
      });
    } else {
      lines.push({
        accountId: debitAcc.id,
        accountCode: debitAcc.code,
        accountTitle: debitAcc.title,
        subledgerId: r.debitSubledgerId || null,
        debit: amount,
        credit: 0,
        description: r.title,
      });
      lines.push({
        accountId: creditAcc.id,
        accountCode: creditAcc.code,
        accountTitle: creditAcc.title,
        subledgerId: r.creditSubledgerId || null,
        debit: 0,
        credit: amount,
        description: r.title,
      });
    }

    items.push({
      recordId: r.id,
      docNo: r.docNo,
      date: jalaliDate,
      title: r.title,
      amount,
      sourceKey,
      status: 'ready',
      reason: null,
      lines,
    });
  }

  return { bridgeEnabled: config.isEnabled, config, items };
}

export async function postErpSubsystemBridgeBatch(
  branchId: string,
  periodId: string,
  bridgeKey: AccBridgeKey,
  records: ErpBridgeInputRecord[],
  actor: Stage2Actor
): Promise<{
  postedCount: number;
  skippedCount: number;
  errors: Array<{ recordId: string; message: string }>;
  vouchers: Array<{ recordId: string; journalVoucherId: string; journalVoucherNo: string }>;
}> {
  const preview = await previewErpSubsystemBridge(branchId, periodId, bridgeKey, records);
  if (!preview.bridgeEnabled) {
    throw new Error('این پل زیرسیستم هنوز توسط حسابدار فعال نشده است.');
  }

  const vouchers: Array<{ recordId: string; journalVoucherId: string; journalVoucherNo: string }> = [];
  const errors: Array<{ recordId: string; message: string }> = [];
  let skippedCount = 0;

  for (const item of preview.items) {
    if (item.status === 'already_posted' || item.status === 'skipped_expense_linked') {
      skippedCount++;
      continue;
    }
    if (item.status !== 'ready') {
      errors.push({ recordId: item.recordId, message: item.reason || 'غیرقابل ثبت' });
      continue;
    }
    try {
      const saved = await createOrUpdateJournalVoucher(
        branchId,
        periodId,
        {
          voucherDate: item.date,
          effectiveDate: item.date,
          voucherType: bridgeKeyToVoucherType(bridgeKey),
          description: `${item.title} [${item.docNo}]`,
          referenceNo: item.docNo,
          sourceSystem: 'erp',
          sourceType: bridgeKey,
          sourceDocumentId: item.recordId,
          sourceKey: item.sourceKey,
          submitForApproval: true,
          lines: item.lines.map((l) => ({
            accountId: l.accountId,
            subledgerId: l.subledgerId || null,
            description: l.description,
            debit: l.debit,
            credit: l.credit,
          })),
        },
        toBridgeMakerUser(bridgeKey)
      );
      const posted = await approveAndPostVoucher(branchId, periodId, saved.voucher.id, toAuthUser(actor));
      const hash = sha256Payload(item.lines);
      const now = new Date().toISOString();
      const voucherNoStr = String(posted.voucherNo);
      await saveExternalPostLink({
        id: uid('extlnk'),
        branchId,
        periodId,
        sourceSystem: 'erp_subsystem',
        sourceDocType: bridgeKey,
        sourceDocId: item.recordId,
        sourceKey: item.sourceKey,
        sourcePayloadHash: hash,
        latestPayloadHash: hash,
        journalVoucherId: posted.id,
        journalVoucherNo: voucherNoStr,
        driftStatus: 'synced',
        driftDetail: null,
        postedBy: actor.name,
        postedAt: now,
        lastCheckedAt: now,
      });
      vouchers.push({
        recordId: item.recordId,
        journalVoucherId: posted.id,
        journalVoucherNo: voucherNoStr,
      });
    } catch (err: any) {
      errors.push({ recordId: item.recordId, message: err?.message || 'خطا در ثبت سند' });
    }
  }

  return { postedCount: vouchers.length, skippedCount, errors, vouchers };
}

// ============================================================================
// 6. FIXED ASSETS & DEPRECIATION MODULE (STD 11 / ARTICLE 149)
// ============================================================================

const FIXED_ASSET_SELECT_COLS = `
  id, branch_id, asset_code, asset_tag, title, category, category_id,
  serial_number, brand_model, location_text, location,
  acquisition_date, acquisition_cost, salvage_value, useful_life_months,
  depreciation_method, depreciation_rate_percent, accumulated_depreciation,
  asset_account_id, accumulated_dep_account_id, dep_expense_account_id,
  cost_scope, department_id, cost_allocations_json, cost_center,
  purchase_invoice_id, supplier_id, acquisition_voucher_id,
  is_depreciation_paused, pause_reason,
  status, disposal_date, disposal_amount, disposal_type,
  disposal_proceeds_rial, disposal_gain_loss_rial, disposal_voucher_id, disposal_notes,
  notes, created_by, created_at, updated_at
`;

function parseJsonArray<T>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as T[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function mapFixedAssetRow(r: any): AccFixedAsset {
  const scope: AccAssetCostScope =
    r.cost_scope === 'shared_production' || r.cost_scope === 'administrative'
      ? r.cost_scope
      : 'department';
  const method: AccFixedAsset['depreciationMethod'] =
    r.depreciation_method === 'declining_balance'
      ? 'declining_balance'
      : r.depreciation_method === 'straight_line'
        ? 'straight_line'
        : 'straight_line';
  const validStatuses: AccAssetStatus[] = [
    'active',
    'paused',
    'fully_depreciated',
    'disposed',
    'scrapped',
    'under_review',
  ];
  const rawStatus = String(r.status || 'active') as AccAssetStatus;
  const status: AccAssetStatus = validStatuses.includes(rawStatus) ? rawStatus : 'active';
  const allocs = parseJsonArray<AccAssetCostAllocation>(r.cost_allocations_json);

  return {
    id: r.id,
    branchId: r.branch_id,
    assetCode: r.asset_code,
    assetTag: r.asset_tag || r.asset_code || null,
    title: r.title,
    category: r.category || 'عمومی',
    categoryId: r.category_id || null,
    serialNumber: r.serial_number || null,
    brandModel: r.brand_model || null,
    locationText: r.location_text || r.location || null,
    location: r.location || r.location_text || null,
    acquisitionDate: r.acquisition_date,
    acquisitionCost: Number(r.acquisition_cost || 0),
    salvageValue: Number(r.salvage_value || 0),
    usefulLifeMonths: Number(r.useful_life_months || 60),
    depreciationMethod: method,
    depreciationRatePercent:
      r.depreciation_rate_percent !== null && r.depreciation_rate_percent !== undefined
        ? Number(r.depreciation_rate_percent)
        : null,
    accumulatedDepreciation: Number(r.accumulated_depreciation || 0),
    assetAccountId: r.asset_account_id || '',
    accumulatedDepAccountId: r.accumulated_dep_account_id || '',
    depExpenseAccountId: r.dep_expense_account_id || '',
    costScope: scope,
    departmentId: scope === 'department' ? r.department_id || null : null,
    costAllocations: allocs,
    costCenter: r.cost_center || formatCostCenterKey(scope, r.department_id),
    purchaseInvoiceId: r.purchase_invoice_id || null,
    supplierId: r.supplier_id || null,
    acquisitionVoucherId: r.acquisition_voucher_id || null,
    isDepreciationPaused: Boolean(r.is_depreciation_paused) || status === 'paused',
    pauseReason: r.pause_reason || null,
    status,
    disposalDate: r.disposal_date || null,
    disposalAmount:
      r.disposal_amount !== null && r.disposal_amount !== undefined
        ? Number(r.disposal_amount)
        : null,
    disposalType: (r.disposal_type === 'sale' || r.disposal_type === 'scrap' || r.disposal_type === 'loss'
      ? r.disposal_type
      : null) as AccAssetDisposalType | null,
    disposalProceedsRial:
      r.disposal_proceeds_rial !== null && r.disposal_proceeds_rial !== undefined
        ? Number(r.disposal_proceeds_rial)
        : null,
    disposalGainLossRial:
      r.disposal_gain_loss_rial !== null && r.disposal_gain_loss_rial !== undefined
        ? Number(r.disposal_gain_loss_rial)
        : null,
    disposalVoucherId: r.disposal_voucher_id || null,
    disposalNotes: r.disposal_notes || null,
    notes: r.notes || null,
    createdBy: r.created_by || null,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapAssetCategoryRow(r: any): AccFixedAssetCategory {
  return {
    id: r.id,
    branchId: r.branch_id,
    code: r.code,
    title: r.title,
    defaultMethod: r.default_method === 'declining_balance' ? 'declining_balance' : 'straight_line',
    defaultUsefulLifeMonths: Number(r.default_useful_life_months || 60),
    defaultRatePercent:
      r.default_rate_percent !== null && r.default_rate_percent !== undefined
        ? Number(r.default_rate_percent)
        : null,
    defaultAssetAccountId: r.default_asset_account_id || null,
    defaultAccumDepAccountId: r.default_accum_dep_account_id || null,
    defaultDepExpenseAccountId: r.default_dep_expense_account_id || null,
    isActive: r.is_active !== false,
    createdAt: new Date(r.created_at).toISOString(),
    updatedAt: new Date(r.updated_at).toISOString(),
  };
}

function mapAssetEventRow(r: any): AccFixedAssetEvent {
  return {
    id: r.id,
    branchId: r.branch_id,
    assetId: r.asset_id,
    eventType: String(r.event_type) as AccAssetEventType,
    eventDate: r.event_date,
    amountRial: Number(r.amount_rial || 0),
    fromCostScope: r.from_cost_scope || null,
    toCostScope: r.to_cost_scope || null,
    fromDeptId: r.from_dept_id || null,
    toDeptId: r.to_dept_id || null,
    voucherId: r.voucher_id || null,
    voucherNo: r.voucher_no || null,
    description: r.description || '',
    createdBy: r.created_by || 'system',
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function resolveJalaliYear(periodId: string, fallbackDate?: string, explicitYear?: number): number {
  if (explicitYear && Number.isInteger(explicitYear) && explicitYear >= 1300 && explicitYear <= 1500) {
    return explicitYear;
  }
  const dateMatch = String(fallbackDate || '').match(/^(\d{4})\/\d{2}\/\d{2}$/);
  if (dateMatch) return Number(dateMatch[1]);
  const pidMatch = String(periodId || '').match(/(1[34]\d{2})/);
  if (pidMatch) return Number(pidMatch[1]);
  const todayMatch = getTodayJalali().match(/^(\d{4})\//);
  return todayMatch ? Number(todayMatch[1]) : 1405;
}

async function insertAssetEvent(
  poolOrClient: { query: Pool['query'] } | null,
  evt: Omit<AccFixedAssetEvent, 'id' | 'createdAt'>
): Promise<AccFixedAssetEvent> {
  const rec: AccFixedAssetEvent = {
    ...evt,
    id: uid('fae'),
    createdAt: new Date().toISOString(),
  };
  if (poolOrClient) {
    await poolOrClient.query(
      `INSERT INTO acc_fixed_asset_events (
         id, branch_id, asset_id, event_type, event_date, amount_rial,
         from_cost_scope, to_cost_scope, from_dept_id, to_dept_id,
         voucher_id, voucher_no, description, created_by, created_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NOW())`,
      [
        rec.id,
        rec.branchId,
        rec.assetId,
        rec.eventType,
        rec.eventDate,
        roundRial(rec.amountRial),
        rec.fromCostScope || null,
        rec.toCostScope || null,
        rec.fromDeptId || null,
        rec.toDeptId || null,
        rec.voucherId || null,
        rec.voucherNo || null,
        rec.description || '',
        rec.createdBy || 'system',
      ]
    );
  } else {
    localStage2Store.fixedAssetEvents.push(rec);
  }
  return rec;
}

// ---------- Asset Categories (Article 149) ----------

export async function seedDefaultFixedAssetCategories(
  branchId: string,
  actor?: Stage2Actor
): Promise<{ categories: AccFixedAssetCategory[]; createdCount: number }> {
  const accounts = await listAccounts(branchId).catch(() => []);
  const pickAccount = (codes: string[], fallbackPred: (a: any) => boolean) => {
    for (const c of codes) {
      const exact = accounts.find((a) => a.isPostable && a.isActive && a.code === c);
      if (exact) return exact.id;
    }
    const found = accounts.find((a) => a.isPostable && a.isActive && fallbackPred(a));
    return found?.id || null;
  };

  const defAssetAcc = pickAccount(['2101', '2102', '2103'], (a) => a.code.startsWith('21'));
  const defAccumAcc = pickAccount(['2201', '2202', '2203'], (a) => a.code.startsWith('22'));
  const defExpAcc = pickAccount(['7302', '7102', '7202'], (a) => a.category === 'expense');

  const pool = await getStage2Pool(branchId);
  let createdCount = 0;

  if (pool) {
    for (const cat of DEFAULT_ARTICLE_149_CATEGORIES) {
      const res = await pool.query(
        `INSERT INTO acc_fixed_asset_categories (
           id, branch_id, code, title, default_method, default_useful_life_months,
           default_rate_percent, default_asset_account_id, default_accum_dep_account_id,
           default_dep_expense_account_id, is_active, created_at, updated_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE,NOW(),NOW())
         ON CONFLICT (branch_id, code) DO NOTHING`,
        [
          uid('facat'),
          branchId,
          cat.code,
          cat.title,
          cat.defaultMethod,
          cat.defaultUsefulLifeMonths,
          cat.defaultRatePercent,
          defAssetAcc,
          defAccumAcc,
          defExpAcc,
        ]
      );
      createdCount += res.rowCount || 0;
    }
  } else {
    const now = new Date().toISOString();
    for (const cat of DEFAULT_ARTICLE_149_CATEGORIES) {
      const exists = localStage2Store.fixedAssetCategories.some(
        (c) => c.branchId === branchId && c.code.toUpperCase() === cat.code.toUpperCase()
      );
      if (!exists) {
        localStage2Store.fixedAssetCategories.push({
          id: uid('facat'),
          branchId,
          code: cat.code,
          title: cat.title,
          defaultMethod: cat.defaultMethod,
          defaultUsefulLifeMonths: cat.defaultUsefulLifeMonths,
          defaultRatePercent: cat.defaultRatePercent,
          defaultAssetAccountId: defAssetAcc,
          defaultAccumDepAccountId: defAccumAcc,
          defaultDepExpenseAccountId: defExpAcc,
          isActive: true,
          createdAt: now,
          updatedAt: now,
        });
        createdCount += 1;
      }
    }
  }

  if (createdCount > 0 && actor) {
    await logAccountingAudit({
      branchId,
      entityType: 'fixed_asset_category',
      entityId: branchId,
      action: 'seed_defaults',
      actor: toAuthUser(actor),
      details: { reason: `ایجاد ${createdCount} طبقه پیش‌فرض ماده ۱۴۹` },
    });
  }

  const list = await listFixedAssetCategories(branchId, true);
  return { categories: list, createdCount };
}

export async function listFixedAssetCategories(
  branchId: string,
  skipAutoSeed = false
): Promise<AccFixedAssetCategory[]> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, code, title, default_method, default_useful_life_months,
              default_rate_percent, default_asset_account_id, default_accum_dep_account_id,
              default_dep_expense_account_id, is_active, created_at, updated_at
       FROM acc_fixed_asset_categories
       WHERE branch_id = $1
       ORDER BY code ASC`,
      [branchId]
    );
    if (res.rows.length === 0 && !skipAutoSeed) {
      const seeded = await seedDefaultFixedAssetCategories(branchId);
      return seeded.categories;
    }
    return res.rows.map(mapAssetCategoryRow);
  }

  const local = localStage2Store.fixedAssetCategories
    .filter((c) => c.branchId === branchId)
    .sort((a, b) => a.code.localeCompare(b.code));
  if (local.length === 0 && !skipAutoSeed) {
    const seeded = await seedDefaultFixedAssetCategories(branchId);
    return seeded.categories;
  }
  return local;
}

export async function saveFixedAssetCategory(
  branchId: string,
  payload: {
    id?: string;
    code: string;
    title: string;
    defaultMethod?: AccAssetDepreciationMethod;
    defaultUsefulLifeMonths?: number;
    defaultRatePercent?: number | null;
    defaultAssetAccountId?: string | null;
    defaultAccumDepAccountId?: string | null;
    defaultDepExpenseAccountId?: string | null;
    isActive?: boolean;
  },
  actor: Stage2Actor
): Promise<AccFixedAssetCategory> {
  const code = String(payload.code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
  const title = String(payload.title || '').trim();
  const method: AccAssetDepreciationMethod =
    payload.defaultMethod === 'declining_balance' ? 'declining_balance' : 'straight_line';
  const life = Math.max(1, Math.round(Number(payload.defaultUsefulLifeMonths || 60)));
  const rate =
    payload.defaultRatePercent !== undefined && payload.defaultRatePercent !== null && String(payload.defaultRatePercent) !== ''
      ? Math.max(0.01, Math.min(100, Number(payload.defaultRatePercent)))
      : method === 'declining_balance'
        ? Math.round((200 / life) * 100) / 100
        : Math.round((1200 / life) * 100) / 100;

  if (!code) throw new Error('کد گروه دارایی (لاتین کوتاه مثل MCH) الزامی است.');
  if (!title) throw new Error('عنوان طبقه دارایی ثابت الزامی است.');

  const existingList = await listFixedAssetCategories(branchId, true);
  const existing = existingList.find((c) => (payload.id ? c.id === payload.id : false));
  const dup = existingList.find((c) => c.code.toUpperCase() === code && c.id !== existing?.id);
  if (dup) {
    throw new Error(`کد گروه «${code}» قبلاً برای طبقه «${dup.title}» ثبت شده است.`);
  }

  const now = new Date().toISOString();
  const rec: AccFixedAssetCategory = {
    id: existing?.id || uid('facat'),
    branchId,
    code,
    title,
    defaultMethod: method,
    defaultUsefulLifeMonths: life,
    defaultRatePercent: rate,
    defaultAssetAccountId: payload.defaultAssetAccountId || null,
    defaultAccumDepAccountId: payload.defaultAccumDepAccountId || null,
    defaultDepExpenseAccountId: payload.defaultDepExpenseAccountId || null,
    isActive: payload.isActive !== false,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  const pool = await getStage2Pool(branchId);
  if (pool) {
    await pool.query(
      `INSERT INTO acc_fixed_asset_categories (
         id, branch_id, code, title, default_method, default_useful_life_months,
         default_rate_percent, default_asset_account_id, default_accum_dep_account_id,
         default_dep_expense_account_id, is_active, created_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NOW(),NOW())
       ON CONFLICT (id) DO UPDATE SET
         code = EXCLUDED.code,
         title = EXCLUDED.title,
         default_method = EXCLUDED.default_method,
         default_useful_life_months = EXCLUDED.default_useful_life_months,
         default_rate_percent = EXCLUDED.default_rate_percent,
         default_asset_account_id = EXCLUDED.default_asset_account_id,
         default_accum_dep_account_id = EXCLUDED.default_accum_dep_account_id,
         default_dep_expense_account_id = EXCLUDED.default_dep_expense_account_id,
         is_active = EXCLUDED.is_active,
         updated_at = NOW()`,
      [
        rec.id,
        rec.branchId,
        rec.code,
        rec.title,
        rec.defaultMethod,
        rec.defaultUsefulLifeMonths,
        rec.defaultRatePercent,
        rec.defaultAssetAccountId,
        rec.defaultAccumDepAccountId,
        rec.defaultDepExpenseAccountId,
        rec.isActive,
      ]
    );
  } else {
    const idx = localStage2Store.fixedAssetCategories.findIndex((c) => c.id === rec.id);
    if (idx >= 0) localStage2Store.fixedAssetCategories[idx] = rec;
    else localStage2Store.fixedAssetCategories.push(rec);
  }

  await logAccountingAudit({
    branchId,
    entityType: 'fixed_asset_category',
    entityId: rec.id,
    action: existing ? 'update_category' : 'create_category',
    actor: toAuthUser(actor),
    details: { reason: `طبقه دارایی ${rec.code} — ${rec.title}` },
  });

  return rec;
}

// ---------- Asset Tag Suggestion (`<BRANCH_CODE>-<GROUP_CODE>-<SEQ>`) ----------

export async function suggestNextAssetTag(
  branchId: string,
  categoryIdOrCode?: string | null
): Promise<string> {
  const categories = await listFixedAssetCategories(branchId);
  const raw = String(categoryIdOrCode || '').trim();
  const matchedCat =
    categories.find((c) => c.id === raw) ||
    categories.find((c) => c.code.toUpperCase() === raw.toUpperCase()) ||
    categories.find((c) => c.title === raw);
  const groupCode = (matchedCat?.code || raw || 'GEN')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6) || 'GEN';
  const branchCode = normalizeBranchTagCode(branchId);
  const prefix = `${branchCode}-${groupCode}-`;
  const re = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\d+)$`, 'i');

  const assets = await listFixedAssets(branchId);
  let maxSeq = 0;
  for (const a of assets) {
    for (const candidate of [a.assetTag, a.assetCode]) {
      if (!candidate) continue;
      const m = String(candidate).trim().match(re);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
      }
    }
  }
  return formatFixedAssetTag(branchId, groupCode, maxSeq + 1);
}

// ---------- Fixed Assets List / Search / Card / CRUD ----------

export interface FixedAssetFilters {
  categoryId?: string;
  status?: string;
  costScope?: string;
  departmentId?: string;
  search?: string;
}

export async function listFixedAssets(
  branchId: string,
  filters?: FixedAssetFilters
): Promise<AccFixedAsset[]> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const clauses: string[] = ['branch_id = $1'];
    const params: any[] = [branchId];

    if (filters?.categoryId) {
      params.push(filters.categoryId);
      clauses.push(`category_id = $${params.length}`);
    }
    if (filters?.status) {
      params.push(filters.status);
      clauses.push(`status = $${params.length}`);
    }
    if (filters?.costScope) {
      params.push(filters.costScope);
      clauses.push(`cost_scope = $${params.length}`);
    }
    if (filters?.departmentId) {
      params.push(filters.departmentId);
      clauses.push(
        `(department_id = $${params.length} OR EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(cost_allocations_json, '[]'::jsonb)) elem
           WHERE elem->>'departmentId' = $${params.length}
         ))`
      );
    }
    if (filters?.search && filters.search.trim()) {
      const q = `%${normalizePersianSearchParam(filters.search)}%`;
      params.push(q);
      const p = `$${params.length}`;
      clauses.push(`(
        ${pgNormalizePersianSql('title')} LIKE ${p}
        OR ${pgNormalizePersianSql('asset_tag')} LIKE ${p}
        OR ${pgNormalizePersianSql('asset_code')} LIKE ${p}
        OR ${pgNormalizePersianSql('serial_number')} LIKE ${p}
        OR ${pgNormalizePersianSql('brand_model')} LIKE ${p}
        OR ${pgNormalizePersianSql('location_text')} LIKE ${p}
        OR ${pgNormalizePersianSql('category')} LIKE ${p}
      )`);
    }

    const res = await pool.query(
      `SELECT ${FIXED_ASSET_SELECT_COLS}
       FROM acc_fixed_assets
       WHERE ${clauses.join(' AND ')}
       ORDER BY COALESCE(NULLIF(asset_tag, ''), asset_code) ASC`,
      params
    );
    return res.rows.map(mapFixedAssetRow);
  }

  let list = localStage2Store.fixedAssets.filter((a) => a.branchId === branchId);
  if (filters?.categoryId) list = list.filter((a) => a.categoryId === filters.categoryId);
  if (filters?.status) list = list.filter((a) => a.status === filters.status);
  if (filters?.costScope) list = list.filter((a) => a.costScope === filters.costScope);
  if (filters?.departmentId) {
    list = list.filter(
      (a) =>
        a.departmentId === filters.departmentId ||
        (a.costAllocations || []).some((al) => al.departmentId === filters.departmentId)
    );
  }
  if (filters?.search && filters.search.trim()) {
    const q = filters.search.trim();
    list = list.filter(
      (a) =>
        matchPersianString(a.title, q) ||
        matchPersianString(a.assetTag || '', q) ||
        matchPersianString(a.assetCode || '', q) ||
        matchPersianString(a.serialNumber || '', q) ||
        matchPersianString(a.brandModel || '', q) ||
        matchPersianString(a.locationText || '', q) ||
        matchPersianString(a.category || '', q)
    );
  }
  return list.sort((a, b) => (a.assetTag || a.assetCode).localeCompare(b.assetTag || b.assetCode));
}

export async function getFixedAssetById(branchId: string, assetId: string): Promise<AccFixedAsset | null> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const res = await pool.query(
      `SELECT ${FIXED_ASSET_SELECT_COLS} FROM acc_fixed_assets WHERE branch_id = $1 AND id = $2 LIMIT 1`,
      [branchId, assetId]
    );
    return res.rows[0] ? mapFixedAssetRow(res.rows[0]) : null;
  }
  return localStage2Store.fixedAssets.find((a) => a.branchId === branchId && a.id === assetId) || null;
}

export async function listFixedAssetEvents(
  branchId: string,
  assetId: string
): Promise<AccFixedAssetEvent[]> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, asset_id, event_type, event_date, amount_rial,
              from_cost_scope, to_cost_scope, from_dept_id, to_dept_id,
              voucher_id, voucher_no, description, created_by, created_at
       FROM acc_fixed_asset_events
       WHERE branch_id = $1 AND asset_id = $2
       ORDER BY event_date DESC, created_at DESC`,
      [branchId, assetId]
    );
    return res.rows.map(mapAssetEventRow);
  }
  return localStage2Store.fixedAssetEvents
    .filter((e) => e.branchId === branchId && e.assetId === assetId)
    .sort((a, b) => b.eventDate.localeCompare(a.eventDate) || b.createdAt.localeCompare(a.createdAt));
}

export async function getFixedAssetCard(branchId: string, assetId: string) {
  const asset = await getFixedAssetById(branchId, assetId);
  if (!asset) throw new Error('دارایی ثابت یافت نشد.');
  const [categories, events, pool] = await Promise.all([
    listFixedAssetCategories(branchId, true),
    listFixedAssetEvents(branchId, assetId),
    getStage2Pool(branchId),
  ]);
  let depreciationRuns: AccDepreciationRun[] = [];
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, asset_id, asset_code, asset_title, jalali_year, jalali_month,
              depreciation_amount, cost_allocations_json, journal_voucher_id, journal_voucher_no, posted_by, posted_at
       FROM acc_depreciation_runs
       WHERE branch_id = $1 AND asset_id = $2
       ORDER BY jalali_year DESC, jalali_month DESC`,
      [branchId, assetId]
    );
    depreciationRuns = res.rows.map(mapDepreciationRunRow);
  } else {
    depreciationRuns = localStage2Store.depreciationRuns
      .filter((r) => r.branchId === branchId && r.assetId === assetId)
      .sort((a, b) => (b.jalaliYear || 0) - (a.jalaliYear || 0) || b.jalaliMonth - a.jalaliMonth);
  }
  const category = asset.categoryId ? categories.find((c) => c.id === asset.categoryId) || null : null;
  const depreciableBase = Math.max(0, asset.acquisitionCost - asset.salvageValue);
  const netBookValue = Math.max(0, asset.acquisitionCost - asset.accumulatedDepreciation);
  const remainingDepreciable = Math.max(0, depreciableBase - asset.accumulatedDepreciation);
  return {
    asset,
    category,
    events,
    depreciationRuns,
    depreciableBase,
    netBookValue,
    remainingDepreciable,
  };
}

export async function saveFixedAsset(
  branchId: string,
  payload: {
    id?: string;
    assetCode?: string;
    assetTag?: string;
    title: string;
    category?: string;
    categoryId?: string | null;
    serialNumber?: string | null;
    brandModel?: string | null;
    locationText?: string | null;
    acquisitionDate: string;
    costAmount?: number;
    acquisitionCost?: number;
    salvageValue?: number;
    usefulLifeMonths: number;
    depreciationMethod?: AccAssetDepreciationMethod;
    depreciationRatePercent?: number | null;
    assetAccountId: string;
    accumulatedDepAccountId: string;
    depExpenseAccountId: string;
    costScope?: AccAssetCostScope;
    departmentId?: string | null;
    costAllocations?: AccAssetCostAllocation[];
    purchaseInvoiceId?: string | null;
    supplierId?: string | null;
    costCenter?: string | null;
    notes?: string | null;
    // Optional atomic GL acquisition voucher on creation
    createAcquisitionVoucher?: boolean;
    periodId?: string;
    acquisitionVoucherDate?: string;
    counterpartyAccountId?: string;
  },
  actor: Stage2Actor
): Promise<{ asset: AccFixedAsset; acquisitionVoucherNo?: string | null }> {
  const title = String(payload.title || '').trim();
  const cost = roundRial(payload.acquisitionCost ?? payload.costAmount ?? 0);
  const salvage = Math.max(0, roundRial(payload.salvageValue || 0));
  const life = Math.max(1, Math.round(Number(payload.usefulLifeMonths || 0)));
  const acqDate = normalizeAccountingJalaliDate(payload.acquisitionDate) || payload.acquisitionDate;

  if (!title) throw new Error('عنوان دارایی ثابت الزامی است.');
  if (!acqDate || !/^\d{4}\/\d{2}\/\d{2}$/.test(acqDate)) {
    throw new Error('تاریخ خرید دارایی ثابت باید به فرمت معتبر شمسی (YYYY/MM/DD) باشد.');
  }
  if (cost <= 0) throw new Error('بهای تمام‌شده دارایی باید بزرگ‌تر از صفر باشد.');
  if (salvage >= cost) throw new Error('ارزش اسقاط باید کمتر از بهای تمام‌شده باشد.');
  if (!payload.assetAccountId || !payload.accumulatedDepAccountId || !payload.depExpenseAccountId) {
    throw new Error('تعیین حساب‌های دارایی، استهلاک انباشته و هزینه استهلاک الزامی است.');
  }

  const categories = await listFixedAssetCategories(branchId);
  const matchedCat = payload.categoryId
    ? categories.find((c) => c.id === payload.categoryId) || null
    : categories.find((c) => c.title === payload.category) || null;

  const existingAll = await listFixedAssets(branchId);
  const existing = payload.id ? existingAll.find((a) => a.id === payload.id) || null : null;

  // Determine assetTag (manual override allowed; auto-generated `<BRANCH>-<GROUP>-<SEQ>` on create)
  const rawTagInput = String(payload.assetTag ?? payload.assetCode ?? '').trim();
  const resolvedTag = rawTagInput
    ? rawTagInput.toUpperCase()
    : existing?.assetTag || existing?.assetCode || (await suggestNextAssetTag(branchId, matchedCat?.id || payload.category));

  // Enforce unique asset_tag per branch (case-insensitive)
  const dupTag = existingAll.find(
    (a) =>
      a.id !== existing?.id &&
      ((a.assetTag && a.assetTag.toUpperCase() === resolvedTag.toUpperCase()) ||
        (a.assetCode && a.assetCode.toUpperCase() === resolvedTag.toUpperCase()))
  );
  if (dupTag) {
    throw new Error(`تگ / شناسه یکتای اموال «${resolvedTag}» قبلاً برای دارایی «${dupTag.title}» در این شعبه ثبت شده است.`);
  }

  const costAllocations = normalizeAssetCostAllocations(payload.costAllocations);
  const primaryScope: AccAssetCostScope =
    costAllocations.length > 0
      ? costAllocations[0].scope
      : payload.costScope === 'shared_production' || payload.costScope === 'administrative'
        ? payload.costScope
        : 'department';
  const primaryDeptId =
    primaryScope === 'department'
      ? (costAllocations.length > 0 ? costAllocations[0].departmentId : payload.departmentId) || null
      : null;

  if (primaryScope === 'department' && costAllocations.length === 0 && !primaryDeptId) {
    throw new Error('وقتی مرکز هزینه «دپارتمان» انتخاب می‌شود، انتخاب دپارتمان الزامی است.');
  }

  const method: AccAssetDepreciationMethod =
    payload.depreciationMethod === 'declining_balance'
      ? 'declining_balance'
      : payload.depreciationMethod === 'straight_line'
        ? 'straight_line'
        : matchedCat?.defaultMethod || 'straight_line';

  const ratePct =
    payload.depreciationRatePercent !== undefined && payload.depreciationRatePercent !== null && String(payload.depreciationRatePercent) !== ''
      ? Math.max(0.01, Math.min(100, Number(payload.depreciationRatePercent)))
      : method === 'declining_balance'
        ? matchedCat?.defaultRatePercent || Math.round((200 / life) * 100) / 100
        : Math.round((1200 / life) * 100) / 100;

  const now = new Date().toISOString();
  const id = existing?.id || uid('fa');
  const accumulated = existing?.accumulatedDepreciation || 0;
  const depreciableBase = cost - salvage;
  if (accumulated > depreciableBase) {
    throw new Error('بهای تمام‌شده منهای ارزش اسقاط نمی‌تواند از استهلاک انباشته ثبت‌شده کمتر باشد.');
  }

  const isPaused = Boolean(existing?.isDepreciationPaused);
  const status: AccAssetStatus =
    existing?.status === 'disposed' || existing?.status === 'scrapped'
      ? existing.status
      : accumulated >= depreciableBase
        ? 'fully_depreciated'
        : isPaused
          ? 'paused'
          : 'active';

  const rec: AccFixedAsset = {
    id,
    branchId,
    assetCode: existing?.assetCode || resolvedTag,
    assetTag: resolvedTag,
    title,
    category: matchedCat?.title || payload.category?.trim() || 'ماشین‌آلات و تجهیزات تولید',
    categoryId: matchedCat?.id || payload.categoryId || null,
    serialNumber: payload.serialNumber?.trim() || null,
    brandModel: payload.brandModel?.trim() || null,
    locationText: payload.locationText?.trim() || null,
    location: payload.locationText?.trim() || null,
    acquisitionDate: acqDate,
    acquisitionCost: cost,
    salvageValue: salvage,
    usefulLifeMonths: life,
    depreciationMethod: method,
    depreciationRatePercent: ratePct,
    accumulatedDepreciation: accumulated,
    assetAccountId: payload.assetAccountId,
    accumulatedDepAccountId: payload.accumulatedDepAccountId,
    depExpenseAccountId: payload.depExpenseAccountId,
    costScope: primaryScope,
    departmentId: primaryDeptId,
    costAllocations,
    costCenter: formatCostCenterKey(primaryScope, primaryDeptId),
    purchaseInvoiceId: payload.purchaseInvoiceId?.trim() || null,
    supplierId: payload.supplierId?.trim() || null,
    acquisitionVoucherId: existing?.acquisitionVoucherId || null,
    isDepreciationPaused: isPaused,
    pauseReason: existing?.pauseReason || null,
    status,
    disposalDate: existing?.disposalDate || null,
    disposalAmount: existing?.disposalAmount ?? null,
    disposalType: existing?.disposalType || null,
    disposalProceedsRial: existing?.disposalProceedsRial ?? null,
    disposalGainLossRial: existing?.disposalGainLossRial ?? null,
    disposalVoucherId: existing?.disposalVoucherId || null,
    disposalNotes: existing?.disposalNotes || null,
    notes: payload.notes?.trim() || null,
    createdBy: existing?.createdBy || actor.name,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };

  const shouldCreateVoucher =
    !existing && Boolean(payload.createAcquisitionVoucher) && Boolean(payload.counterpartyAccountId) && Boolean(payload.periodId);

  if (shouldCreateVoucher && !payload.periodId) {
    throw new Error('برای صدور خودکار سند تحصیل دارایی، شناسه دوره مالی الزامی است.');
  }

  let acquisitionVoucherNo: string | null = null;
  const pool = await getStage2Pool(branchId);

  if (!pool) {
    if (shouldCreateVoucher) {
      const vDate = normalizeAccountingJalaliDate(payload.acquisitionVoucherDate || acqDate) || acqDate;
      const saved = await createOrUpdateJournalVoucher(
        branchId,
        payload.periodId!,
        {
          voucherDate: vDate,
          effectiveDate: vDate,
          voucherType: 'normal',
          description: `سند تحصیل دارایی ثابت ${resolvedTag} — ${title}`,
          sourceSystem: 'erp',
          sourceType: 'fixed_asset_acquisition',
          sourceDocumentId: rec.id,
          sourceKey: `erp::fa_acq::${branchId}::${rec.id}`,
          submitForApproval: true,
          lines: [
            {
              accountId: rec.assetAccountId!,
              costCenter: rec.costCenter,
              description: `تحصیل دارایی ثابت ${resolvedTag} — ${title}`,
              debit: cost,
              credit: 0,
            },
            {
              accountId: payload.counterpartyAccountId!,
              costCenter: rec.costCenter,
              description: `پرداخت / بدهی تحصیل دارایی ${resolvedTag} — ${title}`,
              debit: 0,
              credit: cost,
            },
          ],
        },
        toBridgeMakerUser('fixed_asset_acq')
      );
      const posted = await approveAndPostVoucher(branchId, payload.periodId!, saved.voucher.id, toAuthUser(actor));
      rec.acquisitionVoucherId = posted.id;
      acquisitionVoucherNo = String(posted.voucherNo);
    }

    const idx = localStage2Store.fixedAssets.findIndex((x) => x.id === id);
    if (idx >= 0) localStage2Store.fixedAssets[idx] = rec;
    else localStage2Store.fixedAssets.push(rec);

    if (!existing) {
      await insertAssetEvent(null, {
        branchId,
        assetId: rec.id,
        eventType: 'acquisition',
        eventDate: acqDate,
        amountRial: cost,
        toCostScope: rec.costScope,
        toDeptId: rec.departmentId,
        voucherId: rec.acquisitionVoucherId,
        voucherNo: acquisitionVoucherNo,
        description: acquisitionVoucherNo
          ? `ثبت اولیه و صدور سند تحصیل #${acquisitionVoucherNo}`
          : `ثبت اولیه دارایی با تگ ${resolvedTag}`,
        createdBy: actor.name,
      });
    }
  } else {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      if (shouldCreateVoucher) {
        const vDate = normalizeAccountingJalaliDate(payload.acquisitionVoucherDate || acqDate) || acqDate;
        const saved = await createOrUpdateJournalVoucher(
          branchId,
          payload.periodId!,
          {
            voucherDate: vDate,
            effectiveDate: vDate,
            voucherType: 'normal',
            description: `سند تحصیل دارایی ثابت ${resolvedTag} — ${title}`,
            sourceSystem: 'erp',
            sourceType: 'fixed_asset_acquisition',
            sourceDocumentId: rec.id,
            sourceKey: `erp::fa_acq::${branchId}::${rec.id}`,
            submitForApproval: true,
            lines: [
              {
                accountId: rec.assetAccountId!,
                costCenter: rec.costCenter,
                description: `تحصیل دارایی ثابت ${resolvedTag} — ${title}`,
                debit: cost,
                credit: 0,
              },
              {
                accountId: payload.counterpartyAccountId!,
                costCenter: rec.costCenter,
                description: `پرداخت / بدهی تحصیل دارایی ${resolvedTag} — ${title}`,
                debit: 0,
                credit: cost,
              },
            ],
          },
          toBridgeMakerUser('fixed_asset_acq'),
          { txClient: client }
        );
        const posted = await approveAndPostVoucher(branchId, payload.periodId!, saved.voucher.id, toAuthUser(actor), {
          txClient: client,
        });
        rec.acquisitionVoucherId = posted.id;
        acquisitionVoucherNo = String(posted.voucherNo);
      }

      await client.query(
        `INSERT INTO acc_fixed_assets (
           id, branch_id, asset_code, asset_tag, title, category, category_id,
           serial_number, brand_model, location_text, location,
           acquisition_date, acquisition_cost, salvage_value, useful_life_months,
           depreciation_method, depreciation_rate_percent, accumulated_depreciation,
           asset_account_id, accumulated_dep_account_id, dep_expense_account_id,
           cost_scope, department_id, cost_allocations_json, cost_center,
           purchase_invoice_id, supplier_id, acquisition_voucher_id,
           is_depreciation_paused, pause_reason, status, notes, created_by, created_at, updated_at
         ) VALUES (
           $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,
           $19,$20,$21,$22,$23,$24::jsonb,$25,$26,$27,$28,$29,$30,$31,$32,$33,NOW(),NOW()
         )
         ON CONFLICT (id) DO UPDATE SET
           asset_tag = EXCLUDED.asset_tag,
           title = EXCLUDED.title,
           category = EXCLUDED.category,
           category_id = EXCLUDED.category_id,
           serial_number = EXCLUDED.serial_number,
           brand_model = EXCLUDED.brand_model,
           location_text = EXCLUDED.location_text,
           location = EXCLUDED.location,
           acquisition_date = EXCLUDED.acquisition_date,
           acquisition_cost = EXCLUDED.acquisition_cost,
           salvage_value = EXCLUDED.salvage_value,
           useful_life_months = EXCLUDED.useful_life_months,
           depreciation_method = EXCLUDED.depreciation_method,
           depreciation_rate_percent = EXCLUDED.depreciation_rate_percent,
           asset_account_id = EXCLUDED.asset_account_id,
           accumulated_dep_account_id = EXCLUDED.accumulated_dep_account_id,
           dep_expense_account_id = EXCLUDED.dep_expense_account_id,
           cost_scope = EXCLUDED.cost_scope,
           department_id = EXCLUDED.department_id,
           cost_allocations_json = EXCLUDED.cost_allocations_json,
           cost_center = EXCLUDED.cost_center,
           purchase_invoice_id = EXCLUDED.purchase_invoice_id,
           supplier_id = EXCLUDED.supplier_id,
           status = EXCLUDED.status,
           notes = EXCLUDED.notes,
           updated_at = NOW()`,
        [
          rec.id,
          rec.branchId,
          rec.assetCode,
          rec.assetTag,
          rec.title,
          rec.category,
          rec.categoryId,
          rec.serialNumber,
          rec.brandModel,
          rec.locationText,
          rec.location,
          rec.acquisitionDate,
          rec.acquisitionCost,
          rec.salvageValue,
          rec.usefulLifeMonths,
          rec.depreciationMethod,
          rec.depreciationRatePercent,
          rec.accumulatedDepreciation,
          rec.assetAccountId,
          rec.accumulatedDepAccountId,
          rec.depExpenseAccountId,
          rec.costScope,
          rec.departmentId,
          JSON.stringify(rec.costAllocations || []),
          rec.costCenter,
          rec.purchaseInvoiceId,
          rec.supplierId,
          rec.acquisitionVoucherId,
          rec.isDepreciationPaused,
          rec.pauseReason,
          rec.status,
          rec.notes,
          actor.name,
        ]
      );

      if (!existing) {
        await insertAssetEvent(client, {
          branchId,
          assetId: rec.id,
          eventType: 'acquisition',
          eventDate: acqDate,
          amountRial: cost,
          toCostScope: rec.costScope,
          toDeptId: rec.departmentId,
          voucherId: rec.acquisitionVoucherId,
          voucherNo: acquisitionVoucherNo,
          description: acquisitionVoucherNo
            ? `ثبت اولیه و صدور سند تحصیل #${acquisitionVoucherNo}`
            : `ثبت اولیه دارایی با تگ ${resolvedTag}`,
          createdBy: actor.name,
        });
      }

      await client.query('COMMIT');
    } catch (err: any) {
      await client.query('ROLLBACK').catch(() => undefined);
      if (err?.code === '23505' && String(err?.constraint || '').includes('tag')) {
        throw new Error(`تگ / شناسه یکتای اموال «${resolvedTag}» قبلاً در این شعبه ثبت شده است.`);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  await logAccountingAudit({
    branchId,
    periodId: payload.periodId || null,
    entityType: 'fixed_asset',
    entityId: rec.id,
    action: existing ? 'update_asset' : 'create_asset',
    actor: toAuthUser(actor),
    details: { reason: `دارایی ${rec.assetTag} — ${rec.title}` },
  });

  return { asset: rec, acquisitionVoucherNo };
}

// ---------- Asset Lifecycle Operations ----------

export async function recordAssetImprovement(
  branchId: string,
  assetId: string,
  payload: {
    periodId: string;
    eventDate: string;
    amountRial: number;
    counterpartyAccountId: string;
    newUsefulLifeMonths?: number | null;
    description?: string;
  },
  actor: Stage2Actor
): Promise<{ asset: AccFixedAsset; journalVoucherId: string; journalVoucherNo: string }> {
  const asset = await getFixedAssetById(branchId, assetId);
  if (!asset) throw new Error('دارایی ثابت یافت نشد.');
  if (asset.status === 'disposed' || asset.status === 'scrapped') {
    throw new Error('ثبت اضافات/بهسازی برای دارایی واگذار یا اسقاط‌شده مجاز نیست.');
  }
  const amount = roundRial(payload.amountRial || 0);
  if (amount <= 0) throw new Error('مبلغ اضافات/بهسازی باید بزرگ‌تر از صفر باشد.');
  const eventDate = normalizeAccountingJalaliDate(payload.eventDate);
  if (!eventDate) throw new Error('تاریخ شمسی عملیات الزامی است.');
  if (!payload.periodId) throw new Error('شناسه دوره مالی الزامی است.');
  if (!payload.counterpartyAccountId) throw new Error('انتخاب حساب طرف مقابل (نقد/بانک/حساب پرداختنی) الزامی است.');
  if (!asset.assetAccountId) throw new Error('حساب دارایی ثابت برای این قلم تعریف نشده است.');

  const newCost = asset.acquisitionCost + amount;
  const newLife =
    payload.newUsefulLifeMonths && Number(payload.newUsefulLifeMonths) >= 1
      ? Math.round(Number(payload.newUsefulLifeMonths))
      : asset.usefulLifeMonths || 60;
  const newStatus: AccAssetStatus = asset.isDepreciationPaused ? 'paused' : 'active';
  const desc = String(payload.description || '').trim() || `اضافات و بهسازی دارایی ${asset.assetTag || asset.assetCode} — ${asset.title}`;
  const sourceKey = `erp::fa_imp::${branchId}::${asset.id}::${eventDate}::${amount}::${Date.now()}`;

  const pool = await getStage2Pool(branchId);
  const lines = [
    {
      accountId: asset.assetAccountId,
      costCenter: asset.costCenter,
      description: desc,
      debit: amount,
      credit: 0,
    },
    {
      accountId: payload.counterpartyAccountId,
      costCenter: asset.costCenter,
      description: `بهای اضافات/بهسازی — ${asset.assetTag || asset.assetCode}`,
      debit: 0,
      credit: amount,
    },
  ];

  if (!pool) {
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      payload.periodId,
      {
        voucherDate: eventDate,
        effectiveDate: eventDate,
        voucherType: 'normal',
        description: desc,
        sourceSystem: 'erp',
        sourceType: 'fixed_asset_improvement',
        sourceDocumentId: asset.id,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('fixed_asset_imp')
    );
    const posted = await approveAndPostVoucher(branchId, payload.periodId, saved.voucher.id, toAuthUser(actor));
    const voucherNoStr = String(posted.voucherNo);
    const updated = {
      ...asset,
      acquisitionCost: newCost,
      usefulLifeMonths: newLife,
      status: newStatus,
      updatedAt: new Date().toISOString(),
    };
    const idx = localStage2Store.fixedAssets.findIndex((a) => a.id === asset.id);
    if (idx >= 0) localStage2Store.fixedAssets[idx] = updated;
    await insertAssetEvent(null, {
      branchId,
      assetId: asset.id,
      eventType: 'improvement',
      eventDate,
      amountRial: amount,
      voucherId: posted.id,
      voucherNo: voucherNoStr,
      description: desc,
      createdBy: actor.name,
    });
    return { asset: updated, journalVoucherId: posted.id, journalVoucherNo: voucherNoStr };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      payload.periodId,
      {
        voucherDate: eventDate,
        effectiveDate: eventDate,
        voucherType: 'normal',
        description: desc,
        sourceSystem: 'erp',
        sourceType: 'fixed_asset_improvement',
        sourceDocumentId: asset.id,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('fixed_asset_imp'),
      { txClient: client }
    );
    const posted = await approveAndPostVoucher(branchId, payload.periodId, saved.voucher.id, toAuthUser(actor), {
      txClient: client,
    });
    const voucherNoStr = String(posted.voucherNo);

    const updRes = await client.query(
      `UPDATE acc_fixed_assets
       SET acquisition_cost = $1, useful_life_months = $2, status = $3, updated_at = NOW()
       WHERE id = $4 AND branch_id = $5
       RETURNING ${FIXED_ASSET_SELECT_COLS}`,
      [newCost, newLife, newStatus, asset.id, branchId]
    );
    await insertAssetEvent(client, {
      branchId,
      assetId: asset.id,
      eventType: 'improvement',
      eventDate,
      amountRial: amount,
      voucherId: posted.id,
      voucherNo: voucherNoStr,
      description: desc,
      createdBy: actor.name,
    });
    await client.query('COMMIT');
    return {
      asset: mapFixedAssetRow(updRes.rows[0]),
      journalVoucherId: posted.id,
      journalVoucherNo: voucherNoStr,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function transferFixedAsset(
  branchId: string,
  assetId: string,
  payload: {
    eventDate: string;
    costScope: AccAssetCostScope;
    departmentId?: string | null;
    costAllocations?: AccAssetCostAllocation[];
    locationText?: string | null;
    description?: string;
  },
  actor: Stage2Actor
): Promise<AccFixedAsset> {
  const asset = await getFixedAssetById(branchId, assetId);
  if (!asset) throw new Error('دارایی ثابت یافت نشد.');
  if (asset.status === 'disposed' || asset.status === 'scrapped') {
    throw new Error('انتقال دارایی واگذار یا اسقاط‌شده مجاز نیست.');
  }
  const eventDate = normalizeAccountingJalaliDate(payload.eventDate) || getTodayJalali();
  const costAllocations = normalizeAssetCostAllocations(payload.costAllocations);
  const toScope: AccAssetCostScope =
    costAllocations.length > 0
      ? costAllocations[0].scope
      : payload.costScope === 'shared_production' || payload.costScope === 'administrative'
        ? payload.costScope
        : 'department';
  const toDeptId =
    toScope === 'department'
      ? (costAllocations.length > 0 ? costAllocations[0].departmentId : payload.departmentId) || null
      : null;
  if (toScope === 'department' && costAllocations.length === 0 && !toDeptId) {
    throw new Error('انتخاب دپارتمان مقصد الزامی است.');
  }
  const nextLoc = payload.locationText !== undefined ? payload.locationText?.trim() || null : asset.locationText || null;
  const nextCc = formatCostCenterKey(toScope, toDeptId);
  const desc = String(payload.description || '').trim() || `انتقال مرکز هزینه / محل استقرار دارایی ${asset.assetTag || asset.assetCode}`;

  const pool = await getStage2Pool(branchId);
  let updated: AccFixedAsset;
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updRes = await client.query(
        `UPDATE acc_fixed_assets
         SET cost_scope = $1, department_id = $2, cost_allocations_json = $3::jsonb,
             cost_center = $4, location_text = $5, location = $5, updated_at = NOW()
         WHERE id = $6 AND branch_id = $7
         RETURNING ${FIXED_ASSET_SELECT_COLS}`,
        [toScope, toDeptId, JSON.stringify(costAllocations), nextCc, nextLoc, asset.id, branchId]
      );
      await insertAssetEvent(client, {
        branchId,
        assetId: asset.id,
        eventType: 'transfer',
        eventDate,
        amountRial: 0,
        fromCostScope: asset.costScope,
        toCostScope: toScope,
        fromDeptId: asset.departmentId || null,
        toDeptId,
        description: desc,
        createdBy: actor.name,
      });
      await client.query('COMMIT');
      updated = mapFixedAssetRow(updRes.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } else {
    updated = {
      ...asset,
      costScope: toScope,
      departmentId: toDeptId,
      costAllocations,
      costCenter: nextCc,
      locationText: nextLoc,
      location: nextLoc,
      updatedAt: new Date().toISOString(),
    };
    const idx = localStage2Store.fixedAssets.findIndex((a) => a.id === asset.id);
    if (idx >= 0) localStage2Store.fixedAssets[idx] = updated;
    await insertAssetEvent(null, {
      branchId,
      assetId: asset.id,
      eventType: 'transfer',
      eventDate,
      amountRial: 0,
      fromCostScope: asset.costScope,
      toCostScope: toScope,
      fromDeptId: asset.departmentId || null,
      toDeptId,
      description: desc,
      createdBy: actor.name,
    });
  }

  await logAccountingAudit({
    branchId,
    entityType: 'fixed_asset',
    entityId: asset.id,
    action: 'transfer_asset',
    actor: toAuthUser(actor),
    details: { reason: desc, fromScope: asset.costScope, toScope, toDeptId },
  });
  return updated;
}

export async function toggleFixedAssetPause(
  branchId: string,
  assetId: string,
  payload: {
    paused: boolean;
    reason?: string;
    eventDate?: string;
  },
  actor: Stage2Actor
): Promise<AccFixedAsset> {
  const asset = await getFixedAssetById(branchId, assetId);
  if (!asset) throw new Error('دارایی ثابت یافت نشد.');
  if (asset.status === 'disposed' || asset.status === 'scrapped') {
    throw new Error('تغییر وضعیت توقف برای دارایی واگذار یا اسقاط‌شده مجاز نیست.');
  }
  const eventDate = normalizeAccountingJalaliDate(payload.eventDate || getTodayJalali()) || getTodayJalali();
  const paused = Boolean(payload.paused);
  const reason = paused ? String(payload.reason || '').trim() || 'توقف موقت بهره‌برداری' : null;
  const depreciableBase = Math.max(0, asset.acquisitionCost - asset.salvageValue);
  const nextStatus: AccAssetStatus = paused
    ? 'paused'
    : asset.accumulatedDepreciation >= depreciableBase
      ? 'fully_depreciated'
      : 'active';
  const desc = paused
    ? `توقف استهلاک: ${reason}`
    : `ازسرگیری استهلاک${payload.reason ? `: ${payload.reason.trim()}` : ''}`;

  const pool = await getStage2Pool(branchId);
  let updated: AccFixedAsset;
  if (pool) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const updRes = await client.query(
        `UPDATE acc_fixed_assets
         SET is_depreciation_paused = $1, pause_reason = $2, status = $3, updated_at = NOW()
         WHERE id = $4 AND branch_id = $5
         RETURNING ${FIXED_ASSET_SELECT_COLS}`,
        [paused, reason, nextStatus, asset.id, branchId]
      );
      await insertAssetEvent(client, {
        branchId,
        assetId: asset.id,
        eventType: paused ? 'pause' : 'resume',
        eventDate,
        amountRial: 0,
        description: desc,
        createdBy: actor.name,
      });
      await client.query('COMMIT');
      updated = mapFixedAssetRow(updRes.rows[0]);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  } else {
    updated = {
      ...asset,
      isDepreciationPaused: paused,
      pauseReason: reason,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };
    const idx = localStage2Store.fixedAssets.findIndex((a) => a.id === asset.id);
    if (idx >= 0) localStage2Store.fixedAssets[idx] = updated;
    await insertAssetEvent(null, {
      branchId,
      assetId: asset.id,
      eventType: paused ? 'pause' : 'resume',
      eventDate,
      amountRial: 0,
      description: desc,
      createdBy: actor.name,
    });
  }
  return updated;
}

export async function disposeFixedAsset(
  branchId: string,
  assetId: string,
  payload: {
    periodId: string;
    disposalDate: string;
    disposalType: AccAssetDisposalType;
    proceedsRial?: number;
    proceedsAccountId?: string | null;
    gainAccountId?: string | null;
    lossAccountId?: string | null;
    disposalNotes?: string | null;
  },
  actor: Stage2Actor
): Promise<{
  asset: AccFixedAsset;
  journalVoucherId: string;
  journalVoucherNo: string;
  netBookValue: number;
  gainLossRial: number;
}> {
  const asset = await getFixedAssetById(branchId, assetId);
  if (!asset) throw new Error('دارایی ثابت یافت نشد.');
  if (asset.status === 'disposed' || asset.status === 'scrapped') {
    throw new Error('این دارایی قبلاً واگذار یا اسقاط شده است.');
  }
  const disposalDate = normalizeAccountingJalaliDate(payload.disposalDate);
  if (!disposalDate) throw new Error('تاریخ شمسی واگذاری / اسقاط الزامی است.');
  if (!payload.periodId) throw new Error('شناسه دوره مالی الزامی است.');
  const disposalType: AccAssetDisposalType =
    payload.disposalType === 'scrap' || payload.disposalType === 'loss' ? payload.disposalType : 'sale';
  const proceeds = Math.max(0, roundRial(payload.proceedsRial || 0));
  const cost = roundRial(asset.acquisitionCost);
  const accum = Math.min(cost, Math.max(0, roundRial(asset.accumulatedDepreciation)));
  const netBookValue = Math.max(0, cost - accum);
  const gainLoss = proceeds - netBookValue;

  if (!asset.assetAccountId) throw new Error('حساب دارایی ثابت تعریف نشده است.');
  if (accum > 0 && !asset.accumulatedDepAccountId) {
    throw new Error('حساب استهلاک انباشته برای حذف مانده تعریف نشده است.');
  }
  if (proceeds > 0 && !payload.proceedsAccountId) {
    throw new Error('برای ثبت مبلغ فروش، انتخاب حساب دریافت (نقد/بانک/حساب دریافتنی) الزامی است.');
  }
  if (gainLoss > 0 && !payload.gainAccountId) {
    throw new Error('برای ثبت سود واگذاری، انتخاب حساب سود فروش دارایی ثابت الزامی است.');
  }
  if (gainLoss < 0 && !payload.lossAccountId) {
    throw new Error('برای ثبت زیان واگذاری/اسقاط، انتخاب حساب زیان فروش/اسقاط دارایی ثابت الزامی است.');
  }

  const label = disposalType === 'scrap' ? 'اسقاط' : disposalType === 'loss' ? 'حذف/مفقودی' : 'واگذاری/فروش';
  const desc = `${label} دارایی ثابت ${asset.assetTag || asset.assetCode} — ${asset.title}${
    payload.disposalNotes ? ` (${payload.disposalNotes.trim()})` : ''
  }`;

  const lines: Array<{ accountId: string; costCenter?: string | null; description: string; debit: number; credit: number }> = [];
  if (accum > 0) {
    lines.push({
      accountId: asset.accumulatedDepAccountId!,
      costCenter: asset.costCenter,
      description: `بستن استهلاک انباشته — ${asset.assetTag || asset.assetCode}`,
      debit: accum,
      credit: 0,
    });
  }
  if (proceeds > 0) {
    lines.push({
      accountId: payload.proceedsAccountId!,
      costCenter: asset.costCenter,
      description: `دریافتی حاصل از ${label} — ${asset.assetTag || asset.assetCode}`,
      debit: proceeds,
      credit: 0,
    });
  }
  if (gainLoss < 0) {
    lines.push({
      accountId: payload.lossAccountId!,
      costCenter: asset.costCenter,
      description: `زیان ${label} دارایی — ${asset.assetTag || asset.assetCode}`,
      debit: Math.abs(gainLoss),
      credit: 0,
    });
  }
  lines.push({
    accountId: asset.assetAccountId,
    costCenter: asset.costCenter,
    description: `خروج بهای تمام‌شده دارایی — ${asset.assetTag || asset.assetCode}`,
    debit: 0,
    credit: cost,
  });
  if (gainLoss > 0) {
    lines.push({
      accountId: payload.gainAccountId!,
      costCenter: asset.costCenter,
      description: `سود ${label} دارایی — ${asset.assetTag || asset.assetCode}`,
      debit: 0,
      credit: gainLoss,
    });
  }

  const totalDr = lines.reduce((s, l) => s + l.debit, 0);
  const totalCr = lines.reduce((s, l) => s + l.credit, 0);
  if (totalDr !== totalCr) {
    throw new Error(`سند واگذاری تراز نیست (بدهکار: ${totalDr} | بستانکار: ${totalCr}).`);
  }

  const nextStatus: AccAssetStatus = disposalType === 'scrap' ? 'scrapped' : 'disposed';
  const sourceKey = `erp::fa_disp::${branchId}::${asset.id}`;
  const pool = await getStage2Pool(branchId);

  if (!pool) {
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      payload.periodId,
      {
        voucherDate: disposalDate,
        effectiveDate: disposalDate,
        voucherType: 'normal',
        description: desc,
        sourceSystem: 'erp',
        sourceType: 'fixed_asset_disposal',
        sourceDocumentId: asset.id,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('fixed_asset_disp')
    );
    const posted = await approveAndPostVoucher(branchId, payload.periodId, saved.voucher.id, toAuthUser(actor));
    const voucherNoStr = String(posted.voucherNo);
    const updated: AccFixedAsset = {
      ...asset,
      status: nextStatus,
      isDepreciationPaused: false,
      disposalDate,
      disposalAmount: proceeds,
      disposalType,
      disposalProceedsRial: proceeds,
      disposalGainLossRial: gainLoss,
      disposalVoucherId: posted.id,
      disposalNotes: payload.disposalNotes?.trim() || null,
      updatedAt: new Date().toISOString(),
    };
    const idx = localStage2Store.fixedAssets.findIndex((a) => a.id === asset.id);
    if (idx >= 0) localStage2Store.fixedAssets[idx] = updated;
    await insertAssetEvent(null, {
      branchId,
      assetId: asset.id,
      eventType: disposalType === 'scrap' ? 'scrap' : 'disposal',
      eventDate: disposalDate,
      amountRial: proceeds,
      voucherId: posted.id,
      voucherNo: voucherNoStr,
      description: `${desc} | سود/زیان: ${gainLoss}`,
      createdBy: actor.name,
    });
    return { asset: updated, journalVoucherId: posted.id, journalVoucherNo: voucherNoStr, netBookValue, gainLossRial: gainLoss };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      payload.periodId,
      {
        voucherDate: disposalDate,
        effectiveDate: disposalDate,
        voucherType: 'normal',
        description: desc,
        sourceSystem: 'erp',
        sourceType: 'fixed_asset_disposal',
        sourceDocumentId: asset.id,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('fixed_asset_disp'),
      { txClient: client }
    );
    const posted = await approveAndPostVoucher(branchId, payload.periodId, saved.voucher.id, toAuthUser(actor), {
      txClient: client,
    });
    const voucherNoStr = String(posted.voucherNo);

    const updRes = await client.query(
      `UPDATE acc_fixed_assets
       SET status = $1, is_depreciation_paused = FALSE,
           disposal_date = $2, disposal_amount = $3, disposal_type = $4,
           disposal_proceeds_rial = $3, disposal_gain_loss_rial = $5,
           disposal_voucher_id = $6, disposal_notes = $7, updated_at = NOW()
       WHERE id = $8 AND branch_id = $9
       RETURNING ${FIXED_ASSET_SELECT_COLS}`,
      [
        nextStatus,
        disposalDate,
        proceeds,
        disposalType,
        gainLoss,
        posted.id,
        payload.disposalNotes?.trim() || null,
        asset.id,
        branchId,
      ]
    );
    await insertAssetEvent(client, {
      branchId,
      assetId: asset.id,
      eventType: disposalType === 'scrap' ? 'scrap' : 'disposal',
      eventDate: disposalDate,
      amountRial: proceeds,
      voucherId: posted.id,
      voucherNo: voucherNoStr,
      description: `${desc} | سود/زیان: ${gainLoss}`,
      createdBy: actor.name,
    });
    await client.query('COMMIT');
    return {
      asset: mapFixedAssetRow(updRes.rows[0]),
      journalVoucherId: posted.id,
      journalVoucherNo: voucherNoStr,
      netBookValue,
      gainLossRial: gainLoss,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// ---------- Depreciation Engine (Single Unified Schedule, From acquisition_date) ----------

function mapDepreciationRunRow(r: any): AccDepreciationRun {
  return {
    id: r.id,
    branchId: r.branch_id,
    periodId: r.period_id,
    assetId: r.asset_id,
    assetCode: r.asset_code,
    assetTitle: r.asset_title,
    jalaliYear: Number(r.jalali_year || 0),
    jalaliMonth: Number(r.jalali_month),
    depreciationAmount: Number(r.depreciation_amount),
    costAllocations: parseJsonArray<AccAssetCostAllocation>(r.cost_allocations_json),
    journalVoucherId: r.journal_voucher_id,
    journalVoucherNo: r.journal_voucher_no,
    postedBy: r.posted_by,
    postedAt: new Date(r.posted_at).toISOString(),
  };
}

export async function listDepreciationRuns(branchId: string, periodId: string): Promise<AccDepreciationRun[]> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, asset_id, asset_code, asset_title, jalali_year, jalali_month,
              depreciation_amount, cost_allocations_json, journal_voucher_id, journal_voucher_no, posted_by, posted_at
       FROM acc_depreciation_runs
       WHERE branch_id = $1 AND period_id = $2
       ORDER BY jalali_year DESC, jalali_month DESC, asset_code ASC`,
      [branchId, periodId]
    );
    return res.rows.map(mapDepreciationRunRow);
  }

  return localStage2Store.depreciationRuns
    .filter((r) => r.branchId === branchId && r.periodId === periodId)
    .sort((a, b) => (b.jalaliYear || 0) - (a.jalaliYear || 0) || b.jalaliMonth - a.jalaliMonth);
}

export async function previewMonthlyDepreciation(
  branchId: string,
  periodId: string,
  jalaliMonth: number,
  explicitYear?: number
): Promise<
  Array<{
    assetId: string;
    assetCode: string;
    assetTag: string;
    assetTitle: string;
    depreciationMethod: AccFixedAsset['depreciationMethod'];
    acquisitionDate: string;
    remainingDepreciable: number;
    monthlyAmount: number;
    alreadyPosted: boolean;
    eligible: boolean;
    skipReason?: string;
    depExpenseAccountId: string;
    accumulatedDepAccountId: string;
    costScope: AccAssetCostScope;
    departmentId: string | null;
    costCenter: string | null;
    allocations: ReturnType<typeof allocateRialByCostAllocations>;
  }>
> {
  const month = Math.min(12, Math.max(1, Math.round(Number(jalaliMonth || 1))));
  const year = resolveJalaliYear(periodId, undefined, explicitYear);
  const [assets, runs] = await Promise.all([
    listFixedAssets(branchId),
    listDepreciationRuns(branchId, periodId),
  ]);
  const postedAssetIds = new Set(
    runs
      .filter((r) => r.jalaliMonth === month && (!r.jalaliYear || r.jalaliYear === year))
      .map((r) => r.assetId)
  );

  return assets
    .filter((a) => a.status !== 'disposed' && a.status !== 'scrapped')
    .map((a) => {
      const depreciableBase = Math.max(0, a.acquisitionCost - a.salvageValue);
      const remaining = Math.max(0, depreciableBase - a.accumulatedDepreciation);
      const calc = computeAssetMonthlyDepreciation(a, year, month);
      const alreadyPosted = postedAssetIds.has(a.id);
      const allocations = allocateRialByCostAllocations(
        calc.monthlyAmount,
        a.costScope,
        a.departmentId,
        a.costAllocations
      );
      return {
        assetId: a.id,
        assetCode: a.assetCode,
        assetTag: a.assetTag || a.assetCode,
        assetTitle: a.title,
        depreciationMethod: a.depreciationMethod,
        acquisitionDate: a.acquisitionDate,
        remainingDepreciable: remaining,
        monthlyAmount: calc.monthlyAmount,
        alreadyPosted,
        eligible: !alreadyPosted && calc.eligible,
        skipReason: alreadyPosted ? 'قبلاً ثبت شده' : calc.skipReason,
        depExpenseAccountId: a.depExpenseAccountId || '',
        accumulatedDepAccountId: a.accumulatedDepAccountId || '',
        costScope: a.costScope,
        departmentId: a.departmentId || null,
        costCenter: a.costCenter || null,
        allocations,
      };
    });
}

export async function postMonthlyDepreciation(
  branchId: string,
  periodId: string,
  jalaliMonth: number,
  voucherDate: string,
  actor: Stage2Actor,
  explicitYear?: number
): Promise<{ postedAssets: number; totalAmount: number; journalVoucherId: string; journalVoucherNo: string }> {
  const rawMonth = Number(jalaliMonth);
  if (!Number.isInteger(rawMonth) || rawMonth < 1 || rawMonth > 12) {
    throw new Error('ماه شمسی برای ثبت استهلاک باید عددی صحیح بین ۱ تا ۱۲ باشد.');
  }
  const month = rawMonth;
  const normalizedDate = normalizeAccountingJalaliDate(voucherDate) || voucherDate;
  const dateMatch = String(normalizedDate).match(/^(\d{4})\/(\d{2})\/(\d{2})$/);
  if (!dateMatch) {
    throw new Error('تاریخ سند استهلاک باید به فرمت معتبر شمسی (YYYY/MM/DD) باشد.');
  }
  const voucherYear = Number(dateMatch[1]);
  const voucherMonth = Number(dateMatch[2]);
  if (voucherMonth !== month) {
    throw new Error(`ماه تاریخ سند (${voucherMonth}) با ماه انتخابی استهلاک (${month}) مطابقت ندارد.`);
  }
  const year = resolveJalaliYear(periodId, normalizedDate, explicitYear || voucherYear);

  const preview = await previewMonthlyDepreciation(branchId, periodId, month, year);
  const eligible = preview.filter((p) => p.eligible && !p.alreadyPosted && p.monthlyAmount > 0);
  if (eligible.length === 0) {
    throw new Error(`برای ماه ${month} سال ${year} دارایی قابل استهلاک ثبت‌نشده‌ای وجود ندارد.`);
  }

  // Group GL debit lines by (depExpenseAccountId, costCenter) and credit lines by accumulatedDepAccountId
  const debitGroups = new Map<string, { accountId: string; costCenter: string; amount: number; labels: string[] }>();
  const creditGroups = new Map<string, { accountId: string; amount: number; labels: string[] }>();
  let totalAmount = 0;

  for (const item of eligible) {
    if (!item.depExpenseAccountId || !item.accumulatedDepAccountId) {
      throw new Error(`حساب‌های استهلاک برای دارایی «${item.assetTag} — ${item.assetTitle}» کامل نیست.`);
    }
    totalAmount += item.monthlyAmount;
    for (const slice of item.allocations) {
      if (slice.amountRial <= 0) continue;
      const dKey = `${item.depExpenseAccountId}::${slice.costCenter}`;
      const prev = debitGroups.get(dKey);
      const label = `${item.assetTag}`;
      if (prev) {
        prev.amount += slice.amountRial;
        if (!prev.labels.includes(label)) prev.labels.push(label);
      } else {
        debitGroups.set(dKey, {
          accountId: item.depExpenseAccountId,
          costCenter: slice.costCenter,
          amount: slice.amountRial,
          labels: [label],
        });
      }
    }
    const cPrev = creditGroups.get(item.accumulatedDepAccountId);
    if (cPrev) {
      cPrev.amount += item.monthlyAmount;
      cPrev.labels.push(item.assetTag);
    } else {
      creditGroups.set(item.accumulatedDepAccountId, {
        accountId: item.accumulatedDepAccountId,
        amount: item.monthlyAmount,
        labels: [item.assetTag],
      });
    }
  }

  const scopeTitle = (cc: string) => {
    if (cc === 'shared_production') return 'تولیدی مشترک';
    if (cc === 'administrative') return 'بخش اداری';
    return cc;
  };

  const lines: Array<{ accountId: string; costCenter?: string | null; description: string; debit: number; credit: number }> = [];
  for (const g of debitGroups.values()) {
    lines.push({
      accountId: g.accountId,
      costCenter: g.costCenter,
      description: `هزینه استهلاک ${year}/${String(month).padStart(2, '0')} (${scopeTitle(g.costCenter)}) — ${g.labels.slice(0, 4).join('، ')}${g.labels.length > 4 ? ` (+${g.labels.length - 4})` : ''}`,
      debit: g.amount,
      credit: 0,
    });
  }
  for (const g of creditGroups.values()) {
    lines.push({
      accountId: g.accountId,
      costCenter: null,
      description: `استهلاک انباشته ${year}/${String(month).padStart(2, '0')} — ${g.labels.slice(0, 4).join('، ')}${g.labels.length > 4 ? ` (+${g.labels.length - 4})` : ''}`,
      debit: 0,
      credit: g.amount,
    });
  }

  const sourceKey = `erp::depreciation::${branchId}::${periodId}::y${year}m${month}::${eligible.map((e) => e.assetId).sort().join(',')}`;
  const pool = await getStage2Pool(branchId);
  const now = new Date().toISOString();

  if (!pool) {
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: normalizedDate,
        effectiveDate: normalizedDate,
        voucherType: 'depreciation',
        description: `سند استهلاک ${year}/${String(month).padStart(2, '0')} (${eligible.length} قلم دارایی ثابت)`,
        sourceSystem: 'erp',
        sourceType: 'depreciation_run',
        sourceDocumentId: `${year}-m${month}`,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('depreciation')
    );
    const posted = await approveAndPostVoucher(branchId, periodId, saved.voucher.id, toAuthUser(actor));
    const voucherNoStr = String(posted.voucherNo);
    for (const item of eligible) {
      const allocSnapshot: AccAssetCostAllocation[] = item.allocations.map((s) => ({
        scope: s.scope,
        departmentId: s.departmentId,
        departmentName: s.departmentName,
        percent: s.percent,
      }));
      localStage2Store.depreciationRuns.push({
        id: uid('deprun'),
        branchId,
        periodId,
        assetId: item.assetId,
        assetCode: item.assetTag,
        assetTitle: item.assetTitle,
        jalaliYear: year,
        jalaliMonth: month,
        depreciationAmount: item.monthlyAmount,
        costAllocations: allocSnapshot,
        journalVoucherId: posted.id,
        journalVoucherNo: voucherNoStr,
        postedBy: actor.name,
        postedAt: now,
      });
      const asset = localStage2Store.fixedAssets.find((a) => a.id === item.assetId);
      if (asset) {
        asset.accumulatedDepreciation += item.monthlyAmount;
        if (asset.accumulatedDepreciation >= asset.acquisitionCost - asset.salvageValue) {
          asset.status = 'fully_depreciated';
        }
        asset.updatedAt = now;
      }
      await insertAssetEvent(null, {
        branchId,
        assetId: item.assetId,
        eventType: 'depreciation',
        eventDate: normalizedDate,
        amountRial: item.monthlyAmount,
        toCostScope: item.costScope,
        toDeptId: item.departmentId,
        voucherId: posted.id,
        voucherNo: voucherNoStr,
        description: `ثبت استهلاک ماه ${month} سال ${year}`,
        createdBy: actor.name,
      });
    }
    return { postedAssets: eligible.length, totalAmount, journalVoucherId: posted.id, journalVoucherNo: voucherNoStr };
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saved = await createOrUpdateJournalVoucher(
      branchId,
      periodId,
      {
        voucherDate: normalizedDate,
        effectiveDate: normalizedDate,
        voucherType: 'depreciation',
        description: `سند استهلاک ${year}/${String(month).padStart(2, '0')} (${eligible.length} قلم دارایی ثابت)`,
        sourceSystem: 'erp',
        sourceType: 'depreciation_run',
        sourceDocumentId: `${year}-m${month}`,
        sourceKey,
        submitForApproval: true,
        lines,
      },
      toBridgeMakerUser('depreciation'),
      { txClient: client }
    );
    const posted = await approveAndPostVoucher(branchId, periodId, saved.voucher.id, toAuthUser(actor), {
      txClient: client,
    });
    const voucherNoStr = String(posted.voucherNo);

    for (const item of eligible) {
      const allocSnapshot: AccAssetCostAllocation[] = item.allocations.map((s) => ({
        scope: s.scope,
        departmentId: s.departmentId,
        departmentName: s.departmentName,
        percent: s.percent,
      }));
      await client.query(
        `INSERT INTO acc_depreciation_runs (
           id, branch_id, period_id, asset_id, asset_code, asset_title, jalali_year, jalali_month,
           depreciation_amount, cost_allocations_json, journal_voucher_id, journal_voucher_no, posted_by, posted_at
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14)`,
        [
          uid('deprun'),
          branchId,
          periodId,
          item.assetId,
          item.assetTag,
          item.assetTitle,
          year,
          month,
          item.monthlyAmount,
          JSON.stringify(allocSnapshot),
          posted.id,
          voucherNoStr,
          actor.name,
          now,
        ]
      );
      const upd = await client.query(
        `UPDATE acc_fixed_assets
         SET accumulated_depreciation = accumulated_depreciation + $1,
             status = CASE WHEN (accumulated_depreciation + $1) >= (acquisition_cost - salvage_value) THEN 'fully_depreciated' ELSE status END,
             updated_at = NOW()
         WHERE id = $2 AND branch_id = $3 AND (accumulated_depreciation + $1) <= (acquisition_cost - salvage_value)`,
        [item.monthlyAmount, item.assetId, branchId]
      );
      if ((upd.rowCount || 0) === 0) {
        throw new Error(`استهلاک تجمعی دارایی «${item.assetTag}» از ارزش استهلاک‌پذیر آن فراتر رفت.`);
      }
      await insertAssetEvent(client, {
        branchId,
        assetId: item.assetId,
        eventType: 'depreciation',
        eventDate: normalizedDate,
        amountRial: item.monthlyAmount,
        toCostScope: item.costScope,
        toDeptId: item.departmentId,
        voucherId: posted.id,
        voucherNo: voucherNoStr,
        description: `ثبت استهلاک ماه ${month} سال ${year}`,
        createdBy: actor.name,
      });
    }

    await client.query('COMMIT');
    return { postedAssets: eligible.length, totalAmount, journalVoucherId: posted.id, journalVoucherNo: voucherNoStr };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

export async function getAnnualDepreciationSchedule(
  branchId: string,
  periodId: string,
  explicitYear?: number
) {
  const year = resolveJalaliYear(periodId, undefined, explicitYear);
  const [assets, pool] = await Promise.all([
    listFixedAssets(branchId),
    getStage2Pool(branchId),
  ]);
  let runs: AccDepreciationRun[] = [];
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, asset_id, asset_code, asset_title, jalali_year, jalali_month,
              depreciation_amount, cost_allocations_json, journal_voucher_id, journal_voucher_no, posted_by, posted_at
       FROM acc_depreciation_runs
       WHERE branch_id = $1 AND (jalali_year = $2 OR (jalali_year = 0 AND period_id = $3))`,
      [branchId, year, periodId]
    );
    runs = res.rows.map(mapDepreciationRunRow);
  } else {
    runs = localStage2Store.depreciationRuns.filter(
      (r) => r.branchId === branchId && (r.jalaliYear === year || (!r.jalaliYear && r.periodId === periodId))
    );
  }

  const runMap = new Map<string, AccDepreciationRun>();
  for (const r of runs) {
    runMap.set(`${r.assetId}:${r.jalaliMonth}`, r);
  }

  const rows = assets
    .filter((a) => a.status !== 'disposed' && a.status !== 'scrapped')
    .map((a) => {
      let runningAccum = a.accumulatedDepreciation;
      // Compute projected starting accumulated by subtracting posted runs of THIS year if we want exact replay
      const months: Array<{ month: number; amount: number; isActual: boolean; voucherNo?: string | null }> = [];
      let annualTotal = 0;
      for (let m = 1; m <= 12; m++) {
        const actual = runMap.get(`${a.id}:${m}`);
        if (actual) {
          months.push({
            month: m,
            amount: actual.depreciationAmount,
            isActual: true,
            voucherNo: actual.journalVoucherNo,
          });
          annualTotal += actual.depreciationAmount;
        } else {
          const calc = computeAssetMonthlyDepreciation(a, year, m, runningAccum);
          months.push({ month: m, amount: calc.monthlyAmount, isActual: false });
          annualTotal += calc.monthlyAmount;
          runningAccum += calc.monthlyAmount;
        }
      }
      return {
        assetId: a.id,
        assetTag: a.assetTag || a.assetCode,
        title: a.title,
        category: a.category,
        depreciationMethod: a.depreciationMethod,
        acquisitionDate: a.acquisitionDate,
        costScope: a.costScope,
        departmentId: a.departmentId || null,
        acquisitionCost: a.acquisitionCost,
        accumulatedDepreciation: a.accumulatedDepreciation,
        netBookValue: Math.max(0, a.acquisitionCost - a.accumulatedDepreciation),
        months,
        annualTotal,
      };
    });

  const monthlyTotals = Array.from({ length: 12 }, (_, idx) =>
    rows.reduce((s, r) => s + (r.months[idx]?.amount || 0), 0)
  );
  return {
    year,
    rows,
    monthlyTotals,
    grandTotal: monthlyTotals.reduce((s, n) => s + n, 0),
  };
}

export async function getFixedAssetsRegisterReport(
  branchId: string,
  periodId: string,
  explicitYear?: number
) {
  const year = resolveJalaliYear(periodId, undefined, explicitYear);
  const [assets, runs] = await Promise.all([
    listFixedAssets(branchId),
    listDepreciationRuns(branchId, periodId),
  ]);

  const activeAssets = assets.filter((a) => a.status !== 'disposed' && a.status !== 'scrapped');
  const totalAcquisitionCost = activeAssets.reduce((s, a) => s + a.acquisitionCost, 0);
  const totalAccumulatedDepreciation = activeAssets.reduce((s, a) => s + a.accumulatedDepreciation, 0);
  const totalNetBookValue = Math.max(0, totalAcquisitionCost - totalAccumulatedDepreciation);

  // Aggregate depreciation by cost center (department / shared_production / administrative)
  const summaryMap = new Map<
    string,
    {
      costCenter: string;
      scope: AccAssetCostScope;
      departmentId: string | null;
      assetCount: number;
      acquisitionCost: number;
      accumulatedDepreciation: number;
      netBookValue: number;
      postedPeriodDepreciation: number;
      projectedMonthlyDepreciation: number;
    }
  >();

  const ensureSummary = (scope: AccAssetCostScope, departmentId: string | null) => {
    const cc = formatCostCenterKey(scope, departmentId);
    let rec = summaryMap.get(cc);
    if (!rec) {
      rec = {
        costCenter: cc,
        scope,
        departmentId,
        assetCount: 0,
        acquisitionCost: 0,
        accumulatedDepreciation: 0,
        netBookValue: 0,
        postedPeriodDepreciation: 0,
        projectedMonthlyDepreciation: 0,
      };
      summaryMap.set(cc, rec);
    }
    return rec;
  };

  const todayMonth = Number((getTodayJalali().match(/^\d{4}\/(\d{2})\//) || [])[1] || 1);
  for (const a of activeAssets) {
    const costSplits = allocateRialByCostAllocations(a.acquisitionCost, a.costScope, a.departmentId, a.costAllocations);
    const accumSplits = allocateRialByCostAllocations(a.accumulatedDepreciation, a.costScope, a.departmentId, a.costAllocations);
    const calc = computeAssetMonthlyDepreciation(a, year, todayMonth);
    const depSplits = allocateRialByCostAllocations(calc.monthlyAmount, a.costScope, a.departmentId, a.costAllocations);

    for (let i = 0; i < costSplits.length; i++) {
      const s = ensureSummary(costSplits[i].scope, costSplits[i].departmentId);
      s.assetCount += 1;
      s.acquisitionCost += costSplits[i].amountRial;
      s.accumulatedDepreciation += accumSplits[i]?.amountRial || 0;
      s.netBookValue += Math.max(0, costSplits[i].amountRial - (accumSplits[i]?.amountRial || 0));
      s.projectedMonthlyDepreciation += depSplits[i]?.amountRial || 0;
    }
  }

  const assetById = new Map(assets.map((a) => [a.id, a]));
  for (const r of runs) {
    const asset = assetById.get(r.assetId);
    const splits = allocateRialByCostAllocations(
      r.depreciationAmount,
      asset?.costScope || 'department',
      asset?.departmentId || null,
      (r.costAllocations && r.costAllocations.length > 0 ? r.costAllocations : asset?.costAllocations) || null
    );
    for (const sp of splits) {
      const s = ensureSummary(sp.scope, sp.departmentId);
      s.postedPeriodDepreciation += sp.amountRial;
    }
  }

  return {
    year,
    kpis: {
      totalAssets: assets.length,
      activeAssets: activeAssets.length,
      totalAcquisitionCost,
      totalAccumulatedDepreciation,
      totalNetBookValue,
      periodPostedDepreciation: runs.reduce((s, r) => s + r.depreciationAmount, 0),
    },
    assets: assets.map((a) => ({
      ...a,
      depreciableBase: Math.max(0, a.acquisitionCost - a.salvageValue),
      netBookValue: Math.max(0, a.acquisitionCost - a.accumulatedDepreciation),
      remainingDepreciable: Math.max(0, a.acquisitionCost - a.salvageValue - a.accumulatedDepreciation),
    })),
    costAllocationSummary: Array.from(summaryMap.values()).sort((a, b) => b.projectedMonthlyDepreciation - a.projectedMonthlyDepreciation),
  };
}

export async function getTaxSettings(branchId: string, periodId: string): Promise<AccTaxSettings> {
  const pool = await getStage2Pool(branchId);
  if (pool) {
    const res = await pool.query(
      `SELECT id, branch_id, period_id, is_approved, vat_rate_percent, valid_from_date, valid_to_date,
              vat_input_account_id, vat_output_account_id, vat_non_creditable_account_id,
              withholding_tax_account_id, payroll_tax_account_id,
              employer_insurance_expense_account_id, employer_insurance_payable_account_id,
              worker_insurance_payable_account_id, other_deductions_payable_account_id,
              notes, approved_by, approved_at, updated_at
       FROM acc_tax_settings
       WHERE branch_id = $1 AND period_id = $2`,
      [branchId, periodId]
    );
    if (res.rows[0]) {
      const r = res.rows[0];
      return {
        id: r.id,
        branchId: r.branch_id,
        periodId: r.period_id,
        isApproved: Boolean(r.is_approved),
        vatRatePercent: r.vat_rate_percent != null ? Number(r.vat_rate_percent) : null,
        validFromDate: r.valid_from_date || null,
        validToDate: r.valid_to_date || null,
        vatInputAccountId: r.vat_input_account_id || null,
        vatOutputAccountId: r.vat_output_account_id || null,
        vatNonCreditableAccountId: r.vat_non_creditable_account_id || null,
        withholdingTaxAccountId: r.withholding_tax_account_id || null,
        payrollTaxAccountId: r.payroll_tax_account_id || null,
        employerInsuranceExpenseAccountId: r.employer_insurance_expense_account_id || null,
        employerInsurancePayableAccountId: r.employer_insurance_payable_account_id || null,
        workerInsurancePayableAccountId: r.worker_insurance_payable_account_id || null,
        otherDeductionsPayableAccountId: r.other_deductions_payable_account_id || null,
        notes: r.notes || null,
        approvedBy: r.approved_by || null,
        approvedAt: r.approved_at ? new Date(r.approved_at).toISOString() : null,
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    }
  } else {
    const found = localStage2Store.taxSettings.find((t) => t.branchId === branchId && t.periodId === periodId);
    if (found) return found;
  }

  return {
    id: `tax_${branchId}_${periodId}`,
    branchId,
    periodId,
    isApproved: false,
    vatRatePercent: null, // Never guessed!
    validFromDate: null,
    validToDate: null,
    vatInputAccountId: null,
    vatOutputAccountId: null,
    vatNonCreditableAccountId: null,
    withholdingTaxAccountId: null,
    payrollTaxAccountId: null,
    employerInsuranceExpenseAccountId: null,
    employerInsurancePayableAccountId: null,
    workerInsurancePayableAccountId: null,
    otherDeductionsPayableAccountId: null,
    notes: null,
    approvedBy: null,
    approvedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export async function saveTaxSettings(
  branchId: string,
  periodId: string,
  payload: {
    isApproved: boolean;
    vatRatePercent?: number | null;
    validFromDate?: string | null;
    validToDate?: string | null;
    vatInputAccountId?: string | null;
    vatOutputAccountId?: string | null;
    vatNonCreditableAccountId?: string | null;
    withholdingTaxAccountId?: string | null;
    payrollTaxAccountId?: string | null;
    employerInsuranceExpenseAccountId?: string | null;
    employerInsurancePayableAccountId?: string | null;
    workerInsurancePayableAccountId?: string | null;
    otherDeductionsPayableAccountId?: string | null;
    notes?: string | null;
  },
  actor: Stage2Actor
): Promise<AccTaxSettings> {
  if (payload.isApproved && (payload.vatRatePercent == null || payload.vatRatePercent < 0 || payload.vatRatePercent > 50)) {
    throw new Error('برای تأیید تنظیمات مالیاتی، وارد کردن صریح نرخ مالیات بر ارزش افزوده (۰ تا ۵۰ درصد) الزامی است.');
  }

  const prev = await getTaxSettings(branchId, periodId);
  const now = new Date().toISOString();
  const rec: AccTaxSettings = {
    id: `tax_${branchId}_${periodId}`,
    branchId,
    periodId,
    isApproved: Boolean(payload.isApproved),
    vatRatePercent: payload.vatRatePercent != null ? Number(payload.vatRatePercent) : null,
    validFromDate: payload.validFromDate?.trim() || null,
    validToDate: payload.validToDate?.trim() || null,
    vatInputAccountId: payload.vatInputAccountId || null,
    vatOutputAccountId: payload.vatOutputAccountId || null,
    vatNonCreditableAccountId: payload.vatNonCreditableAccountId || null,
    withholdingTaxAccountId: payload.withholdingTaxAccountId || null,
    payrollTaxAccountId: payload.payrollTaxAccountId || null,
    employerInsuranceExpenseAccountId: payload.employerInsuranceExpenseAccountId || null,
    employerInsurancePayableAccountId: payload.employerInsurancePayableAccountId || null,
    workerInsurancePayableAccountId: payload.workerInsurancePayableAccountId || null,
    otherDeductionsPayableAccountId: payload.otherDeductionsPayableAccountId || null,
    notes: payload.notes?.trim() || null,
    approvedBy: payload.isApproved ? actor.name : null,
    approvedAt: payload.isApproved ? now : null,
    updatedAt: now,
  };

  const pool = await getStage2Pool(branchId);
  if (pool) {
    await pool.query(
      `INSERT INTO acc_tax_settings (
         id, branch_id, period_id, is_approved, vat_rate_percent, valid_from_date, valid_to_date,
         vat_input_account_id, vat_output_account_id, vat_non_creditable_account_id,
         withholding_tax_account_id, payroll_tax_account_id,
         employer_insurance_expense_account_id, employer_insurance_payable_account_id,
         worker_insurance_payable_account_id, other_deductions_payable_account_id,
         notes, approved_by, approved_at, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,NOW())
       ON CONFLICT (branch_id, period_id) DO UPDATE SET
         is_approved = EXCLUDED.is_approved,
         vat_rate_percent = EXCLUDED.vat_rate_percent,
         valid_from_date = EXCLUDED.valid_from_date,
         valid_to_date = EXCLUDED.valid_to_date,
         vat_input_account_id = EXCLUDED.vat_input_account_id,
         vat_output_account_id = EXCLUDED.vat_output_account_id,
         vat_non_creditable_account_id = EXCLUDED.vat_non_creditable_account_id,
         withholding_tax_account_id = EXCLUDED.withholding_tax_account_id,
         payroll_tax_account_id = EXCLUDED.payroll_tax_account_id,
         employer_insurance_expense_account_id = EXCLUDED.employer_insurance_expense_account_id,
         employer_insurance_payable_account_id = EXCLUDED.employer_insurance_payable_account_id,
         worker_insurance_payable_account_id = EXCLUDED.worker_insurance_payable_account_id,
         other_deductions_payable_account_id = EXCLUDED.other_deductions_payable_account_id,
         notes = EXCLUDED.notes,
         approved_by = EXCLUDED.approved_by,
         approved_at = EXCLUDED.approved_at,
         updated_at = NOW()`,
      [
        rec.id,
        rec.branchId,
        rec.periodId,
        rec.isApproved,
        rec.vatRatePercent,
        rec.validFromDate,
        rec.validToDate,
        rec.vatInputAccountId,
        rec.vatOutputAccountId,
        rec.vatNonCreditableAccountId,
        rec.withholdingTaxAccountId,
        rec.payrollTaxAccountId,
        rec.employerInsuranceExpenseAccountId,
        rec.employerInsurancePayableAccountId,
        rec.workerInsurancePayableAccountId,
        rec.otherDeductionsPayableAccountId,
        rec.notes,
        rec.approvedBy,
        rec.approvedAt,
      ]
    );
  } else {
    const idx = localStage2Store.taxSettings.findIndex((x) => x.branchId === branchId && x.periodId === periodId);
    if (idx >= 0) localStage2Store.taxSettings[idx] = rec;
    else localStage2Store.taxSettings.push(rec);
  }

  await logAccountingAudit({
    branchId,
    periodId,
    entityType: 'tax_settings',
    entityId: rec.id,
    action: rec.isApproved ? 'approve_tax_settings' : 'save_tax_settings',
    actor: toAuthUser(actor),
    details: {
      reason: `نرخ ارزش افزوده: ${rec.vatRatePercent ?? 'تعیین‌نشده'}%`,
      before: {
        isApproved: prev.isApproved,
        vatRatePercent: prev.vatRatePercent,
        validFromDate: prev.validFromDate,
        validToDate: prev.validToDate,
        vatInputAccountId: prev.vatInputAccountId,
        vatOutputAccountId: prev.vatOutputAccountId,
        vatNonCreditableAccountId: prev.vatNonCreditableAccountId,
        payrollTaxAccountId: prev.payrollTaxAccountId,
      },
      after: {
        isApproved: rec.isApproved,
        vatRatePercent: rec.vatRatePercent,
        validFromDate: rec.validFromDate,
        validToDate: rec.validToDate,
        vatInputAccountId: rec.vatInputAccountId,
        vatOutputAccountId: rec.vatOutputAccountId,
        vatNonCreditableAccountId: rec.vatNonCreditableAccountId,
        payrollTaxAccountId: rec.payrollTaxAccountId,
      },
    },
  });

  return rec;
}

export async function getTaxSummaryReport(branchId: string, periodId: string) {
  const [settings, tb, expenses] = await Promise.all([
    getTaxSettings(branchId, periodId),
    getTrialBalance(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
  ]);

  const findRow = (accId: string | null, fallbackCode: string) =>
    tb.rows.find((r) => (accId && r.accountId === accId) || r.code === fallbackCode);

  const vatInRow = findRow(settings.vatInputAccountId, '1402');
  const vatOutRow = findRow(settings.vatOutputAccountId, '3204');
  const payrollTaxRow = findRow(settings.payrollTaxAccountId, '3203');

  const vatInputTotal = vatInRow ? vatInRow.endingDebit - vatInRow.endingCredit : 0;
  const vatOutputTotal = vatOutRow ? vatOutRow.endingCredit - vatOutRow.endingDebit : 0;
  const netVatPayable = vatOutputTotal - vatInputTotal;
  const payrollAndWithholdingPayable = payrollTaxRow ? payrollTaxRow.endingCredit - payrollTaxRow.endingDebit : 0;
  const expenseTaxRecorded = expenses
    .filter((e) => e.status === 'approved' || e.status === 'partially_paid' || e.status === 'settled')
    .reduce((sum, e) => sum + roundRial(e.taxTotal || 0), 0);

  return {
    settings,
    vatInputTotal,
    vatOutputTotal,
    netVatPayable,
    payrollAndWithholdingPayable,
    expenseTaxRecorded,
  };
}

// ============================================================================
// 7. PHASE 8: 4-WAY RECONCILIATION & DRIFT CONTROL DASHBOARD
// ============================================================================

export async function getReconciliationDashboard(
  branchId: string,
  periodId: string,
  erpSnapshot?: {
    treasuryCashBalance?: number;
    treasuryBankBalance?: number;
    salesTotalRial?: number;
    purchasesTotalRial?: number;
    payrollTotalRial?: number;
  }
) {
  const [tb, vouchers, expenses, samanPreview, sepidarSales, sepidarReceipts, sepidarPayments, postLinks] = await Promise.all([
    getTrialBalance(branchId, periodId),
    listJournalVouchers(branchId, periodId),
    listExpenseVouchers(branchId, periodId),
    previewSamanVouchersForPosting(branchId, periodId),
    previewSepidarDocumentsForPosting(branchId, periodId, 'sepidar_sales'),
    previewSepidarDocumentsForPosting(branchId, periodId, 'sepidar_receipts'),
    previewSepidarDocumentsForPosting(branchId, periodId, 'sepidar_payments'),
    listExternalPostLinks(branchId, periodId),
  ]);

  // GL Balances for Cash (1101), Bank (1102), Expense group (7*), Revenue group (5*)
  const glCashBalance = tb.rows
    .filter((r) => r.code.startsWith('1101'))
    .reduce((s, r) => s + (r.endingDebit - r.endingCredit), 0);
  const glBankBalance = tb.rows
    .filter((r) => r.code.startsWith('1102'))
    .reduce((s, r) => s + (r.endingDebit - r.endingCredit), 0);
  const glExpenseTotal = tb.rows
    .filter((r) => r.category === 'expense')
    .reduce((s, r) => s + (r.endingDebit - r.endingCredit), 0);
  const glRevenueTotal = tb.rows
    .filter((r) => r.category === 'revenue')
    .reduce((s, r) => s + (r.endingCredit - r.endingDebit), 0);

  const postedRealExpenseTotal = expenses
    .filter((e) => e.status === 'approved' || e.status === 'partially_paid' || e.status === 'settled')
    .reduce((s, e) => s + roundRial(e.netTotal), 0);

  const driftAlerts = postLinks.filter((l) => l.driftStatus === 'drift_detected');

  const samanStats = {
    totalVouchers: samanPreview.vouchers.length,
    excludedProductionCount: samanPreview.excludedProductionCount,
    readyCount: samanPreview.vouchers.filter((v) => v.postingStatus === 'ready').length,
    postedCount: samanPreview.vouchers.filter((v) => v.postingStatus === 'posted').length,
    blockedCount: samanPreview.vouchers.filter((v) => v.postingStatus === 'blocked').length,
    driftCount: samanPreview.vouchers.filter((v) => v.postingStatus === 'drift_detected').length,
    unbalancedCount: samanPreview.vouchers.filter((v) => !v.isBalanced).length,
    stagingTotalDebit: samanPreview.vouchers.reduce((s, v) => s + v.totalDebit, 0),
    postedGlDebit: vouchers
      .filter((v) => v.sourceSystem === 'saman' && (v.status === 'posted' || v.status === 'reversed'))
      .reduce((s, v) => s + v.totalDebit, 0),
  };

  const sepidarStats = {
    salesCount: sepidarSales.candidates.length,
    salesPostedCount: sepidarSales.candidates.filter((c) => c.postingStatus === 'posted').length,
    salesNetTotal: sepidarSales.candidates
      .filter((c) => !c.isReturn)
      .reduce((s, c) => s + c.netAmountRial, 0),
    returnsTotal: sepidarSales.candidates
      .filter((c) => c.isReturn)
      .reduce((s, c) => s + c.netAmountRial, 0),
    receiptsCount: sepidarReceipts.candidates.length,
    receiptsTotal: sepidarReceipts.candidates.reduce((s, c) => s + c.netAmountRial, 0),
    paymentsCount: sepidarPayments.candidates.length,
    paymentsTotal: sepidarPayments.candidates.reduce((s, c) => s + c.netAmountRial, 0),
    quarantinedUnknownStatus:
      sepidarSales.quarantinedUnknownStatusCount +
      sepidarReceipts.quarantinedUnknownStatusCount +
      sepidarPayments.quarantinedUnknownStatusCount,
    driftCount:
      sepidarSales.candidates.filter((c) => c.postingStatus === 'drift_detected').length +
      sepidarReceipts.candidates.filter((c) => c.postingStatus === 'drift_detected').length +
      sepidarPayments.candidates.filter((c) => c.postingStatus === 'drift_detected').length,
  };

  const erpTreasuryCash = roundRial(erpSnapshot?.treasuryCashBalance || 0);
  const erpTreasuryBank = roundRial(erpSnapshot?.treasuryBankBalance || 0);
  const erpSalesTotal = roundRial(erpSnapshot?.salesTotalRial || 0);

  return {
    glBalanced: tb.isBalanced,
    glTotalDebit: tb.totals.endingDebit,
    glTotalCredit: tb.totals.endingCredit,
    saman: samanStats,
    sepidar: sepidarStats,
    erpVsGl: {
      cash: { erp: erpTreasuryCash, gl: glCashBalance, diff: glCashBalance - erpTreasuryCash },
      bank: { erp: erpTreasuryBank, gl: glBankBalance, diff: glBankBalance - erpTreasuryBank },
      expenses: {
        realExpenseLedger: postedRealExpenseTotal,
        glExpense: glExpenseTotal,
        diff: glExpenseTotal - postedRealExpenseTotal,
      },
      sales: { erpSales: erpSalesTotal, glRevenue: glRevenueTotal, diff: glRevenueTotal - erpSalesTotal },
    },
    driftAlerts,
  };
}
