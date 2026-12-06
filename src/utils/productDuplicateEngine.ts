/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Active-Period Final Product Duplicate Audit & Safe Unification Engine.
 *
 * Detects duplicate Final Products (`Product`) within the active financial period
 * caused by:
 *   1. Accounting code leading-zero discrepancies (e.g. `01234` vs `1234`)
 *   2. Exact duplicate accounting codes
 *   3. Normalized duplicate titles/names
 *
 * Performs safe unification across ALL dependent ERP collections in the active period:
 *   - products (updates survivor with unified fields, removes merged duplicates)
 *   - productSales (remaps & sums same-month/salesPeriod rows cleanly)
 *   - salesTransactions (remaps productId)
 *   - productFormulas (preserves survivor's formula, migrates duplicate's formula if survivor has none,
 *     updates formula productId key if survivor's accountId changed, and remaps WIP rawMaterialId refs)
 *   - dailyProductionSegments, productionPlanningSettings / ByPeriod, productionPlanningOrders
 *   - dailyDepartmentOrders (items & returnedWasteEntries), endOfDaySurplusRecords, customerProductionOrders
 *   - procurementOrders, dibalPLUs, dibalTickets
 *   - digitalMenu / digitalMenuByPeriod (products map & collections)
 *   - approvedMismatches / approvedMismatchesByPeriod
 */

import type {
  AppDatabase,
  Product,
  ProductConsumerPriceBatch,
  ProductSale,
  ProductionPlanningSettings,
} from '../types';
import type { DigitalMenuConfig } from '../shared/digitalMenu';
import {
  doesFormulaMatchProduct,
  doesIngredientMatchMaterial,
  getProductFormulaKey,
  normalizeAccountingCode,
  normalizePersianString,
  toEnglishDigits,
} from './persianUtils';

export type DuplicateMatchReason = 'leading_zero_code' | 'exact_code' | 'duplicate_name';

export interface ProductUsageSummary {
  productId: string;
  salesCount: number;
  transactionsCount: number;
  formulasCount: number;
  productionRefsCount: number;
  dibalRefsCount: number;
  digitalMenuEnabled: boolean;
  totalRefsCount: number;
  filledFieldsCount: number;
  hasLeadingZeroAccountId: boolean;
}

export interface DuplicateProductGroup {
  groupId: string;
  reasons: DuplicateMatchReason[];
  canonicalCode: string | null;
  canonicalName: string | null;
  products: Product[];
  usageByProductId: Record<string, ProductUsageSummary>;
  recommendedSurvivorId: string;
  differingFieldKeys: string[];
}

export interface ProductMergeSummary {
  survivorId: string;
  survivorName: string;
  survivorAccountId: string;
  removedProductIds: string[];
  mergedSalesRowsCount: number;
  remappedTransactionsCount: number;
  migratedFormulasCount: number;
  updatedFormulaKeysCount: number;
  remappedProductionRefsCount: number;
  remappedDibalRefsCount: number;
  remappedDigitalMenuCount: number;
}

/**
 * Strips leading zeros from purely numeric accounting codes so `01234`, `001234`, and `1234`
 * map to the same canonical key (`1234`). Non-numeric codes keep their trimmed lowercase form.
 */
export function canonicalAccountCodeKey(raw: unknown): string {
  const cleaned = toEnglishDigits(String(raw ?? '')).replace(/\s+/g, '').trim();
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) {
    const stripped = cleaned.replace(/^0+/, '');
    return stripped || '0';
  }
  return cleaned.toLowerCase();
}

export function hasLeadingZeroNumericCode(raw: unknown): boolean {
  const cleaned = toEnglishDigits(String(raw ?? '')).replace(/\s+/g, '').trim();
  return /^0+\d+$/.test(cleaned);
}

export function canonicalProductNameKey(raw: unknown): string {
  return normalizePersianString(String(raw ?? ''))
    .replace(/\s+/g, ' ')
    .trim();
}

function countFilledProductFields(p: Product): number {
  let score = 0;
  if (String(p.accountId || '').trim()) score += 2;
  if (String(p.name || '').trim()) score += 2;
  if (String(p.code || '').trim()) score += 1;
  if (String(p.barcode || '').trim()) score += 2;
  if (p.barcodeType && p.barcodeType !== 'simple') score += 1;
  if (String(p.itemIdentifierCode || '').trim()) score += 1;
  if (p.dibalPluCode) score += 2;
  if (String(p.sku || '').trim()) score += 1;
  if (Number(p.salePrice || 0) > 0) score += 2;
  if (Number(p.cogsPrice || 0) > 0) score += 1;
  if (Number(p.purchaseCost || 0) > 0) score += 1;
  if (Number(p.approvedPrice || 0) > 0) score += 1;
  if (Number(p.consumerPrice || 0) > 0) score += 1;
  if (Number(p.weight || 0) > 0) score += 1;
  if (p.linkedItemId) score += 2;
  if (p.productSupplyType) score += 1;
  return score;
}

function getActiveDigitalMenuConfig(db: AppDatabase, activePeriodId: string): DigitalMenuConfig | undefined {
  return (db.digitalMenuByPeriod?.[activePeriodId] as DigitalMenuConfig | undefined) || db.digitalMenu;
}

function getActiveProductionPlanningSettings(
  db: AppDatabase,
  activePeriodId: string
): ProductionPlanningSettings | undefined {
  return db.productionPlanningSettingsByPeriod?.[activePeriodId] || db.productionPlanningSettings;
}

