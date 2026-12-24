/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Configurable Atomic Document Numbering & Cross-Reference Re-sequencing Panel.
 * Covers all 20 ERP sections (both Server-backed transactional documents and Client-backed catalogs/orders)
 * with chronological re-sequencing and automatic cross-reference cascade.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  FolderTree,
  Hash,
  RefreshCw,
  Save,
  ShieldCheck,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  ERP_DOCUMENT_CATEGORY_LABELS_FA,
  ERP_DOCUMENT_STORAGE_KIND,
  ERP_DOCUMENT_TYPE_CATEGORY,
  ERP_DOCUMENT_TYPE_LABELS_FA,
  formatDocumentNumber,
  type ErpDocSequenceConfig,
  type ErpDocumentCategory,
  type ErpDocumentType,
  type ErpResequenceResult,
  type ErpResequenceSample,
} from '../../shared/erpSuite';
import {
  applyClientDocCascadeApi,
  fetchDocSequenceConfigs,
  resequenceDocumentsApi,
  saveDocSequenceConfigApi,
  syncAllServerDocSequencesFromLiveDataApi,
  syncClientDocSequenceLastValueApi,
} from '../../services/erpSuiteService';
import {
  computeMaxDocSeqNumber,
  invalidateDocNumberingCache,
  primeDocNumberingCache,
} from '../../services/documentNumberingClient';
import { toEnglishDigits, toPersianDigits } from '../../utils/persianUtils';
import { ErpButton, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';
import { CoaNumberingSettingsSection } from './CoaNumberingSettingsSection';

interface Props {
  db?: AppDatabase;
  onUpdateDb?: (updated: AppDatabase) => void;
  activeBranchId: string;
  activePeriodId: string;
  canApprove: boolean;
  onCoaChanged?: () => Promise<void>;
}

type FilterMode = 'all' | 'server' | 'client' | ErpDocumentCategory;

interface ClientDocChange {
  id: string;
  oldNo: string;
  newNo: string;
}

function getClientCollectionMaxSeq(
  db: AppDatabase,
  activePeriodId: string,
  docType: ErpDocumentType,
  branchId?: string
): number | null {
  switch (docType) {
    case 'item_catalog':
      return computeMaxDocSeqNumber(docType, activePeriodId, (db.items || []).filter((x) => x.periodId === activePeriodId).map((x) => x.code), branchId);
    case 'product_catalog':
      return computeMaxDocSeqNumber(docType, activePeriodId, (db.products || []).filter((x) => x.periodId === activePeriodId).map((x) => x.code), branchId);
    case 'customer_profile':
      return computeMaxDocSeqNumber(docType, activePeriodId, (db.customers || []).filter((x) => x.periodId === activePeriodId).map((x) => x.code), branchId);
    case 'supplier_profile':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.suppliers || []).filter((x) => x.periodId === activePeriodId).map((x) => x.code || x.accountingCode),
        branchId
      );
    case 'customer_order':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.customerProductionOrders || []).filter((x) => x.periodId === activePeriodId).map((x) => x.orderNumber),
        branchId
      );
    case 'procurement_order':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.procurementOrders || []).filter((x) => x.periodId === activePeriodId).map((x) => x.orderNo),
        branchId
      );
    case 'treasury_receipt':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.treasuryReceipts || []).filter((x) => x.periodId === activePeriodId).map((x) => x.receiptNo),
        branchId
      );
    case 'treasury_payment':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.treasuryPayments || []).filter((x) => x.periodId === activePeriodId).map((x) => x.paymentNo),
        branchId
      );
    case 'treasury_barter':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.barterTransactions || []).filter((x) => x.periodId === activePeriodId).map((x) => x.barterNo),
        branchId
      );
    case 'treasury_barter_contract':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.barterTransactions || []).filter((x) => x.periodId === activePeriodId).map((x) => x.contractNo),
        branchId
      );
    case 'treasury_settlement':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.counterpartySettlements || []).filter((x) => x.periodId === activePeriodId).map((x) => x.settlementNo),
        branchId
      );
    case 'treasury_shift_closeout':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.cashierShiftCloseouts || []).filter((x) => x.periodId === activePeriodId).map((x) => x.closeoutNo),
        branchId
      );
    case 'treasury_cash_drawer':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.cashDrawers || []).filter((x) => !x.periodId || x.periodId === activePeriodId).map((x) => x.code),
        branchId
      );
    case 'treasury_cashier':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.cashiers || []).filter((x) => !x.periodId || x.periodId === activePeriodId).map((x) => x.code),
        branchId
      );
    case 'daily_production_order':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.dailyDepartmentOrders || []).filter((x) => x.periodId === activePeriodId).map((x) => x.orderNumber),
        branchId
      );
    case 'personnel_code':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.personnel || []).filter((x) => x.periodId === activePeriodId).map((x) => x.employeeCode),
        branchId
      );
    case 'personnel_settlement':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.personnelSettlements || []).filter((x) => x.periodId === activePeriodId).map((x) => x.settlementNo),
        branchId
      );
    case 'stock_count_audit':
      return computeMaxDocSeqNumber(
        docType,
        activePeriodId,
        (db.stockCountAudits || []).filter((x) => x.periodId === activePeriodId).map((x) => x.auditNo),
        branchId
      );
    default:
      return null;
  }
}

