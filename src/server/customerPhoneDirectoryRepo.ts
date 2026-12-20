/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Server Repository for the Unified Customer Mobile Directory Report.
 * Collects valid Iranian mobile numbers across:
 *   1. ERP Customer Master (`customers`)
 *   2. Unified Multi-Channel Sales Invoices (`pos_invoices`: ERP POS + Sepidar + Online Store)
 *   3. Sepidar Staging Sale Invoices (`PartyPhone` walk-in phones) & Parties
 *   4. Online Store Orders (`online_orders`)
 *   5. Customer Production Orders (`customerProductionOrders`)
 *   6. CRM Marketing Opt-Out Registry (`crm_customer_extensions`)
 *
 * Defaults to ALL fiscal periods for the branch, with optional `periodId` filtering.
 */

import { getPgPoolAsync, isPostgresModeActive, loadCollectionsFromPg } from './pgDb.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import type { AuthUserLike } from '../shared/rbac.ts';
import {
  aggregateCustomerPhoneDirectory,
  type CustomerPhoneDirectoryResponse,
  type RawPhoneCustomerRecord,
  type RawPhoneInvoiceRecord,
  type RawPhoneOnlineOrderRecord,
  type RawPhoneProductionOrderRecord,
  type RawPhoneSepidarStagingInvoice,
  type RawPhoneSepidarStagingParty,
} from '../shared/customerPhoneDirectory.ts';
import { extractJalaliDateInfo } from '../shared/sepidarPos.ts';
import type { Period } from '../types.ts';

function buildSystemReaderActor(): AuthUserLike {
  return {
    id: 'system-phone-directory',
    username: 'system-phone-directory',
    fullName: 'گزارش بانک شماره مشتریان',
    role: 'مدیر ارشد',
    permissions: ['*'],
    allowedBranches: ['*'],
    is2FA: false,
    isActive: true,
  };
}