function computeProductUsageMap(
  db: AppDatabase,
  activePeriodId: string,
  periodProducts: Product[]
): Record<string, ProductUsageSummary> {
  const usage: Record<string, ProductUsageSummary> = {};
  for (const p of periodProducts) {
    usage[p.id] = {
      productId: p.id,
      salesCount: 0,
      transactionsCount: 0,
      formulasCount: 0,
      productionRefsCount: 0,
      dibalRefsCount: 0,
      digitalMenuEnabled: false,
      totalRefsCount: 0,
      filledFieldsCount: countFilledProductFields(p),
      hasLeadingZeroAccountId: hasLeadingZeroNumericCode(p.accountId),
    };
  }

  for (const s of db.productSales || []) {
    if (s.periodId === activePeriodId && usage[s.productId]) {
      usage[s.productId].salesCount++;
    }
  }
  for (const tx of db.salesTransactions || []) {
    if (tx.periodId === activePeriodId && tx.productId && usage[tx.productId]) {
      usage[tx.productId].transactionsCount++;
    }
  }
  const periodFormulas = (db.productFormulas || []).filter((f) => f.periodId === activePeriodId);
  for (const p of periodProducts) {
    let fCount = 0;
    for (const f of periodFormulas) {
      if (doesFormulaMatchProduct(f.productId, p)) {
        fCount++;
      }
    }
    usage[p.id].formulasCount = fCount;
  }

  for (const seg of db.dailyProductionSegments || []) {
    if (seg.periodId === activePeriodId && usage[seg.productId]) {
      usage[seg.productId].productionRefsCount++;
    }
  }
  const ppSettings = getActiveProductionPlanningSettings(db, activePeriodId);
  for (const a of ppSettings?.productAssignments || []) {
    if (usage[a.productId]) usage[a.productId].productionRefsCount++;
  }
  for (const ord of db.productionPlanningOrders || []) {
    if (ord.periodId !== activePeriodId) continue;
    for (const it of ord.items || []) {
      if (usage[it.productId]) usage[it.productId].productionRefsCount++;
    }
  }
  for (const ord of db.dailyDepartmentOrders || []) {
    if (ord.periodId !== activePeriodId) continue;
    for (const it of ord.items || []) {
      if (usage[it.productId]) usage[it.productId].productionRefsCount++;
    }
  }
  for (const rec of db.endOfDaySurplusRecords || []) {
    if (rec.periodId === activePeriodId && usage[rec.productId]) {
      usage[rec.productId].productionRefsCount++;
    }
  }
  for (const ord of db.customerProductionOrders || []) {
    if (ord.periodId !== activePeriodId) continue;
    for (const it of ord.items || []) {
      if (it.productId && usage[it.productId]) usage[it.productId].productionRefsCount++;
    }
  }
  for (const ord of db.procurementOrders || []) {
    if (ord.periodId !== activePeriodId) continue;
    for (const it of ord.items || []) {
      if (it.productId && usage[it.productId]) usage[it.productId].productionRefsCount++;
    }
  }
  for (const plu of db.dibalPLUs || []) {
    if ((!plu.periodId || plu.periodId === activePeriodId) && plu.productId && usage[plu.productId]) {
      usage[plu.productId].dibalRefsCount++;
    }
  }
  const dm = getActiveDigitalMenuConfig(db, activePeriodId);
  if (dm?.products) {
    for (const p of periodProducts) {
      if (dm.products[p.id]) {
        usage[p.id].digitalMenuEnabled = true;
      }
    }
  }

  for (const u of Object.values(usage)) {
    u.totalRefsCount =
      u.salesCount +
      u.transactionsCount +
      u.formulasCount +
      u.productionRefsCount +
      u.dibalRefsCount +
      (u.digitalMenuEnabled ? 1 : 0);
  }
  return usage;
}

const COMPARABLE_PRODUCT_FIELDS: Array<keyof Product> = [
  'accountId',
  'name',
  'code',
  'categoryId',
  'unit',
  'barcode',
  'barcodeType',
  'itemIdentifierCode',
  'dibalPluCode',
  'sku',
  'salePrice',
  'cogsPrice',
  'purchaseCost',
  'approvedPrice',
  'consumerPrice',
  'packageType',
  'qtyPerPackage',
  'weightPerPackage',
  'packWeight',
  'weight',
  'productSupplyType',
  'isWip',
  'isPurchased',
  'linkedItemId',
];

function computeDifferingFields(products: Product[]): string[] {
  const differing: string[] = [];
  for (const field of COMPARABLE_PRODUCT_FIELDS) {
    const distinct = new Set(
      products.map((p) => {
        const val = p[field];
        if (val === undefined || val === null) return '';
        if (typeof val === 'string') return val.trim();
        return String(val);
      })
    );
    if (distinct.size > 1) {
      differing.push(String(field));
    }
  }
  return differing;
}

/**
 * Picks the standard accounting code for a duplicate group:
 * Strictly prefers a numeric code with leading zero(s) (matching Sepidar), preferring the longest leading-zero code.
 */
export function pickPreferredAccountingCode(products: Product[], survivor: Product): string {
  const candidates = products
    .map((p) => normalizeAccountingCode(p.accountId))
    .filter(Boolean);
  if (candidates.length === 0) return '';

  const leadingZeroCandidates = candidates
    .filter((c) => /^0+\d+$/.test(c))
    .sort((a, b) => b.length - a.length);
  if (leadingZeroCandidates.length > 0) {
    return leadingZeroCandidates[0];
  }

  const survivorAcc = normalizeAccountingCode(survivor.accountId);
  return survivorAcc || candidates[0];
}

/**
 * Builds the default unified Product record for a duplicate group given the chosen survivor.
 * - Uses leading-zero accounting code by default (matching Sepidar)
 * - Keeps survivor values and auto-fills blank/zero fields from duplicates
 * - Merges consumerPriceBatches without duplicates
 */
