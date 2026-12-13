/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Scoped Saman Purchase Draft Preview & User-Approved Transfer to ERP Purchases.
 *
 * Strict Governance Rules:
 * 1. Saman accounting code is mapped as an external reference to an ERP Sub-Item (or standalone Item)
 *    — NEVER replaces internal ERP ID or ERP accounting code.
 * 2. Mappings are strictly scoped to `(branch_id, installation_id, period_id)` — NEVER matches purely by item name.
 * 3. Purchases enter strictly as a preview/draft list first; ERP Purchase Invoice + Receipt is created
 *    ONLY after explicit user confirmation.
 * 4. Requires numeric conversion factor (default 1) to convert Saman quantity into ERP sub-item primary unit
 *    (unit names do not need to match).
 * 5. Amounts are strictly recorded in Rials preserving original Saman source code & unit, without mutating
 *    ERP catalog price (`updateCatalogPrice: false`).
 * 6. Duplicate transfer of any Saman purchase row is blocked via unique `source_key` in
 *    `saman_purchase_import_ledger`.
 */

import crypto from 'node:crypto';
import { getPgPoolAsync, isPostgresModeActive } from './pgDb.ts';
import { runTrackedBranchMigrations } from './migrationRunner.ts';
import { createPurchaseInvoice } from './erpSuiteRepo.ts';
import { getSamanLedgerPriceWorkspace } from './samanRepo.ts';
import type { SamanPurchaseDraftRow } from '../shared/erpOperations.ts';
import type { Item } from '../types.ts';

import type { AuthUserLike } from '../shared/rbac.ts';

