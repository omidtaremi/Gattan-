/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server-Side Atomic Customer Duplicate Merge & Cascade Unification Repository.
 *
 * Features:
 * - Constant-memory SQL preview & cascade execution (never loads `salesTransactions` into Node RAM).
 * - Preserves Sepidar POS priority and combines all secondary phone numbers (`phone`, `tel`,
 *   `additionalPhones`, and Sepidar `party` staging `payload_json.Phones`).
 * - Transfers accounting subledgers (`acc_subledgers`), journal lines (`acc_journal_lines`),
 *   expense vouchers/lines (`acc_expense_vouchers`, `acc_expense_lines`), and external mappings
 *   (`acc_external_account_mappings`) cleanly onto the surviving customer & subledger.
 * - Consolidates cashback wallets (`customer_wallets`, `customer_wallet_grants`,
 *   `customer_wallet_reservations`, `customer_wallet_ledger`) across distinct mobile numbers.
 * - Updates active-period POS invoices, waste sale invoices, online orders, CRM extensions,
 *   Sepidar staging/imported docs, and ERP collections (`customers`, `customerProductionOrders`,
 *   `treasuryReceipts`, `treasuryPayments`, `counterpartySettlements`, `barterTransactions`).
 */

import type { PoolClient } from 'pg';
import type {
  BarterTransaction,
  CounterpartySettlement,
  Customer,
  CustomerProductionOrder,
  TreasuryPayment,
  TreasuryReceipt,
} from '../types.ts';
import {
  getPgPoolAsync,
  isPostgresModeActive,
  loadCollectionsFromPg,
  syncCollectionsDeltaToPg,
  type PgUserPublic,
} from './pgDb.ts';

type AuthUserLike = {
  id?: string;
  username: string;
  fullName?: string;
  role: string;
  permissions?: string[];
  branchIds?: string[];
};
import { logAccountingAudit } from './accountingRepo.ts';
import { broadcastBranchUpdate } from './realtimeHub.ts';
import { normalizeIranMobileStrict, toEnglishDigits } from '../shared/customerPhoneDirectory.ts';
import { isSepidarTaggedRecord } from '../shared/treasuryReceipt.ts';

export interface CustomerMergeCascadePreview {
  branchId: string;
  periodId: string;
  survivorId: string;
  duplicateIds: string[];
  targetMobile: string | null;
  sourceMobilesToMerge: string[];
  counts: {
    posInvoices: number;
    wasteSaleInvoices: number;
    onlineOrders: number;
    crmExtensions: number;
    sepidarStagingParties: number;
    sepidarImportedDocs: number;
    salesTransactions: number;
    productionOrders: number;
    treasuryReceipts: number;
    treasuryPayments: number;
    counterpartySettlements: number;
    barterTransactions: number;
    subledgersToDeactivate: number;
    journalLinesToTransfer: number;
    expenseVouchersToTransfer: number;
    walletCountToMerge: number;
    walletGrantsToTransfer: number;
    walletReservationsToTransfer: number;
    walletAvailableRialToTransfer: number;
    walletReservedRialToTransfer: number;
  };
}

export interface CustomerMergeCascadeResult {
  ok: boolean;
  branchId: string;
  periodId: string;
  survivorCustomer: Customer;
  removedCustomerIds: string[];
  versions: Record<string, number>;
  updatedCollections: {
    customers: Customer[];
    customerProductionOrders?: CustomerProductionOrder[];
    treasuryReceipts?: TreasuryReceipt[];
    treasuryPayments?: TreasuryPayment[];
    counterpartySettlements?: CounterpartySettlement[];
    barterTransactions?: BarterTransaction[];
  };
  counts: CustomerMergeCascadePreview['counts'] & {
    subledgerCodeAssigned: string | null;
  };
}

async function tableExists(client: PoolClient, tableName: string): Promise<boolean> {
  const res = await client.query<{ reg: string | null }>(
    `SELECT to_regclass($1)::text AS reg`,
    [`public.${tableName}`]
  );
  return Boolean(res.rows[0]?.reg);
}

function collectStrictMobiles(customers: Customer[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: unknown) => {
    const m = normalizeIranMobileStrict(raw);
    if (m && !seen.has(m)) {
      seen.add(m);
      out.push(m);
    }
  };
  for (const c of customers) {
    push(c.phone);
    push(c.tel);
    if (Array.isArray(c.additionalPhones)) {
      for (const p of c.additionalPhones) push(p);
    }
    if (Array.isArray(c.addresses)) {
      for (const a of c.addresses) {
        push(a?.receiverPhone);
      }
    }
  }
  return out;
}

function collectAllDistinctPhones(customers: Customer[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: unknown) => {
    const m = normalizeIranMobileStrict(raw);
    if (m) {
      if (!seen.has(m)) {
        seen.add(m);
        out.push(m);
      }
      return;
    }
    const digits = toEnglishDigits(String(raw ?? '')).replace(/\D/g, '');
    if (digits.length >= 7 && !seen.has(digits)) {
      seen.add(digits);
      out.push(digits);
    }
  };
  for (const c of customers) {
    push(c.phone);
    push(c.tel);
    if (Array.isArray(c.additionalPhones)) {
      for (const p of c.additionalPhones) push(p);
    }
    if (Array.isArray(c.addresses)) {
      for (const a of c.addresses) {
        push(a?.receiverPhone);
      }
    }
  }
  return out;
}