export function buildDefaultMergedProduct(products: Product[], survivorId: string): Product {
  const survivor = products.find((p) => p.id === survivorId) || products[0];
  const others = products.filter((p) => p.id !== survivor.id);

  const pickNonEmptyStr = (getter: (p: Product) => string | undefined): string => {
    const sv = String(getter(survivor) || '').trim();
    if (sv) return sv;
    for (const o of others) {
      const ov = String(getter(o) || '').trim();
      if (ov) return ov;
    }
    return '';
  };

  const pickPositiveNum = (getter: (p: Product) => number | undefined): number | undefined => {
    const sv = getter(survivor);
    if (sv !== undefined && Number(sv) > 0) return Number(sv);
    for (const o of others) {
      const ov = getter(o);
      if (ov !== undefined && Number(ov) > 0) return Number(ov);
    }
    return sv;
  };

  // Merge consumerPriceBatches uniquely by id
  const batchMap = new Map<string, ProductConsumerPriceBatch>();
  for (const p of [survivor, ...others]) {
    for (const b of p.consumerPriceBatches || []) {
      if (b?.id && !batchMap.has(b.id)) {
        batchMap.set(b.id, b);
      }
    }
  }
  const mergedBatches = Array.from(batchMap.values());

  const preferredAccountId = pickPreferredAccountingCode(products, survivor);

  return {
    ...survivor,
    id: survivor.id,
    periodId: survivor.periodId,
    accountId: preferredAccountId,
    name: pickNonEmptyStr((p) => p.name) || survivor.name,
    code: pickNonEmptyStr((p) => p.code) || preferredAccountId || survivor.code,
    categoryId: pickNonEmptyStr((p) => p.categoryId) || survivor.categoryId,
    unit: survivor.unit || others.find((o) => o.unit)?.unit || 'عدد',
    barcode: pickNonEmptyStr((p) => p.barcode),
    barcodeType:
      survivor.barcodeType && survivor.barcodeType !== 'simple'
        ? survivor.barcodeType
        : others.find((o) => o.barcodeType && o.barcodeType !== 'simple')?.barcodeType ||
          survivor.barcodeType ||
          'simple',
    itemIdentifierCode: pickNonEmptyStr((p) => p.itemIdentifierCode) || undefined,
    dibalPluCode: pickPositiveNum((p) => p.dibalPluCode),
    sku: pickNonEmptyStr((p) => p.sku) || undefined,
    packageType: survivor.packageType || others.find((o) => o.packageType)?.packageType || 'سلفون',
    qtyPerPackage: pickPositiveNum((p) => p.qtyPerPackage) || 1,
    weightPerPackage: pickPositiveNum((p) => p.weightPerPackage) || 1,
    packWeight: pickPositiveNum((p) => p.packWeight),
    salePrice: pickPositiveNum((p) => p.salePrice) || 0,
    cogsPrice: pickPositiveNum((p) => p.cogsPrice) || 0,
    purchaseCost: pickPositiveNum((p) => p.purchaseCost),
    weight: pickPositiveNum((p) => p.weight),
    approvedPrice: pickPositiveNum((p) => p.approvedPrice),
    consumerPrice: pickPositiveNum((p) => p.consumerPrice),
    isWip: survivor.isWip ?? others.find((o) => o.isWip !== undefined)?.isWip,
    isPurchased: survivor.isPurchased ?? others.find((o) => o.isPurchased !== undefined)?.isPurchased,
    productSupplyType:
      survivor.productSupplyType || others.find((o) => o.productSupplyType)?.productSupplyType,
    linkedItemId: pickNonEmptyStr((p) => p.linkedItemId) || undefined,
    consumerPriceBatches: mergedBatches.length > 0 ? mergedBatches : undefined,
  };
}

/**
 * Scans Final Products in the ACTIVE financial period and returns all duplicate groups
 * (matching by canonical accounting code ignoring leading zeros, exact accounting code, or normalized name).
 */
export function detectDuplicateProducts(
  db: AppDatabase,
  activePeriodId: string
): DuplicateProductGroup[] {
  const periodProducts = (db.products || []).filter((p) => p.periodId === activePeriodId);
  if (periodProducts.length < 2) return [];

  // Disjoint Set Union (Union-Find) across indices
  const parent = periodProducts.map((_, idx) => idx);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const codeBuckets = new Map<string, number[]>();
  const nameBuckets = new Map<string, number[]>();

  periodProducts.forEach((p, idx) => {
    const cKey = canonicalAccountCodeKey(p.accountId);
    if (cKey) {
      const list = codeBuckets.get(cKey) || [];
      list.push(idx);
      codeBuckets.set(cKey, list);
    }
    const nKey = canonicalProductNameKey(p.name);
    if (nKey) {
      const list = nameBuckets.get(nKey) || [];
      list.push(idx);
      nameBuckets.set(nKey, list);
    }
  });

  for (const list of codeBuckets.values()) {
    if (list.length > 1) {
      for (let i = 1; i < list.length; i++) union(list[0], list[i]);
    }
  }
  for (const list of nameBuckets.values()) {
    if (list.length > 1) {
      for (let i = 1; i < list.length; i++) union(list[0], list[i]);
    }
  }

  const componentMap = new Map<number, Product[]>();
  periodProducts.forEach((p, idx) => {
    const root = find(idx);
    const list = componentMap.get(root) || [];
    list.push(p);
    componentMap.set(root, list);
  });

  const duplicateComponents = Array.from(componentMap.values()).filter((list) => list.length > 1);
  if (duplicateComponents.length === 0) return [];

  const usageMap = computeProductUsageMap(db, activePeriodId, periodProducts);
  const groups: DuplicateProductGroup[] = [];

  for (const prods of duplicateComponents) {
    const reasons = new Set<DuplicateMatchReason>();

    // Classify code-based reasons
    const byCanonCode = new Map<string, Set<string>>();
    const codeOccurrences = new Map<string, number>();
    for (const p of prods) {
      const raw = normalizeAccountingCode(p.accountId);
      const canon = canonicalAccountCodeKey(raw);
      if (!canon) continue;
      codeOccurrences.set(canon, (codeOccurrences.get(canon) || 0) + 1);
      const rawSet = byCanonCode.get(canon) || new Set<string>();
      rawSet.add(raw);
      byCanonCode.set(canon, rawSet);
    }
    let primaryCanonCode: string | null = null;
    for (const [canon, count] of codeOccurrences.entries()) {
      if (count > 1) {
        if (!primaryCanonCode) primaryCanonCode = canon;
        const rawVariants = byCanonCode.get(canon);
        if (rawVariants && rawVariants.size > 1) {
          reasons.add('leading_zero_code');
        } else {
          reasons.add('exact_code');
        }
      }
    }

    // Classify name-based reasons
    const nameOccurrences = new Map<string, number>();
    for (const p of prods) {
      const nk = canonicalProductNameKey(p.name);
      if (!nk) continue;
      nameOccurrences.set(nk, (nameOccurrences.get(nk) || 0) + 1);
    }
    let primaryCanonName: string | null = null;
    for (const [nk, count] of nameOccurrences.entries()) {
      if (count > 1) {
        if (!primaryCanonName) primaryCanonName = nk;
        reasons.add('duplicate_name');
      }
    }

    // Sort products: highest usage & leading-zero preference first
    const scored = [...prods].sort((a, b) => {
      const ua = usageMap[a.id];
      const ub = usageMap[b.id];
      const scoreA =
        (ua?.formulasCount || 0) * 5 +
        (ua?.salesCount || 0) * 3 +
        (ua?.transactionsCount || 0) * 2 +
        (ua?.productionRefsCount || 0) * 2 +
        (ua?.dibalRefsCount || 0) * 2 +
        (ua?.digitalMenuEnabled ? 3 : 0) +
        (ua?.hasLeadingZeroAccountId ? 4 : 0) +
        (ua?.filledFieldsCount || 0);
      const scoreB =
        (ub?.formulasCount || 0) * 5 +
        (ub?.salesCount || 0) * 3 +
        (ub?.transactionsCount || 0) * 2 +
        (ub?.productionRefsCount || 0) * 2 +
        (ub?.dibalRefsCount || 0) * 2 +
        (ub?.digitalMenuEnabled ? 3 : 0) +
        (ub?.hasLeadingZeroAccountId ? 4 : 0) +
        (ub?.filledFieldsCount || 0);
      return scoreB - scoreA;
    });

    const usageByProductId: Record<string, ProductUsageSummary> = {};
    for (const p of scored) {
      usageByProductId[p.id] = usageMap[p.id];
    }

    groups.push({
      groupId: scored.map((p) => p.id).sort().join('__'),
      reasons: Array.from(reasons),
      canonicalCode: primaryCanonCode,
      canonicalName: primaryCanonName,
      products: scored,
      usageByProductId,
      recommendedSurvivorId: scored[0].id,
      differingFieldKeys: computeDifferingFields(scored),
    });
  }

  // Sort groups: leading-zero code issues first, then exact code, then name
  groups.sort((a, b) => {
    const rank = (g: DuplicateProductGroup) =>
      g.reasons.includes('leading_zero_code')
        ? 0
        : g.reasons.includes('exact_code')
        ? 1
        : 2;
    const diff = rank(a) - rank(b);
    if (diff !== 0) return diff;
    return b.products.length - a.products.length;
  });

  return groups;
}