export async function getCustomerPhoneDirectory(
  branchId: string,
  options?: {
    periodId?: string;
    fallbackErpData?: {
      customers?: any[];
      customerProductionOrders?: any[];
      periods?: any[];
      posInvoices?: any[];
    };
  }
): Promise<CustomerPhoneDirectoryResponse> {
  const periodId = options?.periodId && options.periodId !== 'all' ? String(options.periodId).trim() : 'all';

  if (!isPostgresModeActive()) {
    const fb = options?.fallbackErpData || {};
    const periods = (Array.isArray(fb.periods) ? fb.periods : []) as Period[];
    const matchedPeriod = periodId !== 'all' ? periods.find((p) => p.id === periodId) : undefined;
    return aggregateCustomerPhoneDirectory({
      customers: (Array.isArray(fb.customers) ? fb.customers : []) as RawPhoneCustomerRecord[],
      productionOrders: (Array.isArray(fb.customerProductionOrders) ? fb.customerProductionOrders : []) as RawPhoneProductionOrderRecord[],
      posInvoices: (Array.isArray(fb.posInvoices) ? fb.posInvoices : []) as RawPhoneInvoiceRecord[],
      periodId,
      periodStartJalali: matchedPeriod?.startDate || null,
      periodEndJalali: matchedPeriod?.endDate || null,
    });
  }

  const pool = await getPgPoolAsync(branchId);
  if (!pool) {
    return aggregateCustomerPhoneDirectory({ periodId });
  }
  await runTrackedBranchMigrations(pool, branchId);

  // 1) Load ERP collections (customers, customerProductionOrders, periods)
  const loaded = await loadCollectionsFromPg(
    buildSystemReaderActor(),
    ['customers', 'customerProductionOrders', 'periods'],
    branchId
  );

  const customers = (Array.isArray(loaded.collections.customers) ? loaded.collections.customers : []) as RawPhoneCustomerRecord[];
  const productionOrders = (
    Array.isArray(loaded.collections.customerProductionOrders) ? loaded.collections.customerProductionOrders : []
  ) as RawPhoneProductionOrderRecord[];
  const periods = (Array.isArray(loaded.collections.periods) ? loaded.collections.periods : []) as Period[];

  const selectedPeriod = periodId !== 'all' ? periods.find((p) => p.id === periodId) : undefined;

  // 2) Load unified pos_invoices, online_orders, sepidar_staging_records, and crm_customer_extensions in parallel
  const [posInvoices, onlineOrders, sepidarStagingInvoices, sepidarStagingParties, optedOutMobiles] =
    await Promise.all([
      // 2a) Unified pos_invoices (ERP POS + Sepidar + Online Store)
      (async (): Promise<RawPhoneInvoiceRecord[]> => {
        try {
          const params: unknown[] = [branchId];
          let periodClause = '';
          if (periodId !== 'all') {
            params.push(periodId);
            periodClause = ` AND period_id = $2`;
          }
          const res = await pool.query(
            `SELECT id, period_id, source_system, external_source_id, status, is_return_doc, is_walk_in,
                    sale_date, customer_id, customer_code, customer_name, customer_phone, net_total
             FROM pos_invoices
             WHERE branch_id = $1
               AND status NOT IN ('voided', 'suspended')
               AND (
                 (customer_phone IS NOT NULL AND TRIM(customer_phone) <> '')
                 OR (customer_id IS NOT NULL AND TRIM(customer_id) <> '')
               )${periodClause}`,
            params
          );
          return res.rows.map((r) => ({
            id: String(r.id),
            periodId: r.period_id ? String(r.period_id) : null,
            sourceSystem: r.source_system ? String(r.source_system) : 'erp_pos',
            externalSourceId: r.external_source_id ? String(r.external_source_id) : null,
            status: r.status ? String(r.status) : 'finalized',
            isReturnDoc: Boolean(r.is_return_doc),
            isWalkIn: Boolean(r.is_walk_in),
            saleDate: r.sale_date ? String(r.sale_date) : null,
            customerId: r.customer_id ? String(r.customer_id) : null,
            customerCode: r.customer_code ? String(r.customer_code) : null,
            customerName: r.customer_name ? String(r.customer_name) : null,
            customerPhone: r.customer_phone ? String(r.customer_phone) : null,
            netTotal: Number(r.net_total || 0),
          }));
        } catch {
          return [];
        }
      })(),

      // 2b) Online store orders (`online_orders`)
      (async (): Promise<RawPhoneOnlineOrderRecord[]> => {
        try {
          const res = await pool.query(
            `SELECT id, customer_mobile, customer_name, status, total_rial, created_at
             FROM online_orders
             WHERE branch_id = $1
               AND status NOT IN ('cancelled', 'failed')
               AND customer_mobile IS NOT NULL
               AND TRIM(customer_mobile) <> ''`,
            [branchId]
          );
          return res.rows.map((r) => {
            const createdIso =
              r.created_at instanceof Date
                ? r.created_at.toISOString()
                : r.created_at
                ? String(r.created_at)
                : null;
            const jInfo = createdIso ? extractJalaliDateInfo(createdIso) : { jalaliDate: null };
            return {
              id: String(r.id),
              customerMobile: r.customer_mobile ? String(r.customer_mobile) : null,
              customerName: r.customer_name ? String(r.customer_name) : null,
              status: r.status ? String(r.status) : null,
              totalRial: Number(r.total_rial || 0),
              jalaliDate: jInfo.jalaliDate || null,
              createdAt: createdIso,
            };
          });
        } catch {
          return [];
        }
      })(),

      // 2c) Sepidar staging sale_invoices with PartyPhone (catches walk-in phones even pre-auto-sync)
      (async (): Promise<RawPhoneSepidarStagingInvoice[]> => {
        try {
          const res = await pool.query(
            `SELECT source_id, jalali_date, doc_date, net_amount_rial, is_return, raw_state_code,
                    payload_json->>'PartyRef' AS party_ref,
                    COALESCE(NULLIF(TRIM(payload_json->>'PartyRealName'), ''), NULLIF(TRIM(payload_json->>'OtherPartyName'), ''), '') AS party_name,
                    TRIM(COALESCE(payload_json->>'PartyPhone', '')) AS party_phone
             FROM sepidar_staging_records
             WHERE branch_id = $1
               AND entity_type = 'sale_invoice'
               AND TRIM(COALESCE(payload_json->>'PartyPhone', '')) <> ''`,
            [branchId]
          );
          return res.rows.map((r) => {
            const jDate =
              (r.jalali_date && String(r.jalali_date).trim()) ||
              (r.doc_date ? extractJalaliDateInfo(String(r.doc_date)).jalaliDate : null);
            return {
              sourceId: String(r.source_id),
              partyRef: r.party_ref ? String(r.party_ref).trim() : null,
              partyName: r.party_name ? String(r.party_name).trim() : null,
              partyPhone: r.party_phone ? String(r.party_phone).trim() : null,
              jalaliDate: jDate || null,
              netAmountRial: Number(r.net_amount_rial || 0),
              isCancelled: String(r.raw_state_code ?? '') === '3',
              isReturn: Boolean(r.is_return),
            };
          });
        } catch {
          return [];
        }
      })(),

      // 2d) Sepidar staging parties (all-periods sweep)
      (async (): Promise<RawPhoneSepidarStagingParty[]> => {
        if (periodId !== 'all') return [];
        try {
          const res = await pool.query(
            `SELECT source_id, payload_json
             FROM sepidar_staging_records
             WHERE branch_id = $1
               AND entity_type = 'party'`,
            [branchId]
          );
          return res.rows.map((r) => {
            const p = (r.payload_json && typeof r.payload_json === 'object' ? r.payload_json : {}) as Record<string, any>;
            const phones: string[] = [];
            if (Array.isArray(p.Phones)) {
              for (const ph of p.Phones) {
                const v = String(ph?.Phone || ph?.PhoneNumber || '').trim();
                if (v) phones.push(v);
              }
            }
            if (p.Phone) phones.push(String(p.Phone).trim());
            if (p.Mobile) phones.push(String(p.Mobile).trim());
            const fullName =
              String(p.Name || p.FullName || `${p.FirstName || ''} ${p.LastName || ''}`).trim() || null;
            return {
              sourceId: String(r.source_id),
              name: fullName,
              phones,
            };
          });
        } catch {
          return [];
        }
      })(),

      // 2e) CRM marketing SMS opt-outs (`marketing_sms_opt_in = FALSE`)
      (async (): Promise<string[]> => {
        try {
          const res = await pool.query(
            `SELECT mobile
             FROM crm_customer_extensions
             WHERE branch_id = $1 AND marketing_sms_opt_in = FALSE`,
            [branchId]
          );
          return res.rows.map((r) => String(r.mobile || '')).filter(Boolean);
        } catch {
          return [];
        }
      })(),
    ]);

  return aggregateCustomerPhoneDirectory({
    customers,
    posInvoices,
    onlineOrders,
    productionOrders,
    sepidarStagingInvoices,
    sepidarStagingParties,
    optedOutMobiles,
    periodId,
    periodStartJalali: selectedPeriod?.startDate || null,
    periodEndJalali: selectedPeriod?.endDate || null,
  });
}