function buildClientResequencePlan(
  db: AppDatabase,
  activePeriodId: string,
  docType: ErpDocumentType,
  cfg: { prefix: string; separator: string; padLength: number; startNumber: number }
): {
  result: ErpResequenceResult;
  changes: ClientDocChange[];
  applyToDb: () => AppDatabase;
} {
  const { prefix, separator, padLength, startNumber } = cfg;

  const makeNo = (idx: number) =>
    formatDocumentNumber({ prefix, separator, padLength, sequenceNumber: startNumber + idx });

  const oldToNew = new Map<string, string>();
  const changes: ClientDocChange[] = [];
  const samples: ErpResequenceSample[] = [];
  const cascadedTargets: string[] = [];
  let affectedCount = 0;
  let cascadedRefsCount = 0;
  let totalCount = 0;

  if (docType === 'item_catalog') {
    const list = (db.items || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.id).localeCompare(String(b.code || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((it, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(it.code || '');
      idToNew.set(it.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: it.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: it.id, oldNo, newNo: nextNo });
    });

    const formulaHits = (db.productFormulas || []).filter(
      (f) =>
        f.periodId === activePeriodId &&
        ((f.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || ''))) ||
          (f.batchSpec?.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || ''))))
    ).length;
    if (formulaHits > 0) {
      cascadedRefsCount += formulaHits;
      cascadedTargets.push(`مواد اولیه فرمول‌ها و دستور پخت (${formulaHits})`);
    }
    const convAuditHits = (db.itemConversionAudits || []).filter(
      (a) => (!a.periodId || a.periodId === activePeriodId) && (idToNew.has(a.itemId) || oldToNew.has(String(a.itemCode || '')))
    ).length;
    if (convAuditHits > 0) {
      cascadedRefsCount += convAuditHits;
      cascadedTargets.push(`تاریخچه تبدیل واحد کالا (${convAuditHits})`);
    }

    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        items: (db.items || []).map((it) =>
          idToNew.has(it.id) ? { ...it, code: idToNew.get(it.id)! } : it
        ),
        productFormulas: (db.productFormulas || []).map((f) => {
          if (f.periodId !== activePeriodId) return f;
          const mainChanged = (f.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || '')));
          const batchChanged = (f.batchSpec?.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || '')));
          if (!mainChanged && !batchChanged) return f;
          return {
            ...f,
            ingredients: mainChanged
              ? (f.ingredients || []).map((ing) =>
                  oldToNew.has(String(ing.rawMaterialId || ''))
                    ? { ...ing, rawMaterialId: oldToNew.get(String(ing.rawMaterialId))! }
                    : ing
                )
              : f.ingredients,
            batchSpec:
              f.batchSpec && batchChanged
                ? {
                    ...f.batchSpec,
                    ingredients: (f.batchSpec.ingredients || []).map((ing) =>
                      oldToNew.has(String(ing.rawMaterialId || ''))
                        ? { ...ing, rawMaterialId: oldToNew.get(String(ing.rawMaterialId))! }
                        : ing
                    ),
                  }
                : f.batchSpec,
          };
        }),
        itemConversionAudits: (db.itemConversionAudits || []).map((a) => {
          if (a.periodId && a.periodId !== activePeriodId) return a;
          const nw = idToNew.get(a.itemId) || (a.itemCode ? oldToNew.get(a.itemCode) : undefined);
          return nw && a.itemCode !== nw ? { ...a, itemCode: nw } : a;
        }),
      }),
    };
  }

  if (docType === 'product_catalog') {
    const list = (db.products || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.id).localeCompare(String(b.code || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((p, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(p.code || '');
      idToNew.set(p.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: p.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: p.id, oldNo, newNo: nextNo });
    });

    const txHits = (db.salesTransactions || []).filter(
      (t) => t.periodId === activePeriodId && t.productCode && oldToNew.has(t.productCode)
    ).length;
    if (txHits > 0) {
      cascadedRefsCount += txHits;
      cascadedTargets.push(`تراکنش‌های فروش (${txHits})`);
    }
    const formulaProdHits = (db.productFormulas || []).filter(
      (f) =>
        f.periodId === activePeriodId &&
        (oldToNew.has(String(f.productId || '')) ||
          (f.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || ''))) ||
          (f.batchSpec?.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || ''))))
    ).length;
    if (formulaProdHits > 0) {
      cascadedRefsCount += formulaProdHits;
      cascadedTargets.push(`فرمول‌های قیمت تمام‌شده و مواد نیمه‌ساخته WIP (${formulaProdHits})`);
    }
    const dailyOrderHits = (db.dailyDepartmentOrders || []).filter(
      (o) =>
        o.periodId === activePeriodId &&
        (o.items || []).some((it) => idToNew.has(it.productId) || (it.productCode && oldToNew.has(it.productCode)))
    ).length;
    if (dailyOrderHits > 0) {
      cascadedRefsCount += dailyOrderHits;
      cascadedTargets.push(`برنامه‌های تولید روزانه (${dailyOrderHits})`);
    }
    const surplusHits = (db.endOfDaySurplusRecords || []).filter(
      (s) => s.periodId === activePeriodId && (idToNew.has(s.productId) || (s.productCode && oldToNew.has(s.productCode)))
    ).length;
    if (surplusHits > 0) {
      cascadedRefsCount += surplusHits;
      cascadedTargets.push(`سوابق مازاد پایان روز (${surplusHits})`);
    }

    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        products: (db.products || []).map((p) =>
          idToNew.has(p.id) ? { ...p, code: idToNew.get(p.id)! } : p
        ),
        salesTransactions: (db.salesTransactions || []).map((t) =>
          t.periodId === activePeriodId && t.productCode && oldToNew.has(t.productCode)
            ? { ...t, productCode: oldToNew.get(t.productCode)! }
            : t
        ),
        productFormulas: (db.productFormulas || []).map((f) => {
          if (f.periodId !== activePeriodId) return f;
          const prodChanged = oldToNew.has(String(f.productId || ''));
          const ingChanged = (f.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || '')));
          const batchChanged = (f.batchSpec?.ingredients || []).some((ing) => oldToNew.has(String(ing.rawMaterialId || '')));
          if (!prodChanged && !ingChanged && !batchChanged) return f;
          return {
            ...f,
            productId: prodChanged ? oldToNew.get(String(f.productId))! : f.productId,
            ingredients: ingChanged
              ? (f.ingredients || []).map((ing) =>
                  oldToNew.has(String(ing.rawMaterialId || ''))
                    ? { ...ing, rawMaterialId: oldToNew.get(String(ing.rawMaterialId))! }
                    : ing
                )
              : f.ingredients,
            batchSpec:
              f.batchSpec && batchChanged
                ? {
                    ...f.batchSpec,
                    ingredients: (f.batchSpec.ingredients || []).map((ing) =>
                      oldToNew.has(String(ing.rawMaterialId || ''))
                        ? { ...ing, rawMaterialId: oldToNew.get(String(ing.rawMaterialId))! }
                        : ing
                    ),
                  }
                : f.batchSpec,
          };
        }),
        dailyDepartmentOrders: (db.dailyDepartmentOrders || []).map((o) => {
          if (o.periodId !== activePeriodId) return o;
          const anyHit = (o.items || []).some(
            (it) => idToNew.has(it.productId) || (it.productCode && oldToNew.has(it.productCode))
          );
          if (!anyHit) return o;
          return {
            ...o,
            items: (o.items || []).map((it) => {
              const nw = idToNew.get(it.productId) || (it.productCode ? oldToNew.get(it.productCode) : undefined);
              return nw && it.productCode !== nw ? { ...it, productCode: nw } : it;
            }),
          };
        }),
        endOfDaySurplusRecords: (db.endOfDaySurplusRecords || []).map((s) => {
          if (s.periodId !== activePeriodId) return s;
          const nw = idToNew.get(s.productId) || (s.productCode ? oldToNew.get(s.productCode) : undefined);
          return nw && s.productCode !== nw ? { ...s, productCode: nw } : s;
        }),
      }),
    };
  }

  if (docType === 'customer_profile') {
    const list = (db.customers || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.id).localeCompare(String(b.code || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((c, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(c.code || '');
      idToNew.set(c.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: c.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: c.id, oldNo, newNo: nextNo });
    });

    const txHits = (db.salesTransactions || []).filter(
      (t) => t.periodId === activePeriodId && t.customerCode && oldToNew.has(t.customerCode)
    ).length;
    if (txHits > 0) {
      cascadedRefsCount += txHits;
      cascadedTargets.push(`تراکنش‌های فروش (${txHits})`);
    }

    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        customers: (db.customers || []).map((c) =>
          idToNew.has(c.id) ? { ...c, code: idToNew.get(c.id)! } : c
        ),
        salesTransactions: (db.salesTransactions || []).map((t) =>
          t.periodId === activePeriodId && t.customerCode && oldToNew.has(t.customerCode)
            ? { ...t, customerCode: oldToNew.get(t.customerCode)! }
            : t
        ),
      }),
    };
  }

  if (docType === 'supplier_profile') {
    const list = (db.suppliers || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.accountingCode || a.id).localeCompare(String(b.code || b.accountingCode || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((s, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(s.code || s.accountingCode || '');
      idToNew.set(s.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: s.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: s.id, oldNo, newNo: nextNo });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        suppliers: (db.suppliers || []).map((s) =>
          idToNew.has(s.id) ? { ...s, code: idToNew.get(s.id)! } : s
        ),
      }),
    };
  }

  if (docType === 'customer_order') {
    const list = (db.customerProductionOrders || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.orderDate}|${a.id}`.localeCompare(`${b.orderDate}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((o, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(o.orderNumber || '');
      idToNew.set(o.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: o.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: o.id, oldNo, newNo: nextNo, date: o.orderDate });
    });

    const receiptHits = (db.treasuryReceipts || []).filter(
      (r) => r.periodId === activePeriodId && r.description && [...oldToNew.keys()].some((k) => r.description?.includes(k))
    ).length;
    if (receiptHits > 0) {
      cascadedRefsCount += receiptHits;
      cascadedTargets.push(`توضیحات دریافت‌های خزانه‌داری (${receiptHits})`);
    }

    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        customerProductionOrders: (db.customerProductionOrders || []).map((o) =>
          idToNew.has(o.id) ? { ...o, orderNumber: idToNew.get(o.id)! } : o
        ),
        treasuryReceipts: (db.treasuryReceipts || []).map((r) => {
          if (r.periodId !== activePeriodId || !r.description) return r;
          let desc = r.description;
          oldToNew.forEach((nw, old) => {
            if (desc.includes(old)) desc = desc.split(old).join(nw);
          });
          return desc !== r.description ? { ...r, description: desc } : r;
        }),
      }),
    };
  }

  if (docType === 'procurement_order') {
    const list = (db.procurementOrders || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.orderDate}|${a.id}`.localeCompare(`${b.orderDate}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((o, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(o.orderNo || '');
      idToNew.set(o.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: o.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: o.id, oldNo, newNo: nextNo, date: o.orderDate });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        procurementOrders: (db.procurementOrders || []).map((o) =>
          idToNew.has(o.id) ? { ...o, orderNo: idToNew.get(o.id)! } : o
        ),
      }),
    };
  }

  if (docType === 'treasury_receipt') {
    const list = (db.treasuryReceipts || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.time || ''}|${a.id}`.localeCompare(`${b.date}|${b.time || ''}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((r, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(r.receiptNo || '');
      idToNew.set(r.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: r.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: r.id, oldNo, newNo: nextNo, date: r.date });
    });
    const orderHits = (db.customerProductionOrders || []).filter(
      (o) =>
        o.periodId === activePeriodId &&
        ((o.treasuryReceiptId && idToNew.has(o.treasuryReceiptId)) ||
          (o.treasuryReceiptNo && oldToNew.has(o.treasuryReceiptNo)))
    ).length;
    if (orderHits > 0) {
      cascadedRefsCount += orderHits;
      cascadedTargets.push(`سفارش‌های تولید مشتری (${orderHits})`);
    }
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        treasuryReceipts: (db.treasuryReceipts || []).map((r) =>
          idToNew.has(r.id) ? { ...r, receiptNo: idToNew.get(r.id)! } : r
        ),
        customerProductionOrders: (db.customerProductionOrders || []).map((o) => {
          if (o.periodId !== activePeriodId) return o;
          const nw =
            (o.treasuryReceiptId ? idToNew.get(o.treasuryReceiptId) : undefined) ||
            (o.treasuryReceiptNo ? oldToNew.get(o.treasuryReceiptNo) : undefined);
          return nw && o.treasuryReceiptNo !== nw ? { ...o, treasuryReceiptNo: nw } : o;
        }),
      }),
    };
  }

  if (docType === 'treasury_payment') {
    const list = (db.treasuryPayments || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.time || ''}|${a.id}`.localeCompare(`${b.date}|${b.time || ''}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((p, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(p.paymentNo || '');
      idToNew.set(p.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: p.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: p.id, oldNo, newNo: nextNo, date: p.date });
    });
    const chequeHits = (db.chequeLeaves || []).filter(
      (l) => (l.paymentId && idToNew.has(l.paymentId)) || (l.paymentNo && oldToNew.has(l.paymentNo))
    ).length;
    if (chequeHits > 0) {
      cascadedRefsCount += chequeHits;
      cascadedTargets.push(`برگه‌های چک صادرشده (${chequeHits})`);
    }
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => ({
        ...db,
        treasuryPayments: (db.treasuryPayments || []).map((p) =>
          idToNew.has(p.id) ? { ...p, paymentNo: idToNew.get(p.id)! } : p
        ),
        chequeLeaves: (db.chequeLeaves || []).map((l) => {
          const nw =
            (l.paymentId ? idToNew.get(l.paymentId) : undefined) ||
            (l.paymentNo ? oldToNew.get(l.paymentNo) : undefined);
          return nw && l.paymentNo !== nw ? { ...l, paymentNo: nw } : l;
        }),
      }),
    };
  }

  if (docType === 'treasury_barter') {
    const list = (db.barterTransactions || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((b, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(b.barterNo || '');
      idToNew.set(b.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: b.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: b.id, oldNo, newNo: nextNo, date: b.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        barterTransactions: (db.barterTransactions || []).map((b) =>
          idToNew.has(b.id) ? { ...b, barterNo: idToNew.get(b.id)! } : b
        ),
      }),
    };
  }

  if (docType === 'treasury_barter_contract') {
    const list = (db.barterTransactions || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((b, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(b.contractNo || '');
      idToNew.set(b.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: b.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: b.id, oldNo, newNo: nextNo, date: b.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        barterTransactions: (db.barterTransactions || []).map((b) =>
          idToNew.has(b.id) ? { ...b, contractNo: idToNew.get(b.id)! } : b
        ),
      }),
    };
  }

  if (docType === 'treasury_settlement') {
    const list = (db.counterpartySettlements || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((s, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(s.settlementNo || '');
      idToNew.set(s.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: s.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: s.id, oldNo, newNo: nextNo, date: s.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        counterpartySettlements: (db.counterpartySettlements || []).map((s) =>
          idToNew.has(s.id) ? { ...s, settlementNo: idToNew.get(s.id)! } : s
        ),
      }),
    };
  }

  if (docType === 'treasury_shift_closeout') {
    const list = (db.cashierShiftCloseouts || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((c, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(c.closeoutNo || '');
      idToNew.set(c.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: c.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: c.id, oldNo, newNo: nextNo, date: c.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        cashierShiftCloseouts: (db.cashierShiftCloseouts || []).map((c) =>
          idToNew.has(c.id) ? { ...c, closeoutNo: idToNew.get(c.id)! } : c
        ),
      }),
    };
  }

  if (docType === 'treasury_cash_drawer') {
    const list = (db.cashDrawers || [])
      .filter((x) => !x.periodId || x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.id).localeCompare(String(b.code || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((d, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(d.code || '');
      idToNew.set(d.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: d.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: d.id, oldNo, newNo: nextNo });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        cashDrawers: (db.cashDrawers || []).map((d) =>
          idToNew.has(d.id) ? { ...d, code: idToNew.get(d.id)! } : d
        ),
      }),
    };
  }

  if (docType === 'treasury_cashier') {
    const list = (db.cashiers || [])
      .filter((x) => !x.periodId || x.periodId === activePeriodId)
      .sort((a, b) => String(a.code || a.id).localeCompare(String(b.code || b.id)));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((c, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(c.code || '');
      idToNew.set(c.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: c.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: c.id, oldNo, newNo: nextNo });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        cashiers: (db.cashiers || []).map((c) =>
          idToNew.has(c.id) ? { ...c, code: idToNew.get(c.id)! } : c
        ),
      }),
    };
  }

  if (docType === 'daily_production_order') {
    const list = (db.dailyDepartmentOrders || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((o, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(o.orderNumber || '');
      idToNew.set(o.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: o.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: o.id, oldNo, newNo: nextNo, date: o.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        dailyDepartmentOrders: (db.dailyDepartmentOrders || []).map((o) =>
          idToNew.has(o.id) ? { ...o, orderNumber: idToNew.get(o.id)! } : o
        ),
      }),
    };
  }

  if (docType === 'personnel_code') {
    const normalizeYmd = (raw?: string): string => {
      const cleaned = toEnglishDigits(String(raw || '')).trim().replace(/[-.]/g, '/');
      if (!cleaned) return '';
      const m = cleaned.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})/);
      if (!m) return cleaned;
      return `${m[1]}/${m[2].padStart(2, '0')}/${m[3].padStart(2, '0')}`;
    };

    const earliestContractStartByEmpCode = new Map<string, string>();
    for (const c of db.personnelContracts || []) {
      if (c.periodId !== activePeriodId) continue;
      const empCode = toEnglishDigits(String(c.employeeCode || '')).trim();
      const startYmd = normalizeYmd(c.contractStartDate);
      if (!empCode || !startYmd) continue;
      const prev = earliestContractStartByEmpCode.get(empCode);
      if (!prev || startYmd < prev) {
        earliestContractStartByEmpCode.set(empCode, startYmd);
      }
    }

    const resolveEntryDate = (p: (typeof db.personnel)[number]): string => {
      const direct = normalizeYmd(p.entryDate || p.personnel?.entryDate);
      if (direct) return direct;
      const empContractStart = normalizeYmd(p.contractStartDate || p.personnel?.contractStartDate);
      if (empContractStart) return empContractStart;
      const empCode = toEnglishDigits(String(p.employeeCode || '')).trim();
      return (empCode && earliestContractStartByEmpCode.get(empCode)) || '';
    };

    const compareAttendanceCode = (rawA?: string, rawB?: string): number => {
      const attA = toEnglishDigits(String(rawA || '')).trim();
      const attB = toEnglishDigits(String(rawB || '')).trim();
      if (!attA && !attB) return 0;
      if (!attA) return 1;
      if (!attB) return -1;
      const tokA = attA.split(/[,،\s/|-]+/).find(Boolean) || attA;
      const tokB = attB.split(/[,،\s/|-]+/).find(Boolean) || attB;
      const isNumA = /^\d+$/.test(tokA);
      const isNumB = /^\d+$/.test(tokB);
      if (isNumA && isNumB) {
        const diff = Number(tokA) - Number(tokB);
        if (diff !== 0) return diff;
      }
      const primaryCmp = tokA.localeCompare(tokB, 'en', { numeric: true });
      if (primaryCmp !== 0) return primaryCmp;
      return attA.localeCompare(attB, 'en', { numeric: true });
    };

    const list = (db.personnel || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => {
        const attCmp = compareAttendanceCode(
          a.attendanceCode || a.personnel?.attendanceCode,
          b.attendanceCode || b.personnel?.attendanceCode
        );
        if (attCmp !== 0) return attCmp;

        const dateA = resolveEntryDate(a);
        const dateB = resolveEntryDate(b);
        if (dateA && !dateB) return -1;
        if (!dateA && dateB) return 1;
        if (dateA && dateB) {
          const dateCmp = dateA.localeCompare(dateB, 'en');
          if (dateCmp !== 0) return dateCmp;
        }

        const codeA = toEnglishDigits(String(a.employeeCode || '')).trim();
        const codeB = toEnglishDigits(String(b.employeeCode || '')).trim();
        const codeCmp = codeA.localeCompare(codeB, 'en', { numeric: true });
        if (codeCmp !== 0) return codeCmp;

        return String(a.id || '').localeCompare(String(b.id || ''), 'en', { numeric: true });
      });
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((p, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(p.employeeCode || '');
      const entryDate = resolveEntryDate(p);
      idToNew.set(p.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: p.id, oldNo, newNo: nextNo });
        if (oldNo) oldToNew.set(oldNo, nextNo);
      }
      if (samples.length < 15) samples.push({ id: p.id, oldNo, newNo: nextNo, date: entryDate || undefined });
    });
    const remapCodeMap = <T,>(rec: Record<string, T> | undefined): { next: Record<string, T> | undefined; hits: number } => {
      if (!rec) return { next: rec, hits: 0 };
      let hits = 0;
      const next: Record<string, T> = {};
      for (const [k, v] of Object.entries(rec)) {
        if (oldToNew.has(k)) {
          hits++;
          next[oldToNew.get(k)!] = v;
        } else if (!(k in next)) {
          next[k] = v;
        }
      }
      return { next: hits > 0 ? next : rec, hits };
    };

    const contractHits = (db.personnelContracts || []).filter((c) => c.periodId === activePeriodId && oldToNew.has(String(c.employeeCode || ''))).length;
    const allocHits = (db.personnelAllocations || []).filter((a) => a.periodId === activePeriodId && oldToNew.has(String(a.employeeCode || ''))).length;
    const settleHits = (db.personnelSettlements || []).filter((s) => s.periodId === activePeriodId && oldToNew.has(String(s.employeeCode || ''))).length;
    const payrollItemHits = (db.payrollItems || []).filter((p) => p.periodId === activePeriodId && oldToNew.has(String(p.employeeCode || ''))).length;
    const shiftAssignHits = (db.shiftAssignments || []).filter(
      (s) =>
        s.periodId === activePeriodId &&
        (oldToNew.has(String(s.employeeCode || '')) ||
          (s.substitutedEmployeeCode ? oldToNew.has(String(s.substitutedEmployeeCode)) : false))
    ).length;
    const shiftSchemeHits = (db.shiftSchemes || []).filter(
      (s) =>
        s.periodId === activePeriodId &&
        ((s.shiftAssignments || []).some(
          (sa) =>
            oldToNew.has(String(sa.employeeCode || '')) ||
            (sa.substitutedEmployeeCode ? oldToNew.has(String(sa.substitutedEmployeeCode)) : false)
        ) ||
          remapCodeMap(s.personnelCapabilities).hits > 0)
    ).length;
    const capHits =
      remapCodeMap(db.personnelCapabilities).hits +
      remapCodeMap(db.personnelCapabilitiesByPeriod?.[activePeriodId]).hits;
    const manualOverridePrefix = `${activePeriodId}_`;
    const manualOverrideHits = Object.entries(db.payrollManualOverrides || {}).reduce((sum, [mKey, ov]) => {
      if (!mKey.startsWith(manualOverridePrefix) || !ov) return sum;
      return (
        sum +
        remapCodeMap(ov.workDays).hits +
        remapCodeMap(ov.insuranceDays).hits +
        remapCodeMap(ov.normalMgmtDeductions).hits
      );
    }, 0);

    if (contractHits > 0) {
      cascadedRefsCount += contractHits;
      cascadedTargets.push(`قراردادهای پرسنل (${contractHits})`);
    }
    if (allocHits > 0) {
      cascadedRefsCount += allocHits;
      cascadedTargets.push(`تخصیص بخش‌های پرسنل (${allocHits})`);
    }
    if (settleHits > 0) {
      cascadedRefsCount += settleHits;
      cascadedTargets.push(`اسناد تسویه پرسنل (${settleHits})`);
    }
    if (payrollItemHits > 0) {
      cascadedRefsCount += payrollItemHits;
      cascadedTargets.push(`اقلام لیست حقوق (${payrollItemHits})`);
    }
    if (shiftAssignHits > 0) {
      cascadedRefsCount += shiftAssignHits;
      cascadedTargets.push(`انتساب شیفت‌های کاری (${shiftAssignHits})`);
    }
    if (shiftSchemeHits > 0) {
      cascadedRefsCount += shiftSchemeHits;
      cascadedTargets.push(`الگوهای شیفت و مهارت‌ها (${shiftSchemeHits})`);
    }
    if (capHits > 0) {
      cascadedRefsCount += capHits;
      cascadedTargets.push(`مهارت‌های شغلی پرسنل (${capHits})`);
    }
    if (manualOverrideHits > 0) {
      cascadedRefsCount += manualOverrideHits;
      cascadedTargets.push(`تنظیمات دستی کارکرد حقوق (${manualOverrideHits})`);
    }

    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets,
      },
      changes,
      applyToDb: () => {
        const nextCaps = remapCodeMap(db.personnelCapabilities).next;
        const nextCapsByPeriod = db.personnelCapabilitiesByPeriod
          ? {
              ...db.personnelCapabilitiesByPeriod,
              ...(db.personnelCapabilitiesByPeriod[activePeriodId]
                ? { [activePeriodId]: remapCodeMap(db.personnelCapabilitiesByPeriod[activePeriodId]).next || {} }
                : {}),
            }
          : db.personnelCapabilitiesByPeriod;
        const nextManualOverrides = db.payrollManualOverrides
          ? Object.fromEntries(
              Object.entries(db.payrollManualOverrides).map(([mKey, ov]) => {
                if (!mKey.startsWith(manualOverridePrefix) || !ov) return [mKey, ov];
                return [
                  mKey,
                  {
                    ...ov,
                    workDays: ov.workDays ? remapCodeMap(ov.workDays).next : ov.workDays,
                    insuranceDays: ov.insuranceDays ? remapCodeMap(ov.insuranceDays).next : ov.insuranceDays,
                    normalMgmtDeductions: ov.normalMgmtDeductions
                      ? remapCodeMap(ov.normalMgmtDeductions).next
                      : ov.normalMgmtDeductions,
                  },
                ];
              })
            )
          : db.payrollManualOverrides;

        return {
          ...db,
          personnel: (db.personnel || []).map((p) =>
            idToNew.has(p.id) ? { ...p, employeeCode: idToNew.get(p.id)! } : p
          ),
          personnelContracts: (db.personnelContracts || []).map((c) =>
            c.periodId === activePeriodId && oldToNew.has(String(c.employeeCode || ''))
              ? { ...c, employeeCode: oldToNew.get(String(c.employeeCode))! }
              : c
          ),
          personnelAllocations: (db.personnelAllocations || []).map((a) =>
            a.periodId === activePeriodId && oldToNew.has(String(a.employeeCode || ''))
              ? { ...a, employeeCode: oldToNew.get(String(a.employeeCode))! }
              : a
          ),
          personnelSettlements: (db.personnelSettlements || []).map((s) =>
            s.periodId === activePeriodId && oldToNew.has(String(s.employeeCode || ''))
              ? { ...s, employeeCode: oldToNew.get(String(s.employeeCode))! }
              : s
          ),
          payrollItems: (db.payrollItems || []).map((p) =>
            p.periodId === activePeriodId && oldToNew.has(String(p.employeeCode || ''))
              ? { ...p, employeeCode: oldToNew.get(String(p.employeeCode))! }
              : p
          ),
          shiftAssignments: (db.shiftAssignments || []).map((s) => {
            if (s.periodId !== activePeriodId) return s;
            const nextEmp = oldToNew.get(String(s.employeeCode || ''));
            const nextSub = s.substitutedEmployeeCode ? oldToNew.get(String(s.substitutedEmployeeCode)) : undefined;
            if (!nextEmp && !nextSub) return s;
            return {
              ...s,
              ...(nextEmp ? { employeeCode: nextEmp } : {}),
              ...(nextSub ? { substitutedEmployeeCode: nextSub } : {}),
            };
          }),
          shiftSchemes: (db.shiftSchemes || []).map((s) => {
            if (s.periodId !== activePeriodId) return s;
            const capRes = remapCodeMap(s.personnelCapabilities);
            const hasAssignHit = (s.shiftAssignments || []).some(
              (sa) =>
                oldToNew.has(String(sa.employeeCode || '')) ||
                (sa.substitutedEmployeeCode ? oldToNew.has(String(sa.substitutedEmployeeCode)) : false)
            );
            if (!hasAssignHit && capRes.hits === 0) return s;
            return {
              ...s,
              shiftAssignments: hasAssignHit
                ? (s.shiftAssignments || []).map((sa) => {
                    const nextEmp = oldToNew.get(String(sa.employeeCode || ''));
                    const nextSub = sa.substitutedEmployeeCode
                      ? oldToNew.get(String(sa.substitutedEmployeeCode))
                      : undefined;
                    if (!nextEmp && !nextSub) return sa;
                    return {
                      ...sa,
                      ...(nextEmp ? { employeeCode: nextEmp } : {}),
                      ...(nextSub ? { substitutedEmployeeCode: nextSub } : {}),
                    };
                  })
                : s.shiftAssignments,
              personnelCapabilities: capRes.next,
            };
          }),
          personnelCapabilities: nextCaps,
          personnelCapabilitiesByPeriod: nextCapsByPeriod,
          payrollManualOverrides: nextManualOverrides,
        };
      },
    };
  }

  if (docType === 'personnel_settlement') {
    const list = (db.personnelSettlements || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.settlementDate}|${a.id}`.localeCompare(`${b.settlementDate}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((s, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(s.settlementNo || '');
      idToNew.set(s.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: s.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: s.id, oldNo, newNo: nextNo, date: s.settlementDate });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        personnelSettlements: (db.personnelSettlements || []).map((s) =>
          idToNew.has(s.id) ? { ...s, settlementNo: idToNew.get(s.id)! } : s
        ),
      }),
    };
  }

  if (docType === 'stock_count_audit') {
    const list = (db.stockCountAudits || [])
      .filter((x) => x.periodId === activePeriodId)
      .sort((a, b) => `${a.date}|${a.id}`.localeCompare(`${b.date}|${b.id}`));
    totalCount = list.length;
    const idToNew = new Map<string, string>();
    list.forEach((a, i) => {
      const nextNo = makeNo(i);
      const oldNo = String(a.auditNo || '');
      idToNew.set(a.id, nextNo);
      if (oldNo !== nextNo) {
        affectedCount++;
        changes.push({ id: a.id, oldNo, newNo: nextNo });
      }
      if (samples.length < 15) samples.push({ id: a.id, oldNo, newNo: nextNo, date: a.date });
    });
    return {
      result: {
        docType,
        dryRun: true,
        affectedCount,
        cascadedRefsCount: 0,
        newLastValue: totalCount > 0 ? startNumber + totalCount - 1 : 0,
        previewSamples: samples,
        cascadedTargets: [],
      },
      changes,
      applyToDb: () => ({
        ...db,
        stockCountAudits: (db.stockCountAudits || []).map((a) =>
          idToNew.has(a.id) ? { ...a, auditNo: idToNew.get(a.id)! } : a
        ),
      }),
    };
  }

  return {
    result: {
      docType,
      dryRun: true,
      affectedCount: 0,
      cascadedRefsCount: 0,
      newLastValue: 0,
      previewSamples: [],
      cascadedTargets: [],
    },
    changes: [],
    applyToDb: () => db,
  };
}