function remapDigitalMenuConfig(
  cfg: DigitalMenuConfig | undefined,
  survivorId: string,
  removedSet: Set<string>
): { config: DigitalMenuConfig | undefined; changedCount: number } {
  if (!cfg) return { config: cfg, changedCount: 0 };
  let changedCount = 0;

  const nextProducts = { ...(cfg.products || {}) };
  for (const remId of removedSet) {
    const remSetting = nextProducts[remId];
    if (remSetting) {
      const existingSurv = nextProducts[survivorId];
      const existingVisible = Boolean(
        existingSurv?.visible || existingSurv?.showInCafeMenu || existingSurv?.showInOnlineStore
      );
      const remVisible = Boolean(
        remSetting.visible || remSetting.showInCafeMenu || remSetting.showInOnlineStore
      );
      if (!existingSurv || (!existingVisible && remVisible)) {
        nextProducts[survivorId] = { ...remSetting, productId: survivorId };
      }
      delete nextProducts[remId];
      changedCount++;
    }
  }

  const nextCollections = (cfg.collections || []).map((col) => {
    const rawIds = Array.isArray(col.productIds) ? col.productIds : [];
    const hasRemoved = rawIds.some((id) => removedSet.has(id));
    if (!hasRemoved) return col;
    changedCount++;
    const mapped = Array.from(
      new Set(rawIds.map((id) => (removedSet.has(id) ? survivorId : id)))
    );
    return { ...col, productIds: mapped };
  });

  if (changedCount === 0) return { config: cfg, changedCount: 0 };
  return {
    config: {
      ...cfg,
      products: nextProducts,
      collections: nextCollections,
      updatedAt: new Date().toISOString(),
    },
    changedCount,
  };
}

function remapPlanningSettings(
  settings: ProductionPlanningSettings | undefined,
  survivorId: string,
  removedSet: Set<string>
): { settings: ProductionPlanningSettings | undefined; changedCount: number } {
  if (!settings || !Array.isArray(settings.productAssignments)) {
    return { settings, changedCount: 0 };
  }
  let changedCount = 0;
  let hasSurvivor = settings.productAssignments.some((a) => a.productId === survivorId);
  const nextAssignments = [];
  for (const a of settings.productAssignments) {
    if (removedSet.has(a.productId)) {
      changedCount++;
      if (!hasSurvivor) {
        nextAssignments.push({ ...a, productId: survivorId });
        hasSurvivor = true;
      }
    } else {
      nextAssignments.push(a);
    }
  }
  if (changedCount === 0) return { settings, changedCount: 0 };
  return {
    settings: { ...settings, productAssignments: nextAssignments },
    changedCount,
  };
}

/**
 * Safely merges duplicate Final Products in the ACTIVE financial period into one unified survivor,
 * updating EVERY dependent collection in `AppDatabase` without losing any sales, recipes, or production history.
 */