export async function previewCustomerMergeCascade(
  branchId: string,
  periodId: string,
  params: {
    survivorCustomer: Customer;
    duplicateIds: string[];
  }
): Promise<CustomerMergeCascadePreview> {
  const safePeriod = String(periodId || '').trim();
  const survivor = params.survivorCustomer;
  const dupIds = Array.from(
    new Set((params.duplicateIds || []).map((x) => String(x || '').trim()).filter((id) => id && id !== survivor.id))
  );

  const emptyCounts: CustomerMergeCascadePreview['counts'] = {
    posInvoices: 0,
    wasteSaleInvoices: 0,
    onlineOrders: 0,
    crmExtensions: 0,
    sepidarStagingParties: 0,
    sepidarImportedDocs: 0,
    salesTransactions: 0,
    productionOrders: 0,
    treasuryReceipts: 0,
    treasuryPayments: 0,
    counterpartySettlements: 0,
    barterTransactions: 0,
    subledgersToDeactivate: 0,
    journalLinesToTransfer: 0,
    expenseVouchersToTransfer: 0,
    walletCountToMerge: 0,
    walletGrantsToTransfer: 0,
    walletReservationsToTransfer: 0,
    walletAvailableRialToTransfer: 0,
    walletReservedRialToTransfer: 0,
  };

  if (!safePeriod || !survivor?.id || dupIds.length === 0) {
    return {
      branchId,
      periodId: safePeriod,
      survivorId: survivor?.id || '',
      duplicateIds: dupIds,
      targetMobile: normalizeIranMobileStrict(survivor?.phone),
      sourceMobilesToMerge: [],
      counts: emptyCounts,
    };
  }

  if (!isPostgresModeActive()) {
    return {
      branchId,
      periodId: safePeriod,
      survivorId: survivor.id,
      duplicateIds: dupIds,
      targetMobile: normalizeIranMobileStrict(survivor.phone),
      sourceMobilesToMerge: [],
      counts: emptyCounts,
    };
  }

  const pool = await getPgPoolAsync(branchId);
  if (!pool) {
    throw new Error('اتصال به پایگاه داده PostgreSQL برقرار نیست.');
  }

  const loaded = await loadCollectionsFromPg(
    { username: 'system', role: 'admin', permissions: ['*'], branchIds: [branchId] } as unknown as PgUserPublic,
    [
      'customers',
      'customerProductionOrders',
      'treasuryReceipts',
      'treasuryPayments',
      'counterpartySettlements',
      'barterTransactions',
    ],
    branchId
  );

  const allCustomers = (Array.isArray(loaded.collections.customers) ? loaded.collections.customers : []) as Customer[];
  const dupSet = new Set(dupIds);
  const removedCustomers = allCustomers.filter((c) => dupSet.has(c.id));

  const targetMobile =
    normalizeIranMobileStrict(survivor.phone) ||
    collectStrictMobiles([survivor, ...removedCustomers])[0] ||
    null;
  const sourceMobilesToMerge = collectStrictMobiles(removedCustomers).filter((m) => m !== targetMobile);

  const prodOrders = (
    Array.isArray(loaded.collections.customerProductionOrders) ? loaded.collections.customerProductionOrders : []
  ) as CustomerProductionOrder[];
  emptyCounts.productionOrders = prodOrders.filter(
    (o) => o.periodId === safePeriod && o.customerId && dupSet.has(o.customerId)
  ).length;

  const receipts = (Array.isArray(loaded.collections.treasuryReceipts) ? loaded.collections.treasuryReceipts : []) as TreasuryReceipt[];
  emptyCounts.treasuryReceipts = receipts.filter(
    (r) => r.periodId === safePeriod && r.counterpartyType === 'customer' && r.counterpartyId && dupSet.has(r.counterpartyId)
  ).length;

  const payments = (Array.isArray(loaded.collections.treasuryPayments) ? loaded.collections.treasuryPayments : []) as TreasuryPayment[];
  emptyCounts.treasuryPayments = payments.filter(
    (p) => p.periodId === safePeriod && p.beneficiaryType === 'customer' && p.beneficiaryId && dupSet.has(p.beneficiaryId)
  ).length;

  const settlements = (
    Array.isArray(loaded.collections.counterpartySettlements) ? loaded.collections.counterpartySettlements : []
  ) as CounterpartySettlement[];
  emptyCounts.counterpartySettlements = settlements.filter(
    (s) => s.periodId === safePeriod && s.partyType === 'customer' && s.partyId && dupSet.has(s.partyId)
  ).length;

  const barters = (Array.isArray(loaded.collections.barterTransactions) ? loaded.collections.barterTransactions : []) as BarterTransaction[];
  emptyCounts.barterTransactions = barters.filter(
    (b) =>
      b.periodId === safePeriod &&
      ((b.partyAType === 'customer' && b.partyAId && dupSet.has(b.partyAId)) ||
        (b.partyBType === 'customer' && b.partyBId && dupSet.has(b.partyBId)))
  ).length;

  const client = await pool.connect();
  try {
    if (await tableExists(client, 'pos_invoices')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM pos_invoices WHERE branch_id = $1 AND period_id = $2 AND customer_id = ANY($3::text[])`,
        [branchId, safePeriod, dupIds]
      );
      emptyCounts.posInvoices = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'acc_waste_sale_invoices')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM acc_waste_sale_invoices WHERE branch_id = $1 AND period_id = $2 AND customer_id = ANY($3::text[])`,
        [branchId, safePeriod, dupIds]
      );
      emptyCounts.wasteSaleInvoices = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'online_orders')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM online_orders WHERE branch_id = $1 AND customer_id = ANY($2::text[])`,
        [branchId, dupIds]
      );
      emptyCounts.onlineOrders = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'crm_customer_extensions')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM crm_customer_extensions WHERE branch_id = $1 AND customer_id = ANY($2::text[])`,
        [branchId, dupIds]
      );
      emptyCounts.crmExtensions = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'sepidar_staging_records')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM sepidar_staging_records WHERE branch_id = $1 AND entity_type = 'party' AND erp_record_id = ANY($2::text[])`,
        [branchId, dupIds]
      );
      emptyCounts.sepidarStagingParties = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'sepidar_imported_documents')) {
      const r = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM sepidar_imported_documents WHERE branch_id = $1 AND COALESCE(resolved_refs_json->>'customerId', '') = ANY($2::text[])`,
        [branchId, dupIds]
      );
      emptyCounts.sepidarImportedDocs = r.rows[0]?.cnt || 0;
    }

    if (await tableExists(client, 'acc_subledgers')) {
      const dupAccCodes = removedCustomers
        .map((c) => String(c.accountingCode || '').trim())
        .filter(Boolean);
      const subRes = await client.query<{ id: string }>(
        `SELECT id FROM acc_subledgers
         WHERE branch_id = $1 AND subledger_type = 'customer' AND is_active = TRUE
           AND (erp_entity_id = ANY($2::text[]) OR ($3::text[] <> '{}' AND code = ANY($3::text[])))`,
        [branchId, dupIds, dupAccCodes]
      );
      const dupSubIds = subRes.rows.map((x) => String(x.id));
      emptyCounts.subledgersToDeactivate = dupSubIds.length;

      if (dupSubIds.length > 0 && (await tableExists(client, 'acc_journal_lines')) && (await tableExists(client, 'acc_journal_vouchers'))) {
        const jlRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM acc_journal_lines jl
           JOIN acc_journal_vouchers jv ON jv.id = jl.voucher_id
           WHERE jv.branch_id = $1 AND jv.period_id = $2 AND jl.subledger_id = ANY($3::text[])`,
          [branchId, safePeriod, dupSubIds]
        );
        emptyCounts.journalLinesToTransfer = jlRes.rows[0]?.cnt || 0;
      }

      if (await tableExists(client, 'acc_expense_vouchers')) {
        const evRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
           FROM acc_expense_vouchers
           WHERE branch_id = $1 AND period_id = $2
             AND counterparty_type = 'customer'
             AND (counterparty_id = ANY($3::text[]) OR ($4::text[] <> '{}' AND counterparty_subledger_id = ANY($4::text[])))`,
          [branchId, safePeriod, dupIds, dupSubIds]
        );
        emptyCounts.expenseVouchersToTransfer = evRes.rows[0]?.cnt || 0;
      }
    }

    if (targetMobile && sourceMobilesToMerge.length > 0 && (await tableExists(client, 'customer_wallets'))) {
      const wRes = await client.query<{
        cnt: number;
        avail_sum: string | null;
        res_sum: string | null;
      }>(
        `SELECT COUNT(*)::int AS cnt,
                COALESCE(SUM(available_rial), 0)::text AS avail_sum,
                COALESCE(SUM(reserved_rial), 0)::text AS res_sum
         FROM customer_wallets
         WHERE branch_id = $1 AND customer_mobile = ANY($2::text[])`,
        [branchId, sourceMobilesToMerge]
      );
      emptyCounts.walletCountToMerge = wRes.rows[0]?.cnt || 0;
      emptyCounts.walletAvailableRialToTransfer = Math.round(Number(wRes.rows[0]?.avail_sum || 0));
      emptyCounts.walletReservedRialToTransfer = Math.round(Number(wRes.rows[0]?.res_sum || 0));

      if (await tableExists(client, 'customer_wallet_grants')) {
        const gRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM customer_wallet_grants WHERE branch_id = $1 AND customer_mobile = ANY($2::text[])`,
          [branchId, sourceMobilesToMerge]
        );
        emptyCounts.walletGrantsToTransfer = gRes.rows[0]?.cnt || 0;
      }
      if (await tableExists(client, 'customer_wallet_reservations')) {
        const rRes = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt FROM customer_wallet_reservations WHERE branch_id = $1 AND customer_mobile = ANY($2::text[])`,
          [branchId, sourceMobilesToMerge]
        );
        emptyCounts.walletReservationsToTransfer = rRes.rows[0]?.cnt || 0;
      }
    }

    if (await tableExists(client, 'app_collection_records') && (await tableExists(client, 'pos_invoices'))) {
      const stxRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt
         FROM app_collection_records r
         WHERE r.collection_key = 'salesTransactions'
           AND COALESCE(r.data->>'periodId', '') = $1
           AND (
             EXISTS (
               SELECT 1 FROM pos_invoices p
               WHERE p.branch_id = $2 AND p.period_id = $1
                 AND p.customer_id = ANY($3::text[])
                 AND p.id = COALESCE(r.data->>'posInvoiceId', '')
             )
           )`,
        [safePeriod, branchId, dupIds]
      );
      emptyCounts.salesTransactions = stxRes.rows[0]?.cnt || 0;
    }
  } finally {
    client.release();
  }

  return {
    branchId,
    periodId: safePeriod,
    survivorId: survivor.id,
    duplicateIds: dupIds,
    targetMobile,
    sourceMobilesToMerge,
    counts: emptyCounts,
  };
}

export async function executeCustomerMergeCascade(
  branchId: string,
  periodId: string,
  params: {
    survivorCustomer: Customer;
    duplicateIds: string[];
    baseVersions?: Record<string, number>;
  },
  actor: AuthUserLike,
  ipAddress?: string
): Promise<CustomerMergeCascadeResult> {
  const safePeriod = String(periodId || '').trim();
  if (!safePeriod) {
    throw new Error('شناسه دوره مالی فعال الزامی است.');
  }
  const inputSurvivor = params.survivorCustomer;
  if (!inputSurvivor || !inputSurvivor.id) {
    throw new Error('مشخصات مشتری اصلی (بازمانده) ارسال نشده است.');
  }
  const dupIds = Array.from(
    new Set(
      (params.duplicateIds || [])
        .map((x) => String(x || '').trim())
        .filter((id) => id && id !== inputSurvivor.id)
    )
  );
  if (dupIds.length === 0) {
    throw new Error('حداقل یک پرونده تکراری برای ادغام با مشتری اصلی باید انتخاب شود.');
  }

  if (!isPostgresModeActive()) {
    throw new Error('اجرای یکپارچه‌سازی سروری نیازمند اتصال فعال PostgreSQL است.');
  }

  const pool = await getPgPoolAsync(branchId);
  if (!pool) {
    throw new Error('اتصال به پایگاه داده PostgreSQL برقرار نیست.');
  }

  // 1. Load relevant ERP collections once to compute exact patches
  const loaded = await loadCollectionsFromPg(
    actor,
    [
      'customers',
      'customerProductionOrders',
      'treasuryReceipts',
      'treasuryPayments',
      'counterpartySettlements',
      'barterTransactions',
    ],
    branchId
  );

  const allCustomers = (Array.isArray(loaded.collections.customers) ? loaded.collections.customers : []) as Customer[];
  const dupSet = new Set(dupIds);
  const removedCustomers = allCustomers.filter((c) => dupSet.has(c.id));
  const existingSurvivor = allCustomers.find((c) => c.id === inputSurvivor.id);
  if (!existingSurvivor) {
    throw new Error('مشتری اصلی انتخاب‌شده در دوره فعال یافت نشد.');
  }

  const groupCustomers = [existingSurvivor, ...removedCustomers];
  const allStrictMobiles = collectStrictMobiles([inputSurvivor, ...groupCustomers]);
  const allDistinctPhones = collectAllDistinctPhones([inputSurvivor, ...groupCustomers]);

  const primaryPhoneNorm =
    normalizeIranMobileStrict(inputSurvivor.phone) ||
    allStrictMobiles[0] ||
    String(inputSurvivor.phone || existingSurvivor.phone || '').trim();
  const telNorm = String(inputSurvivor.tel || '').trim();
  const extraPhones = allDistinctPhones.filter(
    (p) => p !== primaryPhoneNorm && p !== telNorm && p !== normalizeIranMobileStrict(telNorm)
  );

  let survivorCustomer: Customer = {
    ...existingSurvivor,
    ...inputSurvivor,
    periodId: existingSurvivor.periodId || safePeriod,
    phone: primaryPhoneNorm,
    ...(extraPhones.length > 0 ? { additionalPhones: extraPhones } : {}),
    updatedAt: new Date().toISOString(),
  };
  if (extraPhones.length === 0) {
    delete survivorCustomer.additionalPhones;
  }

  const targetMobile = normalizeIranMobileStrict(survivorCustomer.phone) || allStrictMobiles[0] || null;
  const sourceMobilesToMerge = collectStrictMobiles(removedCustomers).filter((m) => m !== targetMobile);

  const counts: CustomerMergeCascadePreview['counts'] = {
    posInvoices: 0,
    wasteSaleInvoices: 0,
    onlineOrders: 0,
    crmExtensions: 0,
    sepidarStagingParties: 0,
    sepidarImportedDocs: 0,
    salesTransactions: 0,
    productionOrders: 0,
    treasuryReceipts: 0,
    treasuryPayments: 0,
    counterpartySettlements: 0,
    barterTransactions: 0,
    subledgersToDeactivate: 0,
    journalLinesToTransfer: 0,
    expenseVouchersToTransfer: 0,
    walletCountToMerge: 0,
    walletGrantsToTransfer: 0,
    walletReservationsToTransfer: 0,
    walletAvailableRialToTransfer: 0,
    walletReservedRialToTransfer: 0,
  };

  let assignedSubledgerCode: string | null = survivorCustomer.accountingCode || null;
  let salesTxVersionBumped = false;

  // 2. Atomic PostgreSQL relational cascade transaction
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 2a) Transfer accounting subledgers & active-period journal/expense lines FIRST
    if (await tableExists(client, 'acc_subledgers')) {
      const allCandidateIds = [survivorCustomer.id, ...dupIds];
      const allCandidateAccCodes = Array.from(
        new Set(
          [survivorCustomer, ...removedCustomers]
            .map((c) => String(c.accountingCode || '').trim())
            .filter(Boolean)
        )
      );

      const subRes = await client.query<{
        id: string;
        code: string;
        title: string;
        erp_entity_id: string | null;
        is_active: boolean;
      }>(
        `SELECT id, code, title, erp_entity_id, is_active
         FROM acc_subledgers
         WHERE branch_id = $1 AND subledger_type = 'customer'
           AND (erp_entity_id = ANY($2::text[]) OR ($3::text[] <> '{}' AND code = ANY($3::text[])))
         ORDER BY
           CASE WHEN erp_entity_id = $4 AND is_active THEN 0
                WHEN is_active THEN 1
                ELSE 2 END ASC,
           created_at ASC`,
        [branchId, allCandidateIds, allCandidateAccCodes, survivorCustomer.id]
      );

      if (subRes.rows.length > 0) {
        const targetSub =
          subRes.rows.find((s) => s.erp_entity_id === survivorCustomer.id && s.is_active) ||
          subRes.rows.find((s) => survivorCustomer.accountingCode && s.code === survivorCustomer.accountingCode && s.is_active) ||
          subRes.rows[0];

        assignedSubledgerCode = targetSub.code;
        if (!survivorCustomer.accountingCode || !survivorCustomer.accountingCode.trim()) {
          survivorCustomer = { ...survivorCustomer, accountingCode: targetSub.code };
        }

        // Ensure target subledger points cleanly to survivorCustomer
        await client.query(
          `UPDATE acc_subledgers
           SET erp_entity_type = 'customer',
               erp_entity_id = $2,
               title = $3,
               external_ref_id = COALESCE(NULLIF($4, ''), external_ref_id),
               is_active = TRUE,
               updated_at = NOW()
           WHERE id = $1 AND branch_id = $5`,
          [
            targetSub.id,
            survivorCustomer.id,
            survivorCustomer.name.slice(0, 200),
            survivorCustomer.nationalId ? survivorCustomer.nationalId.slice(0, 30) : '',
            branchId,
          ]
        );

        const dupSubIds = subRes.rows.filter((s) => s.id !== targetSub.id).map((s) => s.id);

        if (dupSubIds.length > 0) {
          if (
            (await tableExists(client, 'acc_journal_lines')) &&
            (await tableExists(client, 'acc_journal_vouchers'))
          ) {
            const jlUpd = await client.query(
              `UPDATE acc_journal_lines jl
               SET subledger_id = $1
               FROM acc_journal_vouchers jv
               WHERE jl.voucher_id = jv.id
                 AND jv.branch_id = $2
                 AND jv.period_id = $3
                 AND jl.subledger_id = ANY($4::text[])`,
              [targetSub.id, branchId, safePeriod, dupSubIds]
            );
            counts.journalLinesToTransfer = jlUpd.rowCount || 0;
          }

          if (await tableExists(client, 'acc_expense_lines') && (await tableExists(client, 'acc_expense_vouchers'))) {
            await client.query(
              `UPDATE acc_expense_lines el
               SET subledger_id = $1
               FROM acc_expense_vouchers ev
               WHERE el.expense_id = ev.id
                 AND ev.branch_id = $2
                 AND ev.period_id = $3
                 AND el.subledger_id = ANY($4::text[])`,
              [targetSub.id, branchId, safePeriod, dupSubIds]
            );
          }

          if (await tableExists(client, 'acc_expense_vouchers')) {
            const evUpd = await client.query(
              `UPDATE acc_expense_vouchers
               SET counterparty_id = $1,
                   counterparty_name = $2,
                   counterparty_subledger_id = $3,
                   updated_at = NOW()
               WHERE branch_id = $4
                 AND period_id = $5
                 AND counterparty_type = 'customer'
                 AND (counterparty_id = ANY($6::text[]) OR counterparty_subledger_id = ANY($7::text[]))`,
              [survivorCustomer.id, survivorCustomer.name, targetSub.id, branchId, safePeriod, dupIds, dupSubIds]
            );
            counts.expenseVouchersToTransfer = evUpd.rowCount || 0;
          }

          if (await tableExists(client, 'acc_external_account_mappings')) {
            await client.query(
              `UPDATE acc_external_account_mappings
               SET erp_subledger_id = $1,
                   updated_at = NOW()
               WHERE branch_id = $2
                 AND erp_subledger_id = ANY($3::text[])`,
              [targetSub.id, branchId, dupSubIds]
            );
          }

          // Mark orphaned duplicate subledgers inactive only if no journal lines in other periods remain
          const deactRes = await client.query(
            `UPDATE acc_subledgers s
             SET is_active = CASE
                   WHEN EXISTS (SELECT 1 FROM acc_journal_lines jl WHERE jl.subledger_id = s.id)
                   THEN s.is_active
                   ELSE FALSE
                 END,
                 notes = TRIM(BOTH ' | ' FROM CONCAT_WS(' | ', NULLIF(s.notes, ''), $1)),
                 updated_at = NOW()
             WHERE s.branch_id = $2
               AND s.id = ANY($3::text[])`,
            [
              `ادغام در دوره ${safePeriod} با تفصیلی ${targetSub.code} (${survivorCustomer.name})`,
              branchId,
              dupSubIds,
            ]
          );
          counts.subledgersToDeactivate = deactRes.rowCount || 0;
        }
      }
    } else if (await tableExists(client, 'acc_expense_vouchers')) {
      const evUpd = await client.query(
        `UPDATE acc_expense_vouchers
         SET counterparty_id = $1,
             counterparty_name = $2,
             updated_at = NOW()
         WHERE branch_id = $3
           AND period_id = $4
           AND counterparty_type = 'customer'
           AND counterparty_id = ANY($5::text[])`,
        [survivorCustomer.id, survivorCustomer.name, branchId, safePeriod, dupIds]
      );
      counts.expenseVouchersToTransfer = evUpd.rowCount || 0;
    }

    // 2b) Remap POS invoices in active period and capture updated invoice IDs for salesTransactions SQL sync
    let updatedPosInvoiceIds: string[] = [];
    if (await tableExists(client, 'pos_invoices')) {
      const posUpd = await client.query<{ id: string }>(
        `UPDATE pos_invoices
         SET customer_id = $1,
             customer_code = $2,
             customer_name = $3,
             customer_phone = COALESCE(NULLIF(TRIM(customer_phone), ''), $4),
             updated_at = NOW()
         WHERE branch_id = $5
           AND period_id = $6
           AND customer_id = ANY($7::text[])
         RETURNING id`,
        [
          survivorCustomer.id,
          survivorCustomer.code,
          survivorCustomer.name,
          survivorCustomer.phone || null,
          branchId,
          safePeriod,
          dupIds,
        ]
      );
      counts.posInvoices = posUpd.rowCount || 0;
      updatedPosInvoiceIds = posUpd.rows.map((r) => String(r.id));
    }

    // 2c) Remap Waste Sale Invoices in active period
    if (await tableExists(client, 'acc_waste_sale_invoices')) {
      const wUpd = await client.query(
        `UPDATE acc_waste_sale_invoices
         SET customer_id = $1,
             customer_name = $2,
             customer_phone = COALESCE(NULLIF(TRIM(customer_phone), ''), $3)
         WHERE branch_id = $4
           AND period_id = $5
           AND customer_id = ANY($6::text[])`,
        [
          survivorCustomer.id,
          survivorCustomer.name,
          survivorCustomer.phone || null,
          branchId,
          safePeriod,
          dupIds,
        ]
      );
      counts.wasteSaleInvoices = wUpd.rowCount || 0;
    }

    // 2d) Remap Online Store Orders & CRM Extensions
    if (await tableExists(client, 'online_orders')) {
      const ooUpd = await client.query(
        `UPDATE online_orders
         SET customer_id = $1,
             customer_name = COALESCE(NULLIF(TRIM(customer_name), ''), $2),
             updated_at = NOW()
         WHERE branch_id = $3
           AND customer_id = ANY($4::text[])`,
        [survivorCustomer.id, survivorCustomer.name, branchId, dupIds]
      );
      counts.onlineOrders = ooUpd.rowCount || 0;
    }

    if (await tableExists(client, 'crm_customer_extensions')) {
      const crmUpd = await client.query(
        `UPDATE crm_customer_extensions
         SET customer_id = $1,
             updated_at = NOW()
         WHERE branch_id = $2
           AND customer_id = ANY($3::text[])`,
        [survivorCustomer.id, branchId, dupIds]
      );
      counts.crmExtensions = crmUpd.rowCount || 0;
    }

    // 2e) Remap Sepidar staging party records & append secondary phones to Sepidar staging party payload safely
    if (await tableExists(client, 'sepidar_staging_records')) {
      const stgUpd = await client.query(
        `UPDATE sepidar_staging_records
         SET erp_record_id = $1,
             suggested_erp_label = $2,
             updated_at = NOW()
         WHERE branch_id = $3
           AND entity_type = 'party'
           AND erp_record_id = ANY($4::text[])`,
        [
          survivorCustomer.id,
          `${survivorCustomer.name} (${survivorCustomer.code})`,
          branchId,
          dupIds,
        ]
      );
      counts.sepidarStagingParties = stgUpd.rowCount || 0;

      // Also append any newly merged phone numbers into the survivor's Sepidar staging `party` row payload
      if (allDistinctPhones.length > 1) {
        const partyRows = await client.query<{ id: string; payload_json: any }>(
          `SELECT id, payload_json
           FROM sepidar_staging_records
           WHERE branch_id = $1
             AND entity_type = 'party'
             AND (erp_record_id = $2 OR ($3 <> '' AND source_id = $3))`,
          [branchId, survivorCustomer.id, survivorCustomer.sepidarSourceId || '']
        );
        for (const row of partyRows.rows) {
          const payload = row.payload_json && typeof row.payload_json === 'object' ? { ...row.payload_json } : {};
          const existingPhonesArr: Array<Record<string, unknown>> = Array.isArray(payload.Phones)
            ? [...payload.Phones]
            : [];
          const existingDigits = new Set(
            existingPhonesArr.map((phObj) => toEnglishDigits(String(phObj?.Phone || '')).replace(/\D/g, ''))
          );
          let changed = false;
          for (const ph of allDistinctPhones) {
            const digits = toEnglishDigits(ph).replace(/\D/g, '');
            if (!digits || existingDigits.has(digits)) continue;
            existingDigits.add(digits);
            existingPhonesArr.push({
              Phone: ph,
              IsMain: existingPhonesArr.length === 0,
              Type: normalizeIranMobileStrict(ph) ? 1 : 0,
            });
            changed = true;
          }
          if (changed) {
            payload.Phones = existingPhonesArr;
            await client.query(
              `UPDATE sepidar_staging_records SET payload_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
              [JSON.stringify(payload), row.id]
            );
          }
        }
      }
    }

    // 2f) Remap Sepidar imported documents resolved customer ref
    if (await tableExists(client, 'sepidar_imported_documents')) {
      const impUpd = await client.query(
        `UPDATE sepidar_imported_documents
         SET resolved_refs_json = jsonb_set(
           jsonb_set(resolved_refs_json, '{customerId}', to_jsonb($1::text), true),
           '{customerName}', to_jsonb($2::text), true
         )
         WHERE branch_id = $3
           AND COALESCE(resolved_refs_json->>'customerId', '') = ANY($4::text[])`,
        [survivorCustomer.id, survivorCustomer.name, branchId, dupIds]
      );
      counts.sepidarImportedDocs = impUpd.rowCount || 0;
    }

    // 2g) Merge Cashback Wallets across distinct mobile numbers cleanly
    if (
      targetMobile &&
      sourceMobilesToMerge.length > 0 &&
      (await tableExists(client, 'customer_wallets'))
    ) {
      // Lock all involved wallet rows
      const allMobiles = [targetMobile, ...sourceMobilesToMerge];
      const wRes = await client.query<{
        customer_mobile: string;
        available_rial: string;
        reserved_rial: string;
        total_earned_rial: string;
        total_spent_rial: string;
        total_expired_rial: string;
      }>(
        `SELECT customer_mobile, available_rial::text, reserved_rial::text,
                total_earned_rial::text, total_spent_rial::text, total_expired_rial::text
         FROM customer_wallets
         WHERE branch_id = $1 AND customer_mobile = ANY($2::text[])
         FOR UPDATE`,
        [branchId, allMobiles]
      );

      const srcWallets = wRes.rows.filter((r) => r.customer_mobile !== targetMobile);
      counts.walletCountToMerge = srcWallets.length;

      if (srcWallets.length > 0) {
        const tgtRow = wRes.rows.find((r) => r.customer_mobile === targetMobile);
        let avail = Math.round(Number(tgtRow?.available_rial || 0));
        let reserved = Math.round(Number(tgtRow?.reserved_rial || 0));
        let earned = Math.round(Number(tgtRow?.total_earned_rial || 0));
        let spent = Math.round(Number(tgtRow?.total_spent_rial || 0));
        let expired = Math.round(Number(tgtRow?.total_expired_rial || 0));

        for (const sw of srcWallets) {
          const sa = Math.max(0, Math.round(Number(sw.available_rial || 0)));
          const sr = Math.max(0, Math.round(Number(sw.reserved_rial || 0)));
          counts.walletAvailableRialToTransfer += sa;
          counts.walletReservedRialToTransfer += sr;
          avail += sa;
          reserved += sr;
          earned += Math.max(0, Math.round(Number(sw.total_earned_rial || 0)));
          spent += Math.max(0, Math.round(Number(sw.total_spent_rial || 0)));
          expired += Math.max(0, Math.round(Number(sw.total_expired_rial || 0)));
        }

        if (await tableExists(client, 'customer_wallet_grants')) {
          const gUpd = await client.query(
            `UPDATE customer_wallet_grants
             SET customer_mobile = $1
             WHERE branch_id = $2 AND customer_mobile = ANY($3::text[])`,
            [targetMobile, branchId, sourceMobilesToMerge]
          );
          counts.walletGrantsToTransfer = gUpd.rowCount || 0;
        }

        if (await tableExists(client, 'customer_wallet_reservations')) {
          const rUpd = await client.query(
            `UPDATE customer_wallet_reservations
             SET customer_mobile = $1,
                 updated_at = NOW()
             WHERE branch_id = $2 AND customer_mobile = ANY($3::text[])`,
            [targetMobile, branchId, sourceMobilesToMerge]
          );
          counts.walletReservationsToTransfer = rUpd.rowCount || 0;
        }

        if (await tableExists(client, 'customer_wallet_ledger')) {
          await client.query(
            `UPDATE customer_wallet_ledger
             SET customer_mobile = $1
             WHERE branch_id = $2 AND customer_mobile = ANY($3::text[])`,
            [targetMobile, branchId, sourceMobilesToMerge]
          );
        }

        await client.query(
          `INSERT INTO customer_wallets (
             branch_id, customer_mobile, available_rial, reserved_rial,
             total_earned_rial, total_spent_rial, total_expired_rial, updated_at
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
           ON CONFLICT (branch_id, customer_mobile) DO UPDATE SET
             available_rial = EXCLUDED.available_rial,
             reserved_rial = EXCLUDED.reserved_rial,
             total_earned_rial = EXCLUDED.total_earned_rial,
             total_spent_rial = EXCLUDED.total_spent_rial,
             total_expired_rial = EXCLUDED.total_expired_rial,
             updated_at = NOW()`,
          [branchId, targetMobile, avail, reserved, earned, spent, expired]
        );

        await client.query(
          `DELETE FROM customer_wallets
           WHERE branch_id = $1 AND customer_mobile = ANY($2::text[])`,
          [branchId, sourceMobilesToMerge]
        );
      }
    }

    // 2h) Constant-memory SQL update on `salesTransactions` rows in `app_collection_records`
    if (
      updatedPosInvoiceIds.length > 0 &&
      (await tableExists(client, 'app_collection_records'))
    ) {
      const stxUpd = await client.query(
        `UPDATE app_collection_records
         SET data = jsonb_set(
           jsonb_set(data, '{customerName}', to_jsonb($1::text), true),
           '{customerCode}', to_jsonb($2::text), true
         ),
         record_version = record_version + 1,
         updated_at = NOW()
         WHERE collection_key = 'salesTransactions'
           AND COALESCE(data->>'periodId', '') = $3
           AND COALESCE(data->>'posInvoiceId', '') = ANY($4::text[])`,
        [survivorCustomer.name, survivorCustomer.code, safePeriod, updatedPosInvoiceIds]
      );
      counts.salesTransactions = stxUpd.rowCount || 0;
      if ((stxUpd.rowCount || 0) > 0 && (await tableExists(client, 'app_collections'))) {
        await client.query(
          `UPDATE app_collections
           SET version = version + 1,
               updated_by = $1,
               updated_at = NOW()
           WHERE collection_key = 'salesTransactions'`,
          [actor.username || 'system']
        );
        salesTxVersionBumped = true;
      }
    }

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  // 3. Remap active-period ERP collections (`customers`, `customerProductionOrders`, `treasuryReceipts`, `treasuryPayments`, `counterpartySettlements`, `barterTransactions`) via delta patches
  const changes: Record<string, unknown> = {};
  const recordPatches: Record<string, { upserts?: any[]; deletes?: string[] }> = {};
  const touchedCollectionKeys: string[] = ['customers'];

  const nextCustomers = allCustomers
    .filter((c) => !dupSet.has(c.id))
    .map((c) => (c.id === survivorCustomer.id ? survivorCustomer : c));

  recordPatches.customers = {
    upserts: [survivorCustomer],
    deletes: dupIds,
  };

  const prodOrders = (
    Array.isArray(loaded.collections.customerProductionOrders) ? loaded.collections.customerProductionOrders : []
  ) as CustomerProductionOrder[];
  const updatedProdOrders: CustomerProductionOrder[] = [];
  const nextProdOrders = prodOrders.map((po) => {
    if (po.periodId === safePeriod && po.customerId && dupSet.has(po.customerId)) {
      const next: CustomerProductionOrder = {
        ...po,
        customerId: survivorCustomer.id,
        customerName: survivorCustomer.name,
        customerPhone: po.customerPhone || survivorCustomer.phone || '',
      };
      updatedProdOrders.push(next);
      return next;
    }
    return po;
  });
  if (updatedProdOrders.length > 0) {
    counts.productionOrders = updatedProdOrders.length;
    recordPatches.customerProductionOrders = { upserts: updatedProdOrders };
    touchedCollectionKeys.push('customerProductionOrders');
  }

  const receipts = (Array.isArray(loaded.collections.treasuryReceipts) ? loaded.collections.treasuryReceipts : []) as TreasuryReceipt[];
  const updatedReceipts: TreasuryReceipt[] = [];
  const nextReceipts = receipts.map((r) => {
    if (r.periodId === safePeriod && r.counterpartyType === 'customer' && r.counterpartyId && dupSet.has(r.counterpartyId)) {
      const next: TreasuryReceipt = {
        ...r,
        counterpartyId: survivorCustomer.id,
        counterpartyName: survivorCustomer.name,
      };
      updatedReceipts.push(next);
      return next;
    }
    return r;
  });
  if (updatedReceipts.length > 0) {
    counts.treasuryReceipts = updatedReceipts.length;
    recordPatches.treasuryReceipts = { upserts: updatedReceipts };
    touchedCollectionKeys.push('treasuryReceipts');
  }

  const payments = (Array.isArray(loaded.collections.treasuryPayments) ? loaded.collections.treasuryPayments : []) as TreasuryPayment[];
  const updatedPayments: TreasuryPayment[] = [];
  const nextPayments = payments.map((p) => {
    if (p.periodId === safePeriod && p.beneficiaryType === 'customer' && p.beneficiaryId && dupSet.has(p.beneficiaryId)) {
      const next: TreasuryPayment = {
        ...p,
        beneficiaryId: survivorCustomer.id,
        beneficiaryName: survivorCustomer.name,
      };
      updatedPayments.push(next);
      return next;
    }
    return p;
  });
  if (updatedPayments.length > 0) {
    counts.treasuryPayments = updatedPayments.length;
    recordPatches.treasuryPayments = { upserts: updatedPayments };
    touchedCollectionKeys.push('treasuryPayments');
  }

  const settlements = (
    Array.isArray(loaded.collections.counterpartySettlements) ? loaded.collections.counterpartySettlements : []
  ) as CounterpartySettlement[];
  const updatedSettlements: CounterpartySettlement[] = [];
  const nextSettlements = settlements.map((s) => {
    if (s.periodId === safePeriod && s.partyType === 'customer' && s.partyId && dupSet.has(s.partyId)) {
      const next: CounterpartySettlement = {
        ...s,
        partyId: survivorCustomer.id,
        partyName: survivorCustomer.name,
      };
      updatedSettlements.push(next);
      return next;
    }
    return s;
  });
  if (updatedSettlements.length > 0) {
    counts.counterpartySettlements = updatedSettlements.length;
    recordPatches.counterpartySettlements = { upserts: updatedSettlements };
    touchedCollectionKeys.push('counterpartySettlements');
  }

  const barters = (Array.isArray(loaded.collections.barterTransactions) ? loaded.collections.barterTransactions : []) as BarterTransaction[];
  const updatedBarters: BarterTransaction[] = [];
  const nextBarters = barters.map((b) => {
    if (b.periodId !== safePeriod) return b;
    let changed = false;
    let next = b;
    if (b.partyAType === 'customer' && b.partyAId && dupSet.has(b.partyAId)) {
      changed = true;
      next = { ...next, partyAId: survivorCustomer.id, partyAName: survivorCustomer.name };
    }
    if (b.partyBType === 'customer' && b.partyBId && dupSet.has(b.partyBId)) {
      changed = true;
      next = { ...next, partyBId: survivorCustomer.id, partyBName: survivorCustomer.name };
    }
    if (changed) updatedBarters.push(next);
    return next;
  });
  if (updatedBarters.length > 0) {
    counts.barterTransactions = updatedBarters.length;
    recordPatches.barterTransactions = { upserts: updatedBarters };
    touchedCollectionKeys.push('barterTransactions');
  }

  const baseVersions: Record<string, number> = {
    ...(loaded.versions || {}),
    ...(params.baseVersions || {}),
  };

  let syncRes = await syncCollectionsDeltaToPg(
    actor,
    changes,
    baseVersions,
    ipAddress,
    recordPatches,
    branchId
  );

  // Retry once on version conflict using fresh server versions since relational cascade already committed cleanly
  if (!syncRes.ok && syncRes.conflicts && syncRes.conflicts.length > 0) {
    const freshLoaded = await loadCollectionsFromPg(actor, touchedCollectionKeys, branchId);
    syncRes = await syncCollectionsDeltaToPg(
      actor,
      changes,
      freshLoaded.versions || {},
      ipAddress,
      recordPatches,
      branchId
    );
  }

  if (!syncRes.ok) {
    throw new Error(syncRes.error || 'خطا در همگام‌سازی مجموعه مشتریان با پایگاه داده');
  }

  if (salesTxVersionBumped) {
    touchedCollectionKeys.push('salesTransactions');
  }

  await logAccountingAudit({
    branchId,
    periodId: safePeriod,
    entityType: 'customer_duplicate_merge',
    entityId: survivorCustomer.id,
    action: 'merge_customers',
    actor,
    details: {
      survivorId: survivorCustomer.id,
      survivorCode: survivorCustomer.code,
      survivorName: survivorCustomer.name,
      isSepidarSurvivor: isSepidarTaggedRecord(survivorCustomer),
      removedCustomerIds: dupIds,
      combinedPhones: allDistinctPhones,
      sourceMobilesMergedForCashback: sourceMobilesToMerge,
      targetMobile,
      counts,
    },
  }).catch(() => undefined);

  broadcastBranchUpdate(branchId, {
    type: 'db_update',
    keys: touchedCollectionKeys,
    versions: syncRes.versions,
    actorUsername: actor.username,
  });

  return {
    ok: true,
    branchId,
    periodId: safePeriod,
    survivorCustomer,
    removedCustomerIds: dupIds,
    versions: syncRes.versions,
    updatedCollections: {
      customers: nextCustomers,
      ...(updatedProdOrders.length > 0 ? { customerProductionOrders: nextProdOrders } : {}),
      ...(updatedReceipts.length > 0 ? { treasuryReceipts: nextReceipts } : {}),
      ...(updatedPayments.length > 0 ? { treasuryPayments: nextPayments } : {}),
      ...(updatedSettlements.length > 0 ? { counterpartySettlements: nextSettlements } : {}),
      ...(updatedBarters.length > 0 ? { barterTransactions: nextBarters } : {}),
    },
    counts: {
      ...counts,
      subledgerCodeAssigned: assignedSubledgerCode,
    },
  };
}