export const DocumentNumberingSettingsPanel: React.FC<Props> = ({
  db,
  onUpdateDb,
  activeBranchId,
  activePeriodId,
  canApprove,
  onCoaChanged,
}) => {
  const feedback = useErpFeedback();
  const [sectionTab, setSectionTab] = useState<'documents' | 'coa'>('documents');
  const [configs, setConfigs] = useState<ErpDocSequenceConfig[]>([]);
  const [drafts, setDrafts] = useState<Record<string, ErpDocSequenceConfig>>({});
  const [loading, setLoading] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [filterMode, setFilterMode] = useState<FilterMode>('all');

  // Re-sequencing modal & existing-document update state
  const [quickReseqType, setQuickReseqType] = useState<ErpDocumentType>('purchase_invoice');
  const [reseqPreview, setReseqPreview] = useState<ErpResequenceResult | null>(null);
  const [reseqLoadingType, setReseqLoadingType] = useState<ErpDocumentType | null>(null);
  const [reseqCommitting, setReseqCommitting] = useState(false);
  const [applyToExistingOnSave, setApplyToExistingOnSave] = useState(true);
  const [bulkApplyingAll, setBulkApplyingAll] = useState(false);
  const [syncingCounters, setSyncingCounters] = useState(false);

  const loadConfigs = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchDocSequenceConfigs(activePeriodId, activeBranchId);
      setConfigs(res.configs || []);
      primeDocNumberingCache(activePeriodId, res.configs || [], activeBranchId);
      const map: Record<string, ErpDocSequenceConfig> = {};
      for (const c of res.configs || []) {
        map[c.docType] = { ...c };
      }
      setDrafts(map);
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در دریافت تنظیمات شماره‌گذاری اسناد');
    } finally {
      setLoading(false);
    }
  }, [activeBranchId, activePeriodId, feedback]);

  useEffect(() => {
    void loadConfigs();
  }, [loadConfigs]);

  const filteredConfigs = useMemo(() => {
    if (filterMode === 'all') return configs;
    if (filterMode === 'server' || filterMode === 'client') {
      return configs.filter((c) => ERP_DOCUMENT_STORAGE_KIND[c.docType] === filterMode);
    }
    return configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === filterMode);
  }, [configs, filterMode]);

  const updateDraft = (docType: ErpDocumentType, patch: Partial<ErpDocSequenceConfig>) => {
    setDrafts((prev) => {
      const cur = prev[docType];
      if (!cur) return prev;
      const next = { ...cur, ...patch, padLength: 1 };
      const nextNum = Math.max(next.lastValue + 1, Number(next.startNumber || 1));
      next.nextPreview = formatDocumentNumber({
        prefix: next.prefix,
        separator: next.separator,
        padLength: 1,
        sequenceNumber: nextNum,
      });
      return { ...prev, [docType]: next };
    });
  };

  const handleSave = async (docType: ErpDocumentType) => {
    const d = drafts[docType];
    if (!d) return;
    setSavingKey(docType);
    try {
      const kind = ERP_DOCUMENT_STORAGE_KIND[docType];
      let existingMsg = '';
      let nextPreviewText = '';

      if (applyToExistingOnSave && kind === 'server') {
        const rRes = await resequenceDocumentsApi(
          activePeriodId,
          {
            docType,
            dryRun: false,
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
            scopeMode: d.scopeMode,
          },
          activeBranchId
        );
        if (rRes.result.affectedCount > 0) {
          existingMsg = ` و ${toPersianDigits(rRes.result.affectedCount)} سند و ${toPersianDigits(rRes.result.cascadedRefsCount)} ارجاع اصلاح شد`;
        }
        nextPreviewText = formatDocumentNumber({
          prefix: d.prefix,
          separator: d.separator,
          padLength: 1,
          sequenceNumber: Math.max(rRes.result.newLastValue + 1, Number(d.startNumber || 1)),
        });
      } else {
        if (applyToExistingOnSave && kind === 'client' && db && onUpdateDb) {
          const plan = buildClientResequencePlan(db, activePeriodId, docType, {
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
          });
          await syncClientDocSequenceLastValueApi(
            activePeriodId,
            { docType, lastValue: plan.result.newLastValue },
            activeBranchId
          );
          const res = await saveDocSequenceConfigApi(
            activePeriodId,
            {
              docType,
              prefix: d.prefix,
              separator: d.separator,
              padLength: 1,
              startNumber: Number(d.startNumber || 1),
              scopeMode: d.scopeMode,
              allowReset: true,
            },
            activeBranchId
          );
          let totalPgCascade = 0;
          if (plan.result.affectedCount > 0) {
            onUpdateDb(plan.applyToDb());
          }
          if (plan.changes.length > 0) {
            try {
              const pgCas = await applyClientDocCascadeApi(
                activePeriodId,
                { docType, changes: plan.changes, dryRun: false },
                activeBranchId
              );
              totalPgCascade = pgCas.result?.cascadedRefsCount || 0;
            } catch {
              // ignore non-PG mode
            }
          }
          if (plan.result.affectedCount > 0) {
            existingMsg = ` و ${toPersianDigits(plan.result.affectedCount)} رکورد و ${toPersianDigits(plan.result.cascadedRefsCount + totalPgCascade)} ارجاع اصلاح شد`;
          }
          nextPreviewText = res.config.nextPreview;
        } else {
          const res = await saveDocSequenceConfigApi(
            activePeriodId,
            {
              docType,
              prefix: d.prefix,
              separator: d.separator,
              padLength: 1,
              startNumber: Number(d.startNumber || 1),
              scopeMode: d.scopeMode,
            },
            activeBranchId
          );
          nextPreviewText = res.config.nextPreview;
        }
      }

      feedback.success(
        `سری شماره‌گذاری «${ERP_DOCUMENT_TYPE_LABELS_FA[docType]}» ذخیره شد${existingMsg} (شماره بعدی: ${nextPreviewText}).`
      );
      invalidateDocNumberingCache(activePeriodId, activeBranchId);
      await loadConfigs();
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در ذخیره تنظیمات شماره‌گذاری');
    } finally {
      setSavingKey(null);
    }
  };

  const handleApplyAllExisting = async () => {
    if (!canApprove || configs.length === 0) return;
    setBulkApplyingAll(true);
    try {
      let totalAffected = 0;
      let totalCascaded = 0;
      let workingDb = db;
      let clientDbMutated = false;

      for (const cfg of configs) {
        const d = drafts[cfg.docType] || cfg;
        const kind = ERP_DOCUMENT_STORAGE_KIND[cfg.docType];
        if (kind === 'server') {
          try {
            const res = await resequenceDocumentsApi(
              activePeriodId,
              {
                docType: cfg.docType,
                dryRun: false,
                prefix: d.prefix,
                separator: d.separator,
                padLength: 1,
                startNumber: Number(d.startNumber || 1),
                scopeMode: d.scopeMode,
              },
              activeBranchId
            );
            totalAffected += res.result.affectedCount;
            totalCascaded += res.result.cascadedRefsCount;
          } catch {
            // continue applying remaining sections even if a specific table is empty/absent
          }
        } else if (workingDb && onUpdateDb) {
          const plan = buildClientResequencePlan(workingDb, activePeriodId, cfg.docType, {
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
          });
          if (plan.result.affectedCount > 0) {
            workingDb = plan.applyToDb();
            clientDbMutated = true;
            totalAffected += plan.result.affectedCount;
            totalCascaded += plan.result.cascadedRefsCount;
          }
          if (plan.changes.length > 0) {
            try {
              const pgCas = await applyClientDocCascadeApi(
                activePeriodId,
                { docType: cfg.docType, changes: plan.changes, dryRun: false },
                activeBranchId
              );
              totalCascaded += pgCas.result?.cascadedRefsCount || 0;
            } catch {
              // ignore offline/non-PG
            }
          }
          await syncClientDocSequenceLastValueApi(
            activePeriodId,
            { docType: cfg.docType, lastValue: plan.result.newLastValue },
            activeBranchId
          ).catch(() => undefined);
          await saveDocSequenceConfigApi(
            activePeriodId,
            {
              docType: cfg.docType,
              prefix: d.prefix,
              separator: d.separator,
              padLength: 1,
              startNumber: Number(d.startNumber || 1),
              scopeMode: d.scopeMode,
              allowReset: true,
            },
            activeBranchId
          ).catch(() => undefined);
        }
      }

      if (clientDbMutated && workingDb && onUpdateDb) {
        onUpdateDb(workingDb);
      }

      invalidateDocNumberingCache(activePeriodId, activeBranchId);
      await loadConfigs();
      feedback.success(
        totalAffected > 0
          ? `الگوی شماره‌گذاری روی تمامی اسناد موجود اعمال شد (${toPersianDigits(totalAffected)} سند/رکورد و ${toPersianDigits(totalCascaded)} ارجاع بروزرسانی شد).`
          : 'شماره تمامی اسناد موجود از قبل مطابق الگو بود و شمارنده‌ها همگام‌سازی شدند.'
      );
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در بروزرسانی یکجای اسناد موجود');
    } finally {
      setBulkApplyingAll(false);
    }
  };

  const handleSyncAllCounters = async () => {
    if (!canApprove) return;
    setSyncingCounters(true);
    try {
      let updatedCount = 0;
      const srvRes = await syncAllServerDocSequencesFromLiveDataApi(activePeriodId, activeBranchId);
      const prevByType = new Map(configs.map((c) => [c.docType, c.lastValue]));
      updatedCount += (srvRes.updated || []).filter((u) => u.lastValue !== (prevByType.get(u.docType) ?? -1)).length;

      if (db) {
        for (const cfg of configs) {
          if (ERP_DOCUMENT_STORAGE_KIND[cfg.docType] !== 'client') continue;
          const actualMax = getClientCollectionMaxSeq(db, activePeriodId, cfg.docType, activeBranchId);
          if (actualMax === null) continue;
          if (actualMax !== cfg.lastValue) {
            await syncClientDocSequenceLastValueApi(
              activePeriodId,
              { docType: cfg.docType, lastValue: actualMax },
              activeBranchId
            );
            updatedCount++;
          }
        }
      }

      invalidateDocNumberingCache(activePeriodId, activeBranchId);
      await loadConfigs();
      feedback.success(
        updatedCount > 0
          ? `شمارنده ${toPersianDigits(updatedCount)} بخش با آخرین سند واقعی موجود در سیستم همگام‌سازی شد.`
          : 'تمامی شمارنده‌ها از قبل با آخرین اسناد واقعی موجود همگام هستند.'
      );
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در همگام‌سازی شمارنده‌ها با اسناد واقعی');
    } finally {
      setSyncingCounters(false);
    }
  };

  const handlePreviewResequence = async (docType: ErpDocumentType) => {
    const d = drafts[docType] || configs.find((c) => c.docType === docType);
    if (!d) return;
    setReseqLoadingType(docType);
    try {
      const kind = ERP_DOCUMENT_STORAGE_KIND[docType];
      if (kind === 'server') {
        const res = await resequenceDocumentsApi(
          activePeriodId,
          {
            docType,
            dryRun: true,
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
            scopeMode: d.scopeMode,
          },
          activeBranchId
        );
        setReseqPreview(res.result);
      } else {
        if (!db || !onUpdateDb) {
          feedback.error('دسترسی به پایگاه داده محلی برای مرتب‌سازی این بخش فراهم نیست.');
          return;
        }
        const plan = buildClientResequencePlan(db, activePeriodId, docType, {
          prefix: d.prefix,
          separator: d.separator,
          padLength: 1,
          startNumber: Number(d.startNumber || 1),
        });
        if (plan.changes.length > 0) {
          try {
            const pgCas = await applyClientDocCascadeApi(
              activePeriodId,
              { docType, changes: plan.changes, dryRun: true },
              activeBranchId
            );
            plan.result.cascadedRefsCount += pgCas.result?.cascadedRefsCount || 0;
            if (Array.isArray(pgCas.result?.cascadedTargets) && pgCas.result.cascadedTargets.length > 0) {
              plan.result.cascadedTargets.push(...pgCas.result.cascadedTargets);
            }
          } catch {
            // ignore offline/non-PG
          }
        }
        setReseqPreview(plan.result);
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در پیش‌نمایش مرتب‌سازی شماره‌ها');
    } finally {
      setReseqLoadingType(null);
    }
  };

  const handleCommitResequence = async () => {
    if (!reseqPreview) return;
    const docType = reseqPreview.docType;
    const d = drafts[docType] || configs.find((c) => c.docType === docType);
    if (!d) return;

    setReseqCommitting(true);
    try {
      const kind = ERP_DOCUMENT_STORAGE_KIND[docType];
      if (kind === 'server') {
        const res = await resequenceDocumentsApi(
          activePeriodId,
          {
            docType,
            dryRun: false,
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
            scopeMode: d.scopeMode,
          },
          activeBranchId
        );
        const r = res.result;
        invalidateDocNumberingCache(activePeriodId, activeBranchId);
        feedback.success(
          `مرتب‌سازی «${ERP_DOCUMENT_TYPE_LABELS_FA[docType]}» با موفقیت انجام شد (${toPersianDigits(r.affectedCount)} سند و ${toPersianDigits(r.cascadedRefsCount)} ارجاع مرتبط اصلاح شدند).`
        );
        setReseqPreview(null);
        await loadConfigs();
      } else {
        if (!db || !onUpdateDb) {
          throw new Error('دسترسی به پایگاه داده برای ذخیره تغییرات فراهم نیست.');
        }
        const plan = buildClientResequencePlan(db, activePeriodId, docType, {
          prefix: d.prefix,
          separator: d.separator,
          padLength: 1,
          startNumber: Number(d.startNumber || 1),
        });
        const updatedDb = plan.applyToDb();
        onUpdateDb(updatedDb);

        let totalPgCascade = 0;
        if (plan.changes.length > 0) {
          try {
            const pgCas = await applyClientDocCascadeApi(
              activePeriodId,
              { docType, changes: plan.changes, dryRun: false },
              activeBranchId
            );
            totalPgCascade = pgCas.result?.cascadedRefsCount || 0;
          } catch {
            // ignore offline
          }
        }

        // Sync counter FIRST, then save config
        await syncClientDocSequenceLastValueApi(
          activePeriodId,
          { docType, lastValue: plan.result.newLastValue },
          activeBranchId
        ).catch(() => undefined);
        await saveDocSequenceConfigApi(
          activePeriodId,
          {
            docType,
            prefix: d.prefix,
            separator: d.separator,
            padLength: 1,
            startNumber: Number(d.startNumber || 1),
            scopeMode: d.scopeMode,
            allowReset: true,
          },
          activeBranchId
        ).catch(() => undefined);

        invalidateDocNumberingCache(activePeriodId, activeBranchId);
        feedback.success(
          `مرتب‌سازی «${ERP_DOCUMENT_TYPE_LABELS_FA[docType]}» انجام شد (${toPersianDigits(plan.result.affectedCount)} رکورد و ${toPersianDigits(plan.result.cascadedRefsCount + totalPgCascade)} ارجاع مرتبط بروزرسانی شدند).`
        );
        setReseqPreview(null);
        await loadConfigs();
      }
    } catch (err: any) {
      feedback.error(err?.message || 'خطا در اجرای مرتب‌سازی شماره‌ها');
    } finally {
      setReseqCommitting(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top Section Switcher: Operational Documents vs Accounting CoA (Kol/Moin/Tafsili) */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setSectionTab('documents')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-colors cursor-pointer ${
              sectionTab === 'documents'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <Hash className="w-4 h-4" />
            <span>شماره‌گذاری اسناد و شناسه‌های عملیاتی ({toPersianDigits(configs.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setSectionTab('coa')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-colors cursor-pointer ${
              sectionTab === 'coa'
                ? 'bg-emerald-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            }`}
          >
            <FolderTree className="w-4 h-4" />
            <span>شماره‌گذاری سرفصل‌های کدینگ (کل، معین و تفصیلی)</span>
          </button>
        </div>
      </div>

      {sectionTab === 'coa' ? (
        <CoaNumberingSettingsSection
          activeBranchId={activeBranchId}
          canApprove={canApprove}
          onCoaChanged={onCoaChanged}
        />
      ) : (
        <>
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-xl bg-indigo-50 dark:bg-indigo-500/15 text-indigo-600 dark:text-indigo-400">
            <Hash className="w-5 h-5" />
          </div>
          <div>
            <h3 className="text-sm font-black text-slate-900 dark:text-white">
              شماره‌گذاری یکپارچه، اتمیک و مرتب‌سازی هوشمند اسناد تمامی بخش‌های ERP
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              شماره‌گذاری برای تمامی بخش‌های سیستم (از جمله اسناد واردشده از سپیدار/سامان با حفظ کد ارتباطی مبدا) یکپارچه است. با ابزار «مرتب‌سازی شماره‌ها» تمامی ارجاعات در سایر بخش‌ها نیز همزمان اصلاح و شمارنده‌ها با آخرین سند واقعی همگام می‌شوند. از <code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono text-[11px]">{'{YEAR}'}</code> برای درج سال شمسی استفاده کنید.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canApprove && (
            <label className="flex items-center gap-1.5 text-xs font-bold text-slate-700 dark:text-slate-200 px-2.5 py-1.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={applyToExistingOnSave}
                onChange={(e) => setApplyToExistingOnSave(e.target.checked)}
                className="rounded accent-indigo-600"
              />
              <span>اعمال روی اسناد موجود هنگام ذخیره</span>
            </label>
          )}
          {canApprove && (
            <ErpButton
              variant="secondary"
              size="sm"
              onClick={() => void handleSyncAllCounters()}
              disabled={syncingCounters || bulkApplyingAll || loading}
              title="همگام‌سازی عدد شمارنده با آخرین شماره واقعی موجود (اصلاح شمارنده پس از حذف اسناد)"
            >
              <CheckCircle2 className={`w-4 h-4 ${syncingCounters ? 'animate-spin' : ''}`} />
              {syncingCounters ? 'در حال همگام‌سازی شمارنده‌ها...' : 'همگام‌سازی شمارنده‌ها با آخرین سند'}
            </ErpButton>
          )}
          {canApprove && (
            <ErpButton
              variant="primary"
              size="sm"
              onClick={() => void handleApplyAllExisting()}
              disabled={bulkApplyingAll || syncingCounters || loading}
            >
              <ArrowUpDown className={`w-4 h-4 ${bulkApplyingAll ? 'animate-spin' : ''}`} />
              {bulkApplyingAll ? 'در حال بروزرسانی همه اسناد...' : 'اعمال روی همه اسناد موجود'}
            </ErpButton>
          )}
          <ErpButton variant="secondary" size="sm" onClick={() => void loadConfigs()} disabled={loading || bulkApplyingAll || syncingCounters}>
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            بروزرسانی
          </ErpButton>
        </div>
      </div>

      {/* Filter & Quick Section Re-sequencer Bar */}
      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'all', label: `همه بخش‌ها (${toPersianDigits(configs.length)})` },
              {
                id: 'treasury',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.treasury} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'treasury').length)})`,
              },
              {
                id: 'sales',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.sales} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'sales').length)})`,
              },
              {
                id: 'inventory_prod',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.inventory_prod} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'inventory_prod').length)})`,
              },
              {
                id: 'accounting',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.accounting} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'accounting').length)})`,
              },
              {
                id: 'hr',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.hr} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'hr').length)})`,
              },
              {
                id: 'master',
                label: `${ERP_DOCUMENT_CATEGORY_LABELS_FA.master} (${toPersianDigits(configs.filter((c) => ERP_DOCUMENT_TYPE_CATEGORY[c.docType] === 'master').length)})`,
              },
            ] as Array<{ id: FilterMode; label: string }>
          ).map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilterMode(f.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                filterMode === f.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>

        {canApprove && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-slate-600 dark:text-slate-300">مرتب‌سازی سریع بخش:</span>
            <select
              value={quickReseqType}
              onChange={(e) => setQuickReseqType(e.target.value as ErpDocumentType)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
            >
              {configs.map((c) => (
                <option key={c.docType} value={c.docType}>
                  {ERP_DOCUMENT_TYPE_LABELS_FA[c.docType]}
                </option>
              ))}
            </select>
            <ErpButton
              size="sm"
              variant="secondary"
              disabled={reseqLoadingType !== null}
              onClick={() => void handlePreviewResequence(quickReseqType)}
            >
              <ArrowUpDown className="w-3.5 h-3.5" />
              مرتب‌سازی و اصلاح ارجاعات
            </ErpButton>
          </div>
        )}
      </div>

      {!canApprove && (
        <div className="bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 rounded-xl p-3 text-xs text-amber-800 dark:text-amber-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          ویرایش سری‌های شماره‌گذاری و مرتب‌سازی شماره‌ها فقط برای مدیر سیستم یا تاییدکننده حسابداری فعال است (نمایش فعلی فقط خواندنی است).
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-x-auto">
        <table className="w-full text-xs text-right">
          <thead className="bg-slate-50 dark:bg-slate-800/70 text-slate-600 dark:text-slate-300 border-b border-slate-200 dark:border-slate-800">
            <tr>
              <th className="py-3 px-3 font-bold">بخش / نوع سند</th>
              <th className="py-3 px-2 font-bold">پیشوند</th>
              <th className="py-3 px-2 font-bold">جداکننده</th>
              <th className="py-3 px-2 font-bold">شماره شروع</th>
              <th className="py-3 px-2 font-bold">دامنه شمارش</th>
              <th className="py-3 px-2 font-bold">آخرین شماره</th>
              <th className="py-3 px-2 font-bold">پیش‌نمایش بعدی</th>
              <th className="py-3 px-3 font-bold text-center">عملیات</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {filteredConfigs.map((cfg) => {
              const d = drafts[cfg.docType] || cfg;
              const isServer = ERP_DOCUMENT_STORAGE_KIND[cfg.docType] === 'server';
              return (
                <tr key={cfg.docType} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="py-2.5 px-3 font-bold text-slate-800 dark:text-slate-100 whitespace-nowrap">
                    <div className="flex items-center gap-1.5">
                      <span>{ERP_DOCUMENT_TYPE_LABELS_FA[cfg.docType]}</span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          isServer
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300'
                            : 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300'
                        }`}
                      >
                        {isServer ? 'سرور' : 'پایه'}
                      </span>
                    </div>
                  </td>
                  <td className="py-2 px-2">
                    <div className="flex items-center gap-1">
                      <input
                        type="text"
                        dir="ltr"
                        disabled={!canApprove}
                        value={d.prefix}
                        onChange={(e) => updateDraft(cfg.docType, { prefix: e.target.value.toUpperCase() })}
                        className="w-24 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                      />
                      {canApprove && (
                        <button
                          type="button"
                          onClick={() => {
                            const hasYear = /\{YEAR\}/i.test(d.prefix);
                            const nextPrefix = hasYear
                              ? d.prefix.replace(/[-_]?\{YEAR\}/gi, '')
                              : `${d.prefix}-{YEAR}`;
                            updateDraft(cfg.docType, { prefix: nextPrefix });
                          }}
                          title="افزودن یا حذف خودکار سال شمسی در الگوی شماره"
                          className={`px-1.5 py-1 rounded-md text-[10px] font-mono border cursor-pointer ${
                            /\{YEAR\}/i.test(d.prefix)
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                          }`}
                        >
                          سال
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="text"
                      dir="ltr"
                      maxLength={3}
                      disabled={!canApprove}
                      value={d.separator}
                      onChange={(e) => updateDraft(cfg.docType, { separator: e.target.value })}
                      className="w-11 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-center"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <input
                      type="number"
                      min={1}
                      disabled={!canApprove}
                      value={d.startNumber}
                      onChange={(e) => updateDraft(cfg.docType, { startNumber: Number(e.target.value) })}
                      title="شماره شروع برای اسناد جدید یا مرتب‌سازی مجدد"
                      className="w-18 px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-center"
                    />
                  </td>
                  <td className="py-2 px-2">
                    <select
                      disabled={!canApprove}
                      value={d.scopeMode}
                      onChange={(e) =>
                        updateDraft(cfg.docType, {
                          scopeMode: e.target.value === 'branch_global' ? 'branch_global' : 'branch_period',
                        })
                      }
                      className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                    >
                      <option value="branch_period">تفکیک شعبه + دوره مالی</option>
                      <option value="branch_global">سراسری شعبه (پیوسته)</option>
                    </select>
                  </td>
                  <td className="py-2 px-2 font-mono text-slate-500">
                    {toPersianDigits(cfg.lastValue)}
                  </td>
                  <td className="py-2 px-2">
                    <span className="inline-flex px-2.5 py-1 rounded-lg bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 font-mono font-bold">
                      {d.nextPreview}
                    </span>
                  </td>
                  <td className="py-2 px-3">
                    {canApprove && (
                      <div className="flex items-center justify-center gap-1.5">
                        <ErpButton
                          size="sm"
                          variant="primary"
                          disabled={savingKey === cfg.docType}
                          onClick={() => void handleSave(cfg.docType)}
                        >
                          <Save className="w-3.5 h-3.5" />
                          ذخیره
                        </ErpButton>
                        <ErpButton
                          size="sm"
                          variant="secondary"
                          disabled={reseqLoadingType === cfg.docType}
                          onClick={() => void handlePreviewResequence(cfg.docType)}
                          title="مرتب‌سازی شماره‌های این بخش و اصلاح خودکار ارجاعات در سایر بخش‌ها"
                        >
                          <ArrowUpDown className="w-3.5 h-3.5" />
                          مرتب‌سازی
                        </ErpButton>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Confirmation & Preview Modal for Re-sequencing */}
      {reseqPreview && (
        <UnifiedModal
          isOpen={true}
          onClose={() => !reseqCommitting && setReseqPreview(null)}
          title={`پیش‌نمایش مرتب‌سازی شماره‌ها — ${ERP_DOCUMENT_TYPE_LABELS_FA[reseqPreview.docType]}`}
          size="lg"
        >
          <div className="space-y-4 text-xs">
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 text-amber-900 dark:text-amber-200 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">
                  تعداد {toPersianDigits(reseqPreview.affectedCount)} رکورد در این بخش مجدداً شماره‌گذاری می‌شوند و شمارنده نهایی روی {toPersianDigits(reseqPreview.newLastValue)} تنظیم می‌گردد.
                </p>
                {reseqPreview.docType === 'personnel_code' && (
                  <p className="text-[11px]">
                    معیار مرتب‌سازی: ابتدا بر اساس <strong>کد تردد</strong> (صعودی عددی) و سپس <strong>تاریخ ورود به کار</strong> (موارد بدون کد یا تاریخ در انتها قرار می‌گیرند).
                  </p>
                )}
                {reseqPreview.cascadedRefsCount > 0 ? (
                  <p>
                    همچنین <strong>{toPersianDigits(reseqPreview.cascadedRefsCount)} ارجاع</strong> در بخش‌های زیر به صورت خودکار و هم‌زمان اصلاح خواهند شد:{' '}
                    <span className="font-bold">{reseqPreview.cascadedTargets.join('، ')}</span>
                  </p>
                ) : (
                  <p>هیچ ارجاع خارجیِ نیازمند تغییر در سایر بخش‌ها برای این سری یافت نشد.</p>
                )}
              </div>
            </div>

            {reseqPreview.previewSamples.length === 0 ? (
              <div className="p-6 text-center text-slate-500 bg-slate-50 dark:bg-slate-800/40 rounded-xl">
                هیچ سندی برای مرتب‌سازی در این دوره مالی یافت نشد.
              </div>
            ) : (
              <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-72 overflow-y-auto">
                <table className="w-full text-xs text-right">
                  <thead className="bg-slate-50 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 sticky top-0">
                    <tr>
                      <th className="py-2 px-3">تاریخ</th>
                      <th className="py-2 px-3">شماره فعلی</th>
                      <th className="py-2 px-3">شماره جدید پس از مرتب‌سازی</th>
                      <th className="py-2 px-3">وضعیت</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {reseqPreview.previewSamples.map((s) => {
                      const changed = s.oldNo !== s.newNo;
                      return (
                        <tr key={s.id}>
                          <td className="py-2 px-3 font-mono text-slate-500">{s.date ? toPersianDigits(s.date) : '—'}</td>
                          <td className="py-2 px-3 font-mono text-slate-700 dark:text-slate-300">{s.oldNo || '—'}</td>
                          <td className="py-2 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-300">{s.newNo}</td>
                          <td className="py-2 px-3">
                            {changed ? (
                              <span className="text-amber-600 dark:text-amber-400 font-bold">اصلاح می‌شود</span>
                            ) : (
                              <span className="text-emerald-600 dark:text-emerald-400 font-bold">بدون تغییر</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200 dark:border-slate-800">
              <ErpButton
                variant="secondary"
                disabled={reseqCommitting}
                onClick={() => setReseqPreview(null)}
              >
                انصراف
              </ErpButton>
              <ErpButton
                variant="primary"
                disabled={
                  reseqCommitting ||
                  (reseqPreview.affectedCount === 0 &&
                    (configs.find((c) => c.docType === reseqPreview.docType)?.lastValue ?? 0) ===
                      reseqPreview.newLastValue)
                }
                onClick={() => void handleCommitResequence()}
              >
                <CheckCircle2 className="w-4 h-4" />
                {reseqCommitting ? 'در حال مرتب‌سازی...' : 'تأیید و اجرای مرتب‌سازی'}
              </ErpButton>
            </div>
          </div>
        </UnifiedModal>
      )}
        </>
      )}
    </div>
  );
};