export function mergeDuplicateProductsInDb(
  db: AppDatabase,
  activePeriodId: string,
  params: {
    survivorId: string;
    duplicateIds: string[];
    mergedProduct: Product;
  }
): { updatedDb: AppDatabase; summary: ProductMergeSummary } {
  const survivorId = params.survivorId;
  const removedIds = Array.from(new Set(params.duplicateIds.filter((id) => id && id !== survivorId)));
  const removedSet = new Set(removedIds);

  const oldSurvivor = (db.products || []).find((p) => p.id === survivorId && p.periodId === activePeriodId);
  if (!oldSurvivor) {
    throw new Error('محصول اصلی انتخاب‌شده در دوره مالی فعال یافت نشد.');
  }
  const removedProducts = (db.products || []).filter(
    (p) => p.periodId === activePeriodId && removedSet.has(p.id)
  );
  if (removedProducts.length === 0) {
    throw new Error('هیچ کالای تکراری برای ادغام انتخاب نشده است.');
  }

  const finalProduct: Product = {
    ...params.mergedProduct,
    id: survivorId,
    periodId: activePeriodId,
    accountId: normalizeAccountingCode(params.mergedProduct.accountId),
    code: String(params.mergedProduct.code || params.mergedProduct.accountId || oldSurvivor.code).trim(),
    name: String(params.mergedProduct.name || oldSurvivor.name).trim(),
  };

  // 1. Products catalog
  const nextProducts = (db.products || [])
    .filter((p) => !(p.periodId === activePeriodId && removedSet.has(p.id)))
    .map((p) => (p.id === survivorId && p.periodId === activePeriodId ? finalProduct : p));

  // 2. ProductSales: remap removedSet -> survivorId and SUM rows sharing same (salesPeriodId, year, month)
  let mergedSalesRowsCount = 0;
  const otherPeriodSales: ProductSale[] = [];
  const activeOtherProductSales: ProductSale[] = [];
  const survivorSalesByBucket = new Map<string, ProductSale>();

  for (const sale of db.productSales || []) {
    if (sale.periodId !== activePeriodId) {
      otherPeriodSales.push(sale);
      continue;
    }
    const isTarget = sale.productId === survivorId || removedSet.has(sale.productId);
    if (!isTarget) {
      activeOtherProductSales.push(sale);
      continue;
    }
    if (removedSet.has(sale.productId)) {
      mergedSalesRowsCount++;
    }
    const bucketKey = `${sale.salesPeriodId || ''}__${sale.year ?? ''}__${sale.month ?? ''}`;
    const existing = survivorSalesByBucket.get(bucketKey);
    if (!existing) {
      survivorSalesByBucket.set(bucketKey, {
        ...sale,
        productId: survivorId,
      });
    } else {
      survivorSalesByBucket.set(bucketKey, {
        ...existing,
        productId: survivorId,
        qtySold: Number(existing.qtySold || 0) + Number(sale.qtySold || 0),
        discount: Number(existing.discount || 0) + Number(sale.discount || 0),
        preDiscountAmount:
          Number(existing.preDiscountAmount || 0) + Number(sale.preDiscountAmount || 0),
        netSalesAmount: Number(existing.netSalesAmount || 0) + Number(sale.netSalesAmount || 0),
      });
    }
  }
  const nextProductSales = [
    ...otherPeriodSales,
    ...activeOtherProductSales,
    ...Array.from(survivorSalesByBucket.values()),
  ];

  // 3. SalesTransactions: remap productId
  let remappedTransactionsCount = 0;
  const nextSalesTransactions = (db.salesTransactions || []).map((tx) => {
    if (tx.periodId === activePeriodId && tx.productId && removedSet.has(tx.productId)) {
      remappedTransactionsCount++;
      return { ...tx, productId: survivorId };
    }
    return tx;
  });

  // 4. ProductFormulas:
  //    - Keep survivor's formula(s) and re-key to new canonical key if survivor's accountId changed.
  //    - If survivor had NO formula, migrate duplicate's formula(s) to survivor's canonical key.
  //    - Remap any WIP rawMaterialId references in active-period formulas.
  let migratedFormulasCount = 0;
  let updatedFormulaKeysCount = 0;
  const newFormulaKey = getProductFormulaKey(finalProduct);
  const allPeriodFormulas = (db.productFormulas || []).filter((f) => f.periodId === activePeriodId);
  const survivorHasFormula = allPeriodFormulas.some((f) =>
    doesFormulaMatchProduct(f.productId, oldSurvivor)
  );
  let migratedDuplicateOwnerId: string | null = null;
  if (!survivorHasFormula) {
    const firstDupWithFormula = removedProducts.find((dp) =>
      allPeriodFormulas.some((f) => doesFormulaMatchProduct(f.productId, dp))
    );
    migratedDuplicateOwnerId = firstDupWithFormula?.id || null;
  }

  const nextProductFormulas = [];
  for (const f of db.productFormulas || []) {
    if (f.periodId !== activePeriodId) {
      nextProductFormulas.push(f);
      continue;
    }

    // First remap WIP ingredient references inside formula ingredients & batchSpec.ingredients
    const remapIngredientList = (list: typeof f.ingredients) =>
      (list || []).map((ing) => {
        const matchesOldSurv = doesIngredientMatchMaterial(ing.rawMaterialId, oldSurvivor);
        const matchesRemoved = removedProducts.some((rp) =>
          doesIngredientMatchMaterial(ing.rawMaterialId, rp)
        );
        if ((matchesOldSurv || matchesRemoved) && ing.rawMaterialId !== newFormulaKey) {
          updatedFormulaKeysCount++;
          return { ...ing, rawMaterialId: newFormulaKey };
        }
        return ing;
      });

    const nextIngredients = remapIngredientList(f.ingredients);
    const nextBatchSpec = f.batchSpec
      ? {
          ...f.batchSpec,
          ingredients: remapIngredientList(f.batchSpec.ingredients),
        }
      : undefined;

    const belongsToSurvivor = doesFormulaMatchProduct(f.productId, oldSurvivor);
    const matchingRemovedOwner = removedProducts.find((rp) => doesFormulaMatchProduct(f.productId, rp));

    if (belongsToSurvivor) {
      if (f.productId !== newFormulaKey) {
        updatedFormulaKeysCount++;
      }
      nextProductFormulas.push({
        ...f,
        productId: newFormulaKey,
        ingredients: nextIngredients,
        ...(nextBatchSpec ? { batchSpec: nextBatchSpec } : {}),
      });
      continue;
    }

    if (matchingRemovedOwner) {
      if (!survivorHasFormula && migratedDuplicateOwnerId === matchingRemovedOwner.id) {
        migratedFormulasCount++;
        nextProductFormulas.push({
          ...f,
          productId: newFormulaKey,
          ingredients: nextIngredients,
          ...(nextBatchSpec ? { batchSpec: nextBatchSpec } : {}),
        });
      }
      // Otherwise drop redundant duplicate formula (survivor already has its own authoritative formula)
      continue;
    }

    nextProductFormulas.push({
      ...f,
      ingredients: nextIngredients,
      ...(nextBatchSpec ? { batchSpec: nextBatchSpec } : {}),
    });
  }

  // 5. DailyProductionSegments
  let remappedProductionRefsCount = 0;
  const nextDailyProductionSegments = (db.dailyProductionSegments || []).map((seg) => {
    if (seg.periodId === activePeriodId && removedSet.has(seg.productId)) {
      remappedProductionRefsCount++;
      return { ...seg, productId: survivorId };
    }
    return seg;
  });

  // 6. ProductionPlanningSettings & ByPeriod
  const ppActiveRes = remapPlanningSettings(
    db.productionPlanningSettingsByPeriod?.[activePeriodId],
    survivorId,
    removedSet
  );
  remappedProductionRefsCount += ppActiveRes.changedCount;
  const ppLegacyRes =
    db.productionPlanningSettings?.periodId === activePeriodId
      ? remapPlanningSettings(db.productionPlanningSettings, survivorId, removedSet)
      : { settings: db.productionPlanningSettings, changedCount: 0 };
  if (!db.productionPlanningSettingsByPeriod?.[activePeriodId]) {
    remappedProductionRefsCount += ppLegacyRes.changedCount;
  }
  const nextPPByPeriod = db.productionPlanningSettingsByPeriod
    ? {
        ...db.productionPlanningSettingsByPeriod,
        ...(ppActiveRes.settings ? { [activePeriodId]: ppActiveRes.settings } : {}),
      }
    : undefined;

  // 7. ProductionPlanningOrders
  const nextProductionPlanningOrders = (db.productionPlanningOrders || []).map((ord: any) => {
    if (ord?.periodId !== activePeriodId || !Array.isArray(ord.items)) return ord;
    let changed = false;
    const mergedMap = new Map<string, any>();
    for (const it of ord.items) {
      const targetPid = removedSet.has(it.productId) ? survivorId : it.productId;
      if (targetPid !== it.productId) {
        changed = true;
        remappedProductionRefsCount++;
      }
      const prev = mergedMap.get(targetPid);
      if (!prev) {
        mergedMap.set(targetPid, { ...it, productId: targetPid });
      } else {
        mergedMap.set(targetPid, {
          ...prev,
          qtyToProduce: Number(prev.qtyToProduce || 0) + Number(it.qtyToProduce || 0),
          traysNeeded: Number(prev.traysNeeded || 0) + Number(it.traysNeeded || 0),
        });
      }
    }
    return changed ? { ...ord, items: Array.from(mergedMap.values()) } : ord;
  });

  // 8. DailyDepartmentOrders
  const nextDailyDepartmentOrders = (db.dailyDepartmentOrders || []).map((ord) => {
    if (ord.periodId !== activePeriodId) return ord;
    let changed = false;
    const nextItems = (ord.items || []).map((it) => {
      if (removedSet.has(it.productId)) {
        changed = true;
        remappedProductionRefsCount++;
        return {
          ...it,
          productId: survivorId,
          productName: finalProduct.name,
          productCode: finalProduct.code || finalProduct.accountId,
        };
      }
      return it;
    });
    const nextTracking = { ...(ord.departmentTracking || {}) };
    for (const [deptId, tr] of Object.entries(nextTracking)) {
      if (!Array.isArray(tr?.returnedWasteEntries)) continue;
      let trChanged = false;
      const nextEntries = tr.returnedWasteEntries.map((entry) => {
        if (removedSet.has(entry.productId)) {
          trChanged = true;
          changed = true;
          return { ...entry, productId: survivorId, productName: finalProduct.name };
        }
        return entry;
      });
      if (trChanged) {
        nextTracking[deptId] = { ...tr, returnedWasteEntries: nextEntries };
      }
    }
    return changed ? { ...ord, items: nextItems, departmentTracking: nextTracking } : ord;
  });

  // 9. EndOfDaySurplusRecords
  const nextEndOfDaySurplusRecords = (db.endOfDaySurplusRecords || []).map((rec) => {
    if (rec.periodId === activePeriodId && removedSet.has(rec.productId)) {
      remappedProductionRefsCount++;
      return {
        ...rec,
        productId: survivorId,
        productName: finalProduct.name,
        productCode: finalProduct.code || finalProduct.accountId,
      };
    }
    return rec;
  });

  // 10. CustomerProductionOrders
  const nextCustomerProductionOrders = (db.customerProductionOrders || []).map((ord) => {
    if (ord.periodId !== activePeriodId) return ord;
    let changed = false;
    const nextItems = (ord.items || []).map((it) => {
      if (it.productId && removedSet.has(it.productId)) {
        changed = true;
        remappedProductionRefsCount++;
        return { ...it, productId: survivorId, productName: finalProduct.name };
      }
      return it;
    });
    return changed ? { ...ord, items: nextItems } : ord;
  });

  // 11. ProcurementOrders
  const nextProcurementOrders = (db.procurementOrders || []).map((ord) => {
    if (ord.periodId !== activePeriodId) return ord;
    let changed = false;
    const nextItems = (ord.items || []).map((it) => {
      if (it.productId && removedSet.has(it.productId)) {
        changed = true;
        remappedProductionRefsCount++;
        return { ...it, productId: survivorId };
      }
      return it;
    });
    return changed ? { ...ord, items: nextItems } : ord;
  });

  // 12. Dibal PLUs
  let remappedDibalRefsCount = 0;
  const nextDibalPLUs = (db.dibalPLUs || []).map((plu) => {
    if ((!plu.periodId || plu.periodId === activePeriodId) && plu.productId && removedSet.has(plu.productId)) {
      remappedDibalRefsCount++;
      return { ...plu, productId: survivorId };
    }
    return plu;
  });

  // 13. DigitalMenu & ByPeriod
  let remappedDigitalMenuCount = 0;
  const dmActiveRes = remapDigitalMenuConfig(
    db.digitalMenuByPeriod?.[activePeriodId] as DigitalMenuConfig | undefined,
    survivorId,
    removedSet
  );
  remappedDigitalMenuCount += dmActiveRes.changedCount;
  const dmLegacyRes = remapDigitalMenuConfig(db.digitalMenu, survivorId, removedSet);
  if (!db.digitalMenuByPeriod?.[activePeriodId]) {
    remappedDigitalMenuCount += dmLegacyRes.changedCount;
  }
  const nextDigitalMenuByPeriod = db.digitalMenuByPeriod
    ? {
        ...db.digitalMenuByPeriod,
        ...(dmActiveRes.config ? { [activePeriodId]: dmActiveRes.config } : {}),
      }
    : undefined;

  // 14. Approved mismatches
  const remapStringIds = (list: string[] | undefined) =>
    list ? Array.from(new Set(list.map((id) => (removedSet.has(id) ? survivorId : id)))) : list;
  const nextApprovedMismatchesByPeriod = db.approvedMismatchesByPeriod
    ? {
        ...db.approvedMismatchesByPeriod,
        ...(db.approvedMismatchesByPeriod[activePeriodId]
          ? { [activePeriodId]: remapStringIds(db.approvedMismatchesByPeriod[activePeriodId]) || [] }
          : {}),
      }
    : undefined;

  const updatedDb: AppDatabase = {
    ...db,
    products: nextProducts,
    productSales: nextProductSales,
    salesTransactions: nextSalesTransactions,
    productFormulas: nextProductFormulas,
    dailyProductionSegments: nextDailyProductionSegments,
    productionPlanningSettings: ppLegacyRes.settings,
    productionPlanningSettingsByPeriod: nextPPByPeriod,
    productionPlanningOrders: nextProductionPlanningOrders,
    dailyDepartmentOrders: nextDailyDepartmentOrders,
    endOfDaySurplusRecords: nextEndOfDaySurplusRecords,
    customerProductionOrders: nextCustomerProductionOrders,
    procurementOrders: nextProcurementOrders,
    dibalPLUs: nextDibalPLUs,
    digitalMenu: dmLegacyRes.config,
    digitalMenuByPeriod: nextDigitalMenuByPeriod,
    approvedMismatches: remapStringIds(db.approvedMismatches),
    approvedMismatchesByPeriod: nextApprovedMismatchesByPeriod,
  };

  return {
    updatedDb,
    summary: {
      survivorId,
      survivorName: finalProduct.name,
      survivorAccountId: finalProduct.accountId,
      removedProductIds: removedIds,
      mergedSalesRowsCount,
      remappedTransactionsCount,
      migratedFormulasCount,
      updatedFormulaKeysCount,
      remappedProductionRefsCount,
      remappedDibalRefsCount,
      remappedDigitalMenuCount,
    },
  };
}