function genId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(4).toString('hex')}`;
}

function roundRial(n: unknown): number {
  const v = Number(n);
  return Number.isFinite(v) ? Math.round(v) : 0;
}

export function buildSamanPurchaseSourceKey(params: {
  installationId: string;
  branchId: string;
  periodId: string;
  sanadCode: string;
  radifSerial: string;
}): string {
  const inst = String(params.installationId || 'default').trim();
  const br = String(params.branchId || 'main').trim();
  const per = String(params.periodId || '').trim();
  const sanad = String(params.sanadCode || '').trim();
  const radif = String(params.radifSerial || '').trim();
  return `saman_purchase::${inst}::${br}::${per}::${sanad}::${radif}`;
}

const localImportLedger: Array<{
  id: string;
  branchId: string;
  periodId: string;
  installationId: string;
  sourceKey: string;
  stagingId: number | null;
  sanadCode: string;
  radifSerial: string;
  erpPurchaseInvoiceId: string;
  erpPurchaseDocNo: string;
  erpItemId: string;
  samanQty: number;
  conversionFactor: number;
  convertedErpQty: number;
  totalAmountRial: number;
  importedBy: string;
  importedAt: string;
}> = [];

function normalizeJalaliSortKey(raw?: string | null): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const en = s
    .replace(/[۰-۹]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0))
    .replace(/[٠-٩]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/-/g, '/');
  const m = en.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
  if (!m) return en;
  return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
}

export async function listSamanPurchaseDrafts(params: {
  branchId: string;
  periodId: string;
  installationId?: string;
  erpItems?: Item[];
}): Promise<SamanPurchaseDraftRow[]> {
  const { branchId, periodId, installationId, erpItems = [] } = params;
  if (!isPostgresModeActive()) return [];

  const pool = await getPgPoolAsync(branchId);
  if (!pool) return [];
  await runTrackedBranchMigrations(pool, branchId);

  const conds: string[] = [
    `branch_id = $1`,
    `period_id = $2`,
    `entity_type IN ('purchase_raw_material', 'purchase_finished_product')`,
  ];
  const qParams: any[] = [branchId, periodId];
  if (installationId && installationId !== 'all') {
    qParams.push(installationId);
    conds.push(`COALESCE(installation_id, 'default') = $${qParams.length}`);
  }

  let stagingRows: any[] = [];
  try {
    const stagingRes = await pool.query(
      `SELECT id, COALESCE(installation_id, 'default') AS installation_id,
              branch_id, period_id, sanad_code, radif_serial,
              jalali_date, tafsili_id, tafsili_code, tafsili_name,
              unit_label, quantity, unit_price_rial, amount_rial,
              supplier_code, supplier_name,
              matched_erp_entity_id, matched_erp_entity_name
       FROM saman_staging_records
       WHERE ${conds.join(' AND ')}
       ORDER BY COALESCE(jalali_date, '') DESC, id DESC
       LIMIT 500`,
      qParams
    );
    stagingRows = stagingRes.rows;
  } catch {
    // Legacy staging table may not exist on fresh 6-table Saman installations; permanent ledger fallback below covers it.
    stagingRows = [];
  }

  // Scoped entity mappings (strictly branch + installation + period, fallback to branch-wide legacy period='')
  let mapRows: any[] = [];
  try {
    const mapRes = await pool.query(
      `SELECT COALESCE(installation_id, 'default') AS installation_id,
              COALESCE(period_id, '') AS period_id,
              saman_kind, saman_tafsili_id, saman_code,
              erp_target_id, erp_target_name,
              COALESCE(conversion_factor, 1) AS conversion_factor,
              saman_unit
       FROM saman_entity_mappings
       WHERE branch_id = $1 AND saman_kind IN ('raw_material', 'purchased_product', 'finished_product')`,
      [branchId]
    );
    mapRows = mapRes.rows;
  } catch {
    mapRows = [];
  }

  const importRes = await pool.query(
    `SELECT source_key, erp_purchase_invoice_id, erp_purchase_doc_no
     FROM saman_purchase_import_ledger
     WHERE branch_id = $1 AND period_id = $2`,
    [branchId, periodId]
  );
  const importedByKey = new Map<string, { id: string; docNo: string }>();
  for (const r of importRes.rows) {
    importedByKey.set(String(r.source_key), {
      id: String(r.erp_purchase_invoice_id),
      docNo: String(r.erp_purchase_doc_no || ''),
    });
  }

  const erpItemById = new Map(erpItems.map((i) => [i.id, i]));
  // Explicit Saman accounting code / accountId lookup on ERP sub-items
  const erpItemBySamanCode = new Map<string, Item>();
  for (const it of erpItems) {
    const sc = String(it.samanAccountingCode || '').trim();
    if (sc && !erpItemBySamanCode.has(sc)) {
      erpItemBySamanCode.set(sc, it);
    }
    const acc = String(it.accountId || '').trim();
    if (acc && !erpItemBySamanCode.has(acc)) {
      erpItemBySamanCode.set(acc, it);
    }
  }

  const findScopedMapping = (instId: string, tafsiliId: string, samanCode?: string) => {
    const exact = mapRows.find(
      (m: any) =>
        String(m.installation_id) === instId &&
        String(m.period_id) === periodId &&
        String(m.saman_tafsili_id) === tafsiliId
    );
    if (exact) return exact;
    const byId = mapRows.find(
      (m: any) =>
        (String(m.installation_id) === instId || String(m.installation_id) === 'default') &&
        (String(m.period_id) === '' || String(m.period_id) === periodId) &&
        String(m.saman_tafsili_id) === tafsiliId
    );
    if (byId) return byId;
    if (samanCode) {
      return mapRows.find(
        (m: any) =>
          (String(m.installation_id) === instId || String(m.installation_id) === 'default') &&
          (String(m.period_id) === '' || String(m.period_id) === periodId) &&
          String(m.saman_code || '').trim() === samanCode.trim()
      );
    }
    return undefined;
  };

  const seenDocRadif = new Set<string>();
  const draftRows: SamanPurchaseDraftRow[] = [];

  for (const r of stagingRows) {
    const instId = String(r.installation_id || 'default');
    const sanadCode = String(r.sanad_code || '');
    const radifSerial = String(r.radif_serial || '');
    const tafsiliId = String(r.tafsili_id || '');
    const samanCode = String(r.tafsili_code || '');
    const docRadifKey = `${sanadCode}::${radifSerial}`;
    seenDocRadif.add(docRadifKey);

    const sourceKey = buildSamanPurchaseSourceKey({
      installationId: instId,
      branchId,
      periodId,
      sanadCode,
      radifSerial,
    });

    const scopedMap = findScopedMapping(instId, tafsiliId, samanCode);
    const codeItem = !scopedMap && samanCode ? erpItemBySamanCode.get(samanCode) : undefined;
    const mappedItemId = scopedMap
      ? String(scopedMap.erp_target_id)
      : codeItem
        ? codeItem.id
        : r.matched_erp_entity_id
          ? String(r.matched_erp_entity_id)
          : null;
    const erpItem = mappedItemId ? erpItemById.get(mappedItemId) : undefined;
    const parentItem =
      erpItem && erpItem.parentItemId ? erpItemById.get(String(erpItem.parentItemId)) : undefined;

    const samanQty = Math.max(0, Number(r.quantity || 0));
    const samanTotalAmountRial = roundRial(r.amount_rial || 0);
    const samanUnitPriceRial =
      roundRial(r.unit_price_rial || 0) ||
      (samanQty > 0 ? Math.round(samanTotalAmountRial / samanQty) : 0);

    const conversionFactor = Math.max(
      0.0001,
      Number(scopedMap?.conversion_factor || 1)
    );
    const convertedErpQty = Number((samanQty * conversionFactor).toFixed(4));
    const convertedErpUnitCostRial =
      convertedErpQty > 0.0001 ? Math.round(samanTotalAmountRial / convertedErpQty) : 0;

    const imp = importedByKey.get(sourceKey);

    draftRows.push({
      stagingId: Number(r.id),
      sourceKey,
      installationId: instId,
      branchId,
      periodId,
      sanadCode,
      radifSerial,
      purchaseDateJalali: String(r.jalali_date || ''),
      samanTafsiliId: tafsiliId,
      samanCode,
      samanName: String(r.tafsili_name || ''),
      samanUnit: String(r.unit_label || scopedMap?.saman_unit || 'واحد سامان'),
      samanQty,
      samanUnitPriceRial,
      samanTotalAmountRial,
      supplierSamanCode: r.supplier_code ? String(r.supplier_code) : null,
      supplierName: r.supplier_name ? String(r.supplier_name) : null,
      mappedErpItemId: mappedItemId,
      mappedErpItemName:
        erpItem?.name ||
        (scopedMap?.erp_target_name ? String(scopedMap.erp_target_name) : null) ||
        (r.matched_erp_entity_name ? String(r.matched_erp_entity_name) : null),
      mappedErpItemUnit: erpItem?.unit || null,
      mappedParentItemId: erpItem?.parentItemId || null,
      mappedParentItemName: parentItem?.name || null,
      conversionFactor,
      convertedErpQty,
      convertedErpUnitCostRial,
      alreadyImported: Boolean(imp),
      importedPurchaseDocNo: imp?.docNo || null,
      importedPurchaseId: imp?.id || null,
    });
  }

  // Also include purchase lines from the permanent Saman ledger (6-table agent) that aren't in staging
  try {
    const ledgerWs = await getSamanLedgerPriceWorkspace({
      branchId,
      periodId,
      includeAllPeriods: false,
    });
    const instId = installationId && installationId !== 'all' ? installationId : 'default';
    const candByTargetId = new Map(
      ledgerWs.candidates.map((c) => [`${c.mappedErpType}:${c.mappedErpId}`, c])
    );

    for (const p of ledgerWs.proposals || []) {
      const docRadifKey = `${p.sanadCode}::${p.radifSerial}`;
      if (seenDocRadif.has(docRadifKey)) continue;
      seenDocRadif.add(docRadifKey);

      const sourceKey = buildSamanPurchaseSourceKey({
        installationId: instId,
        branchId,
        periodId,
        sanadCode: p.sanadCode,
        radifSerial: p.radifSerial,
      });

      const cand = candByTargetId.get(`${p.erpTargetType}:${p.erpTargetId}`);
      const tafsiliId = cand?.samanTafsiliId || p.erpAccountId || p.erpTargetId;
      const samanCode = cand?.samanTafsiliCode || p.erpAccountId || '';
      const scopedMap = findScopedMapping(instId, tafsiliId, samanCode);

      const mappedItemId =
        p.erpTargetType === 'item'
          ? p.erpTargetId
          : p.linkedItemId || (scopedMap ? String(scopedMap.erp_target_id) : null);
      const erpItem = mappedItemId ? erpItemById.get(mappedItemId) : undefined;
      const parentItem =
        erpItem && erpItem.parentItemId ? erpItemById.get(String(erpItem.parentItemId)) : undefined;

      const samanQty = Math.max(0, Number(p.quantity || 0));
      const samanTotalAmountRial = roundRial(p.amountRial || 0);
      const samanUnitPriceRial =
        roundRial(p.proposedPriceRial || 0) ||
        (samanQty > 0 ? Math.round(samanTotalAmountRial / samanQty) : 0);

      const conversionFactor = Math.max(0.0001, Number(scopedMap?.conversion_factor || 1));
      const convertedErpQty = Number((samanQty * conversionFactor).toFixed(4));
      const convertedErpUnitCostRial =
        convertedErpQty > 0.0001 ? Math.round(samanTotalAmountRial / convertedErpQty) : 0;

      const imp = importedByKey.get(sourceKey);

      draftRows.push({
        stagingId: null,
        sourceKey,
        installationId: instId,
        branchId,
        periodId,
        sanadCode: p.sanadCode,
        radifSerial: p.radifSerial,
        purchaseDateJalali: String(p.jalaliDate || ''),
        samanTafsiliId: tafsiliId,
        samanCode,
        samanName: cand?.samanTafsiliName || p.erpTargetName || '',
        samanUnit: String(p.unitRaw || scopedMap?.saman_unit || 'واحد سامان'),
        samanQty,
        samanUnitPriceRial,
        samanTotalAmountRial,
        supplierSamanCode: p.counterpartyCode || null,
        supplierName: p.counterpartyTitle || null,
        mappedErpItemId: mappedItemId,
        mappedErpItemName: erpItem?.name || p.erpTargetName || null,
        mappedErpItemUnit: erpItem?.unit || null,
        mappedParentItemId: erpItem?.parentItemId || null,
        mappedParentItemName: parentItem?.name || null,
        conversionFactor,
        convertedErpQty,
        convertedErpUnitCostRial,
        alreadyImported: Boolean(imp),
        importedPurchaseDocNo: imp?.docNo || null,
        importedPurchaseId: imp?.id || null,
      });
    }
  } catch {
    // Non-fatal fallback
  }

  return draftRows.sort((a, b) => {
    const da = normalizeJalaliSortKey(a.purchaseDateJalali);
    const db = normalizeJalaliSortKey(b.purchaseDateJalali);
    if (da !== db) return db.localeCompare(da);
    const sa = Number(a.sanadCode);
    const sb = Number(b.sanadCode);
    if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sb - sa;
    return b.sanadCode.localeCompare(a.sanadCode);
  });
}

export async function approveAndImportSamanPurchaseDrafts(
  branchId: string,
  periodId: string,
  payload: {
    warehouseId?: string;
    warehouseName?: string;
    drafts: Array<{
      stagingId?: number | null;
      installationId?: string;
      sanadCode: string;
      radifSerial: string;
      purchaseDateJalali: string;
      samanTafsiliId?: string;
      samanCode: string;
      samanName: string;
      samanUnit: string;
      samanQty: number;
      samanTotalAmountRial: number;
      supplierName?: string | null;
      erpItemId: string;
      erpItemCode?: string;
      erpItemName: string;
      erpItemUnit: string;
      conversionFactor: number;
    }>;
  },
  actor: AuthUserLike
): Promise<{
  imported: Array<{ sourceKey: string; docNo: string; invoiceId: string; convertedQty: number }>;
  skipped: Array<{ sourceKey: string; reason: string }>;
}> {
  if (!Array.isArray(payload.drafts) || payload.drafts.length === 0) {
    throw new Error('حداقل یک پیش‌نویس خرید سامان باید برای تأیید و انتقال انتخاب شود.');
  }

  const pgEnabled = isPostgresModeActive();
  const pool = pgEnabled ? await getPgPoolAsync(branchId) : null;
  if (pool) await runTrackedBranchMigrations(pool, branchId);

  const warehouseId = String(payload.warehouseId || '0').trim() || '0';
  const warehouseName = String(payload.warehouseName || 'انبار عمومی').trim() || 'انبار عمومی';
  const actorName = actor.fullName || actor.username || 'system';

  const imported: Array<{ sourceKey: string; docNo: string; invoiceId: string; convertedQty: number }> = [];
  const skipped: Array<{ sourceKey: string; reason: string }> = [];

  for (const row of payload.drafts) {
    const instId = String(row.installationId || 'default').trim();
    const sourceKey = buildSamanPurchaseSourceKey({
      installationId: instId,
      branchId,
      periodId,
      sanadCode: row.sanadCode,
      radifSerial: row.radifSerial,
    });

    if (!row.erpItemId) {
      skipped.push({ sourceKey, reason: 'زیرکالا/کالای مقصد ERP انتخاب نشده است.' });
      continue;
    }

    const samanQty = Number(row.samanQty || 0);
    const conversionFactor = Number(row.conversionFactor || 1);
    const totalAmountRial = roundRial(row.samanTotalAmountRial || 0);
    if (samanQty <= 0 || conversionFactor <= 0) {
      skipped.push({ sourceKey, reason: 'مقدار خرید سامان یا ضریب تبدیل نامعتبر است.' });
      continue;
    }

    // Strict duplicate check via unique source_key
    if (pool) {
      const dup = await pool.query(
        `SELECT erp_purchase_doc_no FROM saman_purchase_import_ledger WHERE branch_id = $1 AND source_key = $2 LIMIT 1`,
        [branchId, sourceKey]
      );
      if (dup.rows.length > 0) {
        skipped.push({
          sourceKey,
          reason: `این خرید قبلاً با شماره ${dup.rows[0].erp_purchase_doc_no} به ERP منتقل شده است (مسدودسازی تکراری).`,
        });
        continue;
      }
    } else if (localImportLedger.some((x) => x.branchId === branchId && x.sourceKey === sourceKey)) {
      skipped.push({ sourceKey, reason: 'این خرید قبلاً منتقل شده است (مسدودسازی تکراری).' });
      continue;
    }

    const convertedErpQty = Number((samanQty * conversionFactor).toFixed(4));
    const unitPriceRial = convertedErpQty > 0 ? Math.round(totalAmountRial / convertedErpQty) : 0;

    // Create ERP Purchase Invoice + Direct Receipt using existing ERP purchase workflow
    // Preserves original Saman code, unit, and exact Rial cost without modifying ERP catalog price
    const created = await createPurchaseInvoice(
      branchId,
      periodId,
      {
        vendorInvoiceNo: `SMN-${row.sanadCode}-${row.radifSerial}`,
        effectiveDate: row.purchaseDateJalali,
        supplierName: String(row.supplierName || 'تأمین‌کننده انتقالی از سامان'),
        warehouseId,
        warehouseName,
        workflowMode: 'combined',
        finalizeImmediately: true,
        updateCatalogPrice: false,
        sourceKey,
        description: `انتقال تأییدشده از سامان | سند ${row.sanadCode} ردیف ${row.radifSerial} | کد سامان: ${row.samanCode} | مقدار منبع: ${samanQty} ${row.samanUnit} × ضریب ${conversionFactor}`,
        lines: [
          {
            lineId: genId('pl'),
            itemKind: 'item',
            itemId: row.erpItemId,
            itemCode: row.erpItemCode || '',
            itemName: row.erpItemName,
            warehouseId,
            warehouseName,
            unitMode: Math.abs(conversionFactor - 1) > 0.0001 ? 'purchase' : 'main',
            enteredUnit: row.samanUnit || row.erpItemUnit || 'کیلوگرم',
            enteredQty: samanQty,
            conversionFactor,
            baseUnit: row.erpItemUnit || 'کیلوگرم',
            unitPriceRial: Math.round(totalAmountRial / samanQty),
            lineDiscountRial: 0,
            vatStatus: 'exempt',
            specialRatePercent: 0,
            description: `کد سامان: ${row.samanCode} (${row.samanName}) — فی واحد اصلی: ${unitPriceRial} ریال`,
          },
        ],
      },
      actor
    );

    const ledgerId = genId('smnimp');
    if (pool) {
      await pool.query(
        `INSERT INTO saman_purchase_import_ledger (
          id, branch_id, period_id, installation_id, source_key, staging_id,
          sanad_code, radif_serial, erp_purchase_invoice_id, erp_purchase_doc_no,
          erp_item_id, saman_qty, conversion_factor, converted_erp_qty,
          total_amount_rial, imported_by
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
        ON CONFLICT (branch_id, source_key) DO NOTHING`,
        [
          ledgerId,
          branchId,
          periodId,
          instId,
          sourceKey,
          row.stagingId ?? null,
          row.sanadCode,
          row.radifSerial,
          created.invoice.id,
          created.invoice.docNo,
          row.erpItemId,
          samanQty,
          conversionFactor,
          convertedErpQty,
          totalAmountRial,
          actorName,
        ]
      );
      if (row.samanTafsiliId) {
        // Persist scoped numeric conversion factor on mapping without touching raw Saman data
        await pool.query(
          `INSERT INTO saman_entity_mappings (
            source, branch_id, installation_id, period_id, saman_kind, saman_tafsili_id,
            saman_code, saman_name, erp_target_type, erp_target_id, erp_target_name,
            conversion_factor, saman_unit, match_method, confirmed_by, confirmed_at
          ) VALUES ('saman',$1,$2,$3,'raw_material',$4,$5,$6,'item',$7,$8,$9,$10,'manual',$11,NOW())
          ON CONFLICT (branch_id, installation_id, period_id, saman_kind, saman_tafsili_id)
          DO UPDATE SET erp_target_id = EXCLUDED.erp_target_id,
                        erp_target_name = EXCLUDED.erp_target_name,
                        conversion_factor = EXCLUDED.conversion_factor,
                        saman_unit = EXCLUDED.saman_unit,
                        confirmed_by = EXCLUDED.confirmed_by,
                        confirmed_at = NOW()`,
          [
            branchId,
            instId,
            periodId,
            row.samanTafsiliId,
            row.samanCode,
            row.samanName,
            row.erpItemId,
            row.erpItemName,
            conversionFactor,
            row.samanUnit,
            actorName,
          ]
        );
      }
    } else {
      localImportLedger.push({
        id: ledgerId,
        branchId,
        periodId,
        installationId: instId,
        sourceKey,
        stagingId: row.stagingId ?? null,
        sanadCode: row.sanadCode,
        radifSerial: row.radifSerial,
        erpPurchaseInvoiceId: created.invoice.id,
        erpPurchaseDocNo: created.invoice.docNo,
        erpItemId: row.erpItemId,
        samanQty,
        conversionFactor,
        convertedErpQty,
        totalAmountRial,
        importedBy: actorName,
        importedAt: new Date().toISOString(),
      });
    }

    imported.push({
      sourceKey,
      docNo: created.invoice.docNo,
      invoiceId: created.invoice.id,
      convertedQty: convertedErpQty,
    });
  }

  return { imported, skipped };
}