/* ============================================================================
 * SEQUENTIAL PRODUCT CODE RENUMBERING (Active Period Only, Product.code Only)
 * ============================================================================ */

export type ProductCodeSortOrder =
  | 'category_then_name'
  | 'name'
  | 'account_id'
  | 'current_order';

export interface ProductCodeRenumberOptions {
  /** Prefix prepended to the sequential number (default: "p" -> p1, p2, p3) */
  prefix: string;
  /** First sequential integer (default: 1) */
  startNumber: number;
  /** Minimum digits with zero-padding (default: 0 -> no extra leading zeros) */
  padLength: number;
  /** Ordering rule before assigning sequential codes */
  sortBy: ProductCodeSortOrder;
}

export interface ProductCodeRenumberPreviewRow {
  productId: string;
  name: string;
  categoryId: string;
  categoryName: string;
  accountId: string;
  oldCode: string;
  newCode: string;
  changed: boolean;
  hasNoBarcode: boolean;
}

export interface ProductCodeRenumberSummary {
  totalProducts: number;
  changedProductsCount: number;
  updatedTransactionsCount: number;
  updatedDepartmentOrderItemsCount: number;
  updatedSurplusRecordsCount: number;
}

export const DEFAULT_PRODUCT_CODE_RENUMBER_OPTIONS: ProductCodeRenumberOptions = {
  prefix: 'p',
  startNumber: 1,
  padLength: 0,
  sortBy: 'category_then_name',
};

function comparePersianText(a: string, b: string): number {
  return String(a || '').localeCompare(String(b || ''), 'fa', {
    sensitivity: 'base',
    numeric: true,
  });
}

function compareAccountingCodes(a: string, b: string): number {
  const ca = canonicalAccountCodeKey(a);
  const cb = canonicalAccountCodeKey(b);
  if (!ca && !cb) return 0;
  if (!ca) return 1;
  if (!cb) return -1;
  const na = /^\d+$/.test(ca) ? Number(ca) : NaN;
  const nb = /^\d+$/.test(cb) ? Number(cb) : NaN;
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) {
    return na - nb;
  }
  return comparePersianText(a, b);
}

export function formatSequentialProductCode(
  indexZeroBased: number,
  options: Pick<ProductCodeRenumberOptions, 'prefix' | 'startNumber' | 'padLength'>
): string {
  const safePrefix = String(options.prefix ?? '').trim().slice(0, 20);
  const safeStart =
    Number.isFinite(options.startNumber) && options.startNumber >= 0
      ? Math.floor(options.startNumber)
      : 1;
  const safePad =
    Number.isFinite(options.padLength) && options.padLength > 0
      ? Math.min(8, Math.floor(options.padLength))
      : 0;
  const numStr = String(safeStart + indexZeroBased);
  const padded = safePad > 0 ? numStr.padStart(safePad, '0') : numStr;
  return `${safePrefix}${padded}`;
}

function getSortedActivePeriodProducts(
  db: AppDatabase,
  activePeriodId: string,
  sortBy: ProductCodeSortOrder
): { sorted: Product[]; categoryNameById: Map<string, string> } {
  const periodProducts = (db.products || []).filter((p) => p.periodId === activePeriodId);
  const categoryNameById = new Map<string, string>();
  for (const cat of db.productCategories || []) {
    if (cat.periodId === activePeriodId) {
      categoryNameById.set(cat.id, cat.name || '');
    }
  }

  if (sortBy === 'current_order') {
    return { sorted: [...periodProducts], categoryNameById };
  }

  const sorted = [...periodProducts].sort((a, b) => {
    if (sortBy === 'category_then_name') {
      const catA = categoryNameById.get(a.categoryId) || '~~~';
      const catB = categoryNameById.get(b.categoryId) || '~~~';
      const catDiff = comparePersianText(catA, catB);
      if (catDiff !== 0) return catDiff;
      const nameDiff = comparePersianText(a.name || '', b.name || '');
      if (nameDiff !== 0) return nameDiff;
      return compareAccountingCodes(a.accountId || '', b.accountId || '');
    }
    if (sortBy === 'account_id') {
      const accDiff = compareAccountingCodes(a.accountId || '', b.accountId || '');
      if (accDiff !== 0) return accDiff;
      return comparePersianText(a.name || '', b.name || '');
    }
    // sortBy === 'name'
    const nameDiff = comparePersianText(a.name || '', b.name || '');
    if (nameDiff !== 0) return nameDiff;
    return compareAccountingCodes(a.accountId || '', b.accountId || '');
  });

  return { sorted, categoryNameById };
}

/**
 * Computes a complete Before -> After preview for sequentially renumbering `Product.code`
 * within the ACTIVE financial period. Never modifies `accountId`.
 */
export function previewProductCodeRenumbering(
  db: AppDatabase,
  activePeriodId: string,
  options: ProductCodeRenumberOptions = DEFAULT_PRODUCT_CODE_RENUMBER_OPTIONS
): ProductCodeRenumberPreviewRow[] {
  const { sorted, categoryNameById } = getSortedActivePeriodProducts(
    db,
    activePeriodId,
    options.sortBy
  );

  return sorted.map((p, idx) => {
    const newCode = formatSequentialProductCode(idx, options);
    const oldCode = String(p.code || '').trim();
    return {
      productId: p.id,
      name: p.name || '',
      categoryId: p.categoryId || '',
      categoryName: categoryNameById.get(p.categoryId) || 'بدون گروه',
      accountId: String(p.accountId || '').trim(),
      oldCode,
      newCode,
      changed: oldCode !== newCode,
      hasNoBarcode: !String(p.barcode || '').trim(),
    };
  });
}

/**
 * Applies sequential `Product.code` renumbering strictly in the ACTIVE financial period:
 *  - Updates ONLY `Product.code` (leaves `accountId`, Sepidar links, and formulas untouched)
 *  - Reorders active-period products in `db.products` to match the sequential code order
 *  - Syncs cached `productCode` fields in active-period `salesTransactions`,
 *    `dailyDepartmentOrders.items`, and `endOfDaySurplusRecords`
 */
export function applyProductCodeRenumberingInDb(
  db: AppDatabase,
  activePeriodId: string,
  options: ProductCodeRenumberOptions = DEFAULT_PRODUCT_CODE_RENUMBER_OPTIONS
): { updatedDb: AppDatabase; summary: ProductCodeRenumberSummary } {
  const { sorted } = getSortedActivePeriodProducts(db, activePeriodId, options.sortBy);
  const newCodeByProductId = new Map<string, string>();
  let changedProductsCount = 0;

  const updatedActiveProducts: Product[] = sorted.map((p, idx) => {
    const newCode = formatSequentialProductCode(idx, options);
    newCodeByProductId.set(p.id, newCode);
    if (String(p.code || '').trim() !== newCode) {
      changedProductsCount++;
    }
    return {
      ...p,
      code: newCode,
    };
  });

  // Preserve other periods' products untouched, and place sorted active-period products cleanly
  const otherPeriodProducts = (db.products || []).filter((p) => p.periodId !== activePeriodId);
  const nextProducts = [...otherPeriodProducts, ...updatedActiveProducts];

  // Sync cached productCode in active-period salesTransactions
  let updatedTransactionsCount = 0;
  const nextSalesTransactions = (db.salesTransactions || []).map((tx) => {
    if (tx.periodId !== activePeriodId || !tx.productId) return tx;
    const nextCode = newCodeByProductId.get(tx.productId);
    if (nextCode && tx.productCode !== nextCode) {
      updatedTransactionsCount++;
      return { ...tx, productCode: nextCode };
    }
    return tx;
  });

  // Sync cached productCode in active-period dailyDepartmentOrders items
  let updatedDepartmentOrderItemsCount = 0;
  const nextDailyDepartmentOrders = (db.dailyDepartmentOrders || []).map((ord) => {
    if (ord.periodId !== activePeriodId) return ord;
    let changed = false;
    const nextItems = (ord.items || []).map((it) => {
      const nextCode = newCodeByProductId.get(it.productId);
      if (nextCode && it.productCode !== nextCode) {
        changed = true;
        updatedDepartmentOrderItemsCount++;
        return { ...it, productCode: nextCode };
      }
      return it;
    });
    return changed ? { ...ord, items: nextItems } : ord;
  });

  // Sync cached productCode in active-period endOfDaySurplusRecords
  let updatedSurplusRecordsCount = 0;
  const nextEndOfDaySurplusRecords = (db.endOfDaySurplusRecords || []).map((rec) => {
    if (rec.periodId !== activePeriodId) return rec;
    const nextCode = newCodeByProductId.get(rec.productId);
    if (nextCode && rec.productCode !== nextCode) {
      updatedSurplusRecordsCount++;
      return { ...rec, productCode: nextCode };
    }
    return rec;
  });

  const updatedDb: AppDatabase = {
    ...db,
    products: nextProducts,
    salesTransactions: nextSalesTransactions,
    dailyDepartmentOrders: nextDailyDepartmentOrders,
    endOfDaySurplusRecords: nextEndOfDaySurplusRecords,
  };

  return {
    updatedDb,
    summary: {
      totalProducts: updatedActiveProducts.length,
      changedProductsCount,
      updatedTransactionsCount,
      updatedDepartmentOrderItemsCount,
      updatedSurplusRecordsCount,
    },
  };
}

