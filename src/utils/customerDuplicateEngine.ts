/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Active-Period Customer Duplicate Audit & Safe Unification Engine.
 *
 * Detects potential duplicate Customers within the active financial period
 * across channels (Sepidar POS, Online Store, Manual ERP) caused by:
 *   1. Identical normalized phone / mobile / address phone (`same_phone`)
 *   2. Identical national ID / corporate national code (`national_id`)
 *   3. Leading-zero numeric code differences (`leading_zero_code`)
 *   4. Exact duplicate customer / accounting codes (`exact_code`)
 *   5. Identical normalized Persian display names (`duplicate_name`)
 *
 * Survivor priority gives FIRST precedence to Sepidar POS profiles
 * (`صندوق سپیدار`), merges ALL unique phone numbers into `phone` / `tel` /
 * `additionalPhones`, combines addresses & bank accounts, and flags online+in-store
 * unified profiles as `customerSource = 'both'`.
 */

import type { AppDatabase, Customer, CustomerAddress, CustomerBankAccount, CustomerChannelSource } from '../types';
import {
  isPlaceholderCustomerName,
  normalizeIranMobileStrict,
  toEnglishDigits,
} from '../shared/customerPhoneDirectory';
import { isSepidarTaggedRecord } from '../shared/treasuryReceipt';
import { normalizePersianString } from './persianUtils';

export type CustomerDuplicateMatchReason =
  | 'same_phone'
  | 'national_id'
  | 'leading_zero_code'
  | 'exact_code'
  | 'duplicate_name';

export interface CustomerUsageSummary {
  customerId: string;
  isSepidar: boolean;
  hasOnlineAccount: boolean;
  hasAccountingCode: boolean;
  hasRealName: boolean;
  productionOrdersCount: number;
  treasuryRefsCount: number;
  settlementRefsCount: number;
  barterRefsCount: number;
  totalClientRefsCount: number;
  filledFieldsCount: number;
  hasLeadingZeroCode: boolean;
  allPhones: string[];
}

export interface DuplicateCustomerGroup {
  groupId: string;
  reasons: CustomerDuplicateMatchReason[];
  canonicalPhone: string | null;
  canonicalNationalId: string | null;
  canonicalCode: string | null;
  canonicalName: string | null;
  customers: Customer[];
  usageByCustomerId: Record<string, CustomerUsageSummary>;
  recommendedSurvivorId: string;
  differingFieldKeys: string[];
  combinedPhones: string[];
}

export interface CustomerMergeSummary {
  survivorId: string;
  survivorName: string;
  survivorCode: string;
  removedCustomerIds: string[];
  combinedPhones: string[];
  remappedProductionOrdersCount: number;
  remappedTreasuryReceiptsCount: number;
  remappedTreasuryPaymentsCount: number;
  remappedSettlementsCount: number;
  remappedBarterCount: number;
}

export function isSepidarCustomerProfile(c: Customer): boolean {
  return Boolean(
    isSepidarTaggedRecord(c) ||
      (c.sepidarSourceId && String(c.sepidarSourceId).trim()) ||
      String(c.id || '').startsWith('sep-cust-')
  );
}

/**
 * Normalizes any Iranian mobile or landline string to a canonical digits key:
 * - Iranian mobiles -> `09xxxxxxxxx`
 * - Landlines / other >= 7 digit numbers -> normalized `0`-prefixed digits
 */
export function normalizeCustomerPhoneKey(raw: unknown): string {
  const strictMob = normalizeIranMobileStrict(raw);
  if (strictMob) return strictMob;
  const ascii = toEnglishDigits(String(raw ?? '')).trim();
  if (!ascii) return '';
  let digits = ascii.replace(/\D/g, '');
  if (!digits || digits.length < 7) return '';
  if (digits.startsWith('0098') && digits.length >= 12) {
    digits = `0${digits.slice(4)}`;
  } else if (digits.startsWith('98') && digits.length >= 10) {
    digits = `0${digits.slice(2)}`;
  }
  if (/^(\d)\1{6,}$/.test(digits)) return '';
  return digits;
}

export function isIranMobilePhone(raw: unknown): boolean {
  return Boolean(normalizeIranMobileStrict(raw));
}

export function canonicalCustomerCodeKey(raw: unknown): string {
  const cleaned = toEnglishDigits(String(raw ?? '')).replace(/\s+/g, '').trim();
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) {
    const stripped = cleaned.replace(/^0+/, '');
    return stripped || '0';
  }
  return cleaned.toLowerCase();
}

export function canonicalNationalIdKey(raw: unknown): string {
  const digits = toEnglishDigits(String(raw ?? '')).replace(/\D/g, '').trim();
  if (digits.length < 8) return '';
  if (/^(\d)\1{7,}$/.test(digits)) return '';
  return digits;
}

export function canonicalCustomerNameKey(raw: unknown, phoneHint?: string | null): string {
  const rawStr = String(raw ?? '').trim();
  if (!rawStr || isPlaceholderCustomerName(rawStr, phoneHint)) return '';
  const norm = normalizePersianString(rawStr)
    .replace(/\u200c/g, ' ')
    .replace(/[‌\-_.,،()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (norm.length < 3) return '';
  return norm;
}

export function extractCustomerPhones(c: Customer): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (raw?: unknown) => {
    const key = normalizeCustomerPhoneKey(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    out.push(key);
  };
  push(c.phone);
  push(c.tel);
  if (Array.isArray(c.additionalPhones)) {
    for (const ph of c.additionalPhones) push(ph);
  }
  if (Array.isArray(c.addresses)) {
    for (const a of c.addresses) {
      push(a?.receiverPhone);
    }
  }
  return out;
}

export function collectCombinedPhones(customers: Customer[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of customers) {
    for (const ph of extractCustomerPhones(c)) {
      if (!seen.has(ph)) {
        seen.add(ph);
        out.push(ph);
      }
    }
  }
  return out;
}

function countFilledCustomerFields(c: Customer): number {
  let score = 0;
  if (String(c.code || '').trim()) score += 1;
  if (String(c.accountingCode || '').trim()) score += 3;
  if (String(c.name || '').trim() && !isPlaceholderCustomerName(c.name, c.phone)) score += 3;
  if (normalizeIranMobileStrict(c.phone)) score += 3;
  else if (normalizeCustomerPhoneKey(c.phone)) score += 1;
  if (normalizeCustomerPhoneKey(c.tel)) score += 1;
  if (Array.isArray(c.additionalPhones) && c.additionalPhones.length > 0) score += 1;
  if (canonicalNationalIdKey(c.nationalId)) score += 2;
  if (String(c.economicCode || '').trim()) score += 1;
  if (String(c.contactPerson || '').trim()) score += 1;
  if (String(c.city || '').trim()) score += 1;
  if (String(c.address || '').trim()) score += 1;
  if (Array.isArray(c.addresses) && c.addresses.length > 0) score += 1;
  if (Array.isArray(c.bankAccounts) && c.bankAccounts.length > 0) score += 1;
  if (Number(c.creditLimit || 0) > 0) score += 1;
  if (c.sepidarSourceId) score += 2;
  return score;
}

function computeCustomerUsageMap(
  db: AppDatabase,
  activePeriodId: string,
  periodCustomers: Customer[]
): Record<string, CustomerUsageSummary> {
  const usage: Record<string, CustomerUsageSummary> = {};
  for (const c of periodCustomers) {
    const cleanedCode = toEnglishDigits(String(c.code || '')).trim();
    usage[c.id] = {
      customerId: c.id,
      isSepidar: isSepidarCustomerProfile(c),
      hasOnlineAccount: Boolean(
        c.hasOnlineAccount ||
          c.customerSource === 'online_store' ||
          c.customerSource === 'both' ||
          String(c.id || '').startsWith('cust-onl-')
      ),
      hasAccountingCode: Boolean(c.accountingCode && String(c.accountingCode).trim()),
      hasRealName: !isPlaceholderCustomerName(c.name, c.phone),
      productionOrdersCount: 0,
      treasuryRefsCount: 0,
      settlementRefsCount: 0,
      barterRefsCount: 0,
      totalClientRefsCount: 0,
      filledFieldsCount: countFilledCustomerFields(c),
      hasLeadingZeroCode: /^0+\d+$/.test(cleanedCode),
      allPhones: extractCustomerPhones(c),
    };
  }

  for (const po of db.customerProductionOrders || []) {
    if (po.periodId === activePeriodId && po.customerId && usage[po.customerId]) {
      usage[po.customerId].productionOrdersCount++;
    }
  }
  for (const r of db.treasuryReceipts || []) {
    if (
      r.periodId === activePeriodId &&
      r.counterpartyType === 'customer' &&
      r.counterpartyId &&
      usage[r.counterpartyId]
    ) {
      usage[r.counterpartyId].treasuryRefsCount++;
    }
  }
  for (const p of db.treasuryPayments || []) {
    if (
      p.periodId === activePeriodId &&
      p.beneficiaryType === 'customer' &&
      p.beneficiaryId &&
      usage[p.beneficiaryId]
    ) {
      usage[p.beneficiaryId].treasuryRefsCount++;
    }
  }
  for (const s of db.counterpartySettlements || []) {
    if (
      s.periodId === activePeriodId &&
      s.partyType === 'customer' &&
      s.partyId &&
      usage[s.partyId]
    ) {
      usage[s.partyId].settlementRefsCount++;
    }
  }
  for (const b of db.barterTransactions || []) {
    if (b.periodId !== activePeriodId) continue;
    if (b.partyAType === 'customer' && b.partyAId && usage[b.partyAId]) {
      usage[b.partyAId].barterRefsCount++;
    }
    if (b.partyBType === 'customer' && b.partyBId && usage[b.partyBId]) {
      usage[b.partyBId].barterRefsCount++;
    }
  }

  for (const u of Object.values(usage)) {
    u.totalClientRefsCount =
      u.productionOrdersCount + u.treasuryRefsCount + u.settlementRefsCount + u.barterRefsCount;
  }
  return usage;
}

/**
 * Recommends the survivor customer within a duplicate group.
 * Strict priority:
 *   1. Sepidar POS profile (`صندوق سپیدار`) ALWAYS prioritized first
 *   2. Connected accounting subledger (`accountingCode`)
 *   3. Higher ERP reference count (orders/treasury/settlements/barter)
 *   4. Non-placeholder real name & valid mobile phone
 *   5. More populated profile fields
 */
export function pickRecommendedCustomerSurvivor(
  groupCustomers: Customer[],
  usageById: Record<string, CustomerUsageSummary>
): string {
  const sorted = [...groupCustomers].sort((a, b) => {
    const ua = usageById[a.id];
    const ub = usageById[b.id];

    // 1. Sepidar POS priority (explicit requirement)
    const sepA = ua?.isSepidar ? 1 : 0;
    const sepB = ub?.isSepidar ? 1 : 0;
    if (sepA !== sepB) return sepB - sepA;

    // 2. Active accounting subledger code
    const accA = ua?.hasAccountingCode ? 1 : 0;
    const accB = ub?.hasAccountingCode ? 1 : 0;
    if (accA !== accB) return accB - accA;

    // 3. Real (non-placeholder) customer name
    const nameA = ua?.hasRealName ? 1 : 0;
    const nameB = ub?.hasRealName ? 1 : 0;
    if (nameA !== nameB) return nameB - nameA;

    // 4. Higher active-period reference count
    const refsA = ua?.totalClientRefsCount || 0;
    const refsB = ub?.totalClientRefsCount || 0;
    if (refsA !== refsB) return refsB - refsA;

    // 5. Valid Iranian mobile
    const mobA = normalizeIranMobileStrict(a.phone) ? 1 : 0;
    const mobB = normalizeIranMobileStrict(b.phone) ? 1 : 0;
    if (mobA !== mobB) return mobB - mobA;

    // 6. More populated fields
    const fillA = ua?.filledFieldsCount || 0;
    const fillB = ub?.filledFieldsCount || 0;
    if (fillA !== fillB) return fillB - fillA;

    // 7. Prefer non-auto-generated online stub ID
    const stubA = String(a.id).startsWith('cust-onl-') ? 1 : 0;
    const stubB = String(b.id).startsWith('cust-onl-') ? 1 : 0;
    if (stubA !== stubB) return stubA - stubB;

    return String(a.code || a.id).localeCompare(String(b.code || b.id));
  });
  return sorted[0]?.id || groupCustomers[0]?.id || '';
}

const COMPARABLE_CUSTOMER_FIELDS: Array<keyof Customer> = [
  'code',
  'accountingCode',
  'name',
  'type',
  'customerSource',
  'categoryId',
  'contactPerson',
  'nationalId',
  'economicCode',
  'registrationNo',
  'phone',
  'tel',
  'additionalPhones',
  'email',
  'province',
  'city',
  'postalCode',
  'address',
  'deliveryAddress',
  'discountPercent',
  'creditLimit',
  'settlementPeriodDays',
  'paymentTerms',
  'salesAgent',
  'gender',
  'birthdayJalali',
  'marketingSmsOptIn',
  'status',
  'notes',
];

function computeDifferingCustomerFields(customers: Customer[]): string[] {
  const differing: string[] = [];
  for (const key of COMPARABLE_CUSTOMER_FIELDS) {
    const vals = new Set(
      customers.map((c) => {
        const v = c[key];
        if (v === undefined || v === null) return '';
        if (Array.isArray(v)) return JSON.stringify(v);
        return String(v).trim();
      })
    );
    if (vals.size > 1) {
      differing.push(String(key));
    }
  }
  return differing;
}

export function detectDuplicateCustomers(
  db: AppDatabase,
  activePeriodId: string
): DuplicateCustomerGroup[] {
  const periodCustomers = (db.customers || []).filter(
    (c) => String(c.periodId || '') === activePeriodId
  );
  if (periodCustomers.length < 2) return [];

  const usageById = computeCustomerUsageMap(db, activePeriodId, periodCustomers);

  const parent = new Map<string, string>();
  for (const c of periodCustomers) parent.set(c.id, c.id);

  const find = (id: string): string => {
    let cur = parent.get(id) || id;
    while (cur !== parent.get(cur)) {
      cur = parent.get(cur) || cur;
    }
    let node = id;
    while (node !== cur) {
      const nxt = parent.get(node) || cur;
      parent.set(node, cur);
      node = nxt;
    }
    return cur;
  };

  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(rb, ra);
  };

  const pairReasons = new Map<string, Set<CustomerDuplicateMatchReason>>();
  const recordReason = (aId: string, bId: string, reason: CustomerDuplicateMatchReason) => {
    const key = aId < bId ? `${aId}::${bId}` : `${bId}::${aId}`;
    const set = pairReasons.get(key) || new Set<CustomerDuplicateMatchReason>();
    set.add(reason);
    pairReasons.set(key, set);
    union(aId, bId);
  };

  // Bucket 1: Normalized phone numbers (phone + tel + additionalPhones + addresses)
  const phoneBuckets = new Map<string, Customer[]>();
  for (const c of periodCustomers) {
    for (const phKey of extractCustomerPhones(c)) {
      const arr = phoneBuckets.get(phKey) || [];
      arr.push(c);
      phoneBuckets.set(phKey, arr);
    }
  }
  for (const list of phoneBuckets.values()) {
    if (list.length < 2) continue;
    for (let i = 1; i < list.length; i++) {
      if (list[0].id !== list[i].id) {
        recordReason(list[0].id, list[i].id, 'same_phone');
      }
    }
  }

  // Bucket 2: National ID / Corporate Identification Code
  const natBuckets = new Map<string, Customer[]>();
  for (const c of periodCustomers) {
    const nk = canonicalNationalIdKey(c.nationalId);
    if (!nk) continue;
    const arr = natBuckets.get(nk) || [];
    arr.push(c);
    natBuckets.set(nk, arr);
  }
  for (const list of natBuckets.values()) {
    if (list.length < 2) continue;
    for (let i = 1; i < list.length; i++) {
      recordReason(list[0].id, list[i].id, 'national_id');
    }
  }

  // Bucket 3: Customer / Sepidar / Accounting Code (canonical & leading zero)
  const codeBuckets = new Map<string, Customer[]>();
  for (const c of periodCustomers) {
    const keys = new Set<string>();
    const ck1 = canonicalCustomerCodeKey(c.code);
    const ck2 = canonicalCustomerCodeKey(c.sepidarSourceCode);
    const ck3 = canonicalCustomerCodeKey(c.accountingCode);
    if (ck1 && !ck1.startsWith('c-')) keys.add(ck1);
    if (ck2) keys.add(ck2);
    if (ck3) keys.add(ck3);
    for (const key of keys) {
      const arr = codeBuckets.get(key) || [];
      if (!arr.some((x) => x.id === c.id)) arr.push(c);
      codeBuckets.set(key, arr);
    }
  }
  for (const list of codeBuckets.values()) {
    if (list.length < 2) continue;
    for (let i = 1; i < list.length; i++) {
      const rawA = toEnglishDigits(String(list[0].code || list[0].accountingCode || '')).trim();
      const rawB = toEnglishDigits(String(list[i].code || list[i].accountingCode || '')).trim();
      const reason: CustomerDuplicateMatchReason =
        rawA !== rawB ? 'leading_zero_code' : 'exact_code';
      recordReason(list[0].id, list[i].id, reason);
    }
  }

  // Bucket 4: Normalized real Persian display names
  const nameBuckets = new Map<string, Customer[]>();
  for (const c of periodCustomers) {
    const nk = canonicalCustomerNameKey(c.name, c.phone);
    if (!nk) continue;
    const arr = nameBuckets.get(nk) || [];
    arr.push(c);
    nameBuckets.set(nk, arr);
  }
  for (const list of nameBuckets.values()) {
    if (list.length < 2) continue;
    for (let i = 1; i < list.length; i++) {
      recordReason(list[0].id, list[i].id, 'duplicate_name');
    }
  }

  // Collect connected components
  const groupsByRoot = new Map<string, Customer[]>();
  for (const c of periodCustomers) {
    const root = find(c.id);
    const arr = groupsByRoot.get(root) || [];
    arr.push(c);
    groupsByRoot.set(root, arr);
  }

  const groups: DuplicateCustomerGroup[] = [];
  for (const members of groupsByRoot.values()) {
    if (members.length < 2) continue;

    const reasonsSet = new Set<CustomerDuplicateMatchReason>();
    for (let i = 0; i < members.length; i++) {
      for (let j = i + 1; j < members.length; j++) {
        const aId = members[i].id;
        const bId = members[j].id;
        const key = aId < bId ? `${aId}::${bId}` : `${bId}::${aId}`;
        const pairSet = pairReasons.get(key);
        if (pairSet) {
          for (const r of pairSet) reasonsSet.add(r);
        }
      }
    }

    const recommendedSurvivorId = pickRecommendedCustomerSurvivor(members, usageById);
    const sortedMembers = [...members].sort((a, b) => {
      if (a.id === recommendedSurvivorId) return -1;
      if (b.id === recommendedSurvivorId) return 1;
      return (usageById[b.id]?.totalClientRefsCount || 0) - (usageById[a.id]?.totalClientRefsCount || 0);
    });

    const groupUsage: Record<string, CustomerUsageSummary> = {};
    for (const m of sortedMembers) groupUsage[m.id] = usageById[m.id];

    const combinedPhones = collectCombinedPhones(sortedMembers);
    const canonicalPhone =
      combinedPhones.find((ph) => isIranMobilePhone(ph)) || combinedPhones[0] || null;
    const canonicalNationalId =
      sortedMembers.map((m) => canonicalNationalIdKey(m.nationalId)).find(Boolean) || null;
    const canonicalCode =
      sortedMembers.map((m) => canonicalCustomerCodeKey(m.code)).find(Boolean) || null;
    const canonicalName =
      sortedMembers
        .map((m) => canonicalCustomerNameKey(m.name, m.phone))
        .find(Boolean) || null;

    const reasons = Array.from(reasonsSet);
    const stableKey = sortedMembers
      .map((m) => m.id)
      .sort()
      .join('|');

    groups.push({
      groupId: `custgrp:${stableKey}`,
      reasons: reasons.length > 0 ? reasons : ['same_phone'],
      canonicalPhone,
      canonicalNationalId,
      canonicalCode,
      canonicalName,
      customers: sortedMembers,
      usageByCustomerId: groupUsage,
      recommendedSurvivorId,
      differingFieldKeys: computeDifferingCustomerFields(sortedMembers),
      combinedPhones,
    });
  }

  return groups.sort((a, b) => {
    const refA = a.customers.reduce((s, c) => s + (a.usageByCustomerId[c.id]?.totalClientRefsCount || 0), 0);
    const refB = b.customers.reduce((s, c) => s + (b.usageByCustomerId[c.id]?.totalClientRefsCount || 0), 0);
    if (refB !== refA) return refB - refA;
    if (b.customers.length !== a.customers.length) return b.customers.length - a.customers.length;
    return (a.canonicalName || a.canonicalPhone || '').localeCompare(
      b.canonicalName || b.canonicalPhone || '',
      'fa'
    );
  });
}

export function buildManualCustomerDuplicateGroup(
  db: AppDatabase,
  activePeriodId: string,
  selectedCustomers: Customer[]
): DuplicateCustomerGroup | null {
  if (selectedCustomers.length < 2) return null;
  const usageById = computeCustomerUsageMap(db, activePeriodId, selectedCustomers);
  const recommendedSurvivorId = pickRecommendedCustomerSurvivor(selectedCustomers, usageById);
  const sortedMembers = [...selectedCustomers].sort((a, b) => {
    if (a.id === recommendedSurvivorId) return -1;
    if (b.id === recommendedSurvivorId) return 1;
    return 0;
  });
  const combinedPhones = collectCombinedPhones(sortedMembers);
  return {
    groupId: `custmanual:${sortedMembers.map((m) => m.id).sort().join('|')}`,
    reasons: ['same_phone'],
    canonicalPhone: combinedPhones[0] || null,
    canonicalNationalId:
      sortedMembers.map((m) => canonicalNationalIdKey(m.nationalId)).find(Boolean) || null,
    canonicalCode: sortedMembers[0]?.code || null,
    canonicalName: sortedMembers[0]?.name || null,
    customers: sortedMembers,
    usageByCustomerId: usageById,
    recommendedSurvivorId,
    differingFieldKeys: computeDifferingCustomerFields(sortedMembers),
    combinedPhones,
  };
}

function mergeAddresses(members: Customer[]): CustomerAddress[] {
  const result: CustomerAddress[] = [];
  const seenKeys = new Set<string>();
  for (const m of members) {
    if (Array.isArray(m.addresses)) {
      for (const a of m.addresses) {
        if (!a || (!a.address && !a.label)) continue;
        const key = normalizePersianString(
          `${a.address || ''}|${a.postalCode || ''}|${normalizeCustomerPhoneKey(a.receiverPhone)}`
        );
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);
        result.push({ ...a });
      }
    }
    if (m.address && String(m.address).trim()) {
      const addrNorm = normalizePersianString(`${m.address}|${m.postalCode || ''}|`);
      const alreadyHas = result.some(
        (x) => normalizePersianString(x.address) === normalizePersianString(m.address)
      );
      if (!alreadyHas && !seenKeys.has(addrNorm)) {
        seenKeys.add(addrNorm);
        result.push({
          id: `addr-merged-${m.id}`,
          label: isSepidarCustomerProfile(m) ? 'نشانی سپیدار' : 'نشانی ثبت‌شده',
          address: String(m.address).trim(),
          postalCode: m.postalCode ? String(m.postalCode).trim() : undefined,
          receiverPhone: normalizeCustomerPhoneKey(m.phone) || undefined,
          receiverName: !isPlaceholderCustomerName(m.name, m.phone) ? m.name : undefined,
          isDefault: result.length === 0,
        });
      }
    }
  }
  if (result.length > 0 && !result.some((a) => a.isDefault)) {
    result[0] = { ...result[0], isDefault: true };
  }
  return result;
}

function mergeBankAccounts(members: Customer[]): CustomerBankAccount[] {
  const result: CustomerBankAccount[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    for (const b of m.bankAccounts || []) {
      const key = `${b.shaba || ''}|${b.cardNo || ''}|${b.accountNo || ''}`.replace(/\s+/g, '');
      if (!key || key === '||' || seen.has(key)) continue;
      seen.add(key);
      result.push({ ...b });
    }
  }
  return result;
}

/**
 * Builds the default unified Customer object for a duplicate group given a survivorId.
 * - Keeps Sepidar metadata & primary fields of the survivor.
 * - Preserves BOTH / ALL unique phone numbers (`phone`, `tel`, `additionalPhones`).
 * - Combines channels (`online_store` + `in_store` => `both`), verification flags,
 *   addresses, bank accounts, preferred products, and non-placeholder names.
 */
export function buildDefaultMergedCustomer(
  group: DuplicateCustomerGroup,
  survivorId: string
): Customer {
  const survivor =
    group.customers.find((c) => c.id === survivorId) || group.customers[0];
  const others = group.customers.filter((c) => c.id !== survivor.id);
  const ordered = [survivor, ...others];

  const pickBestText = (
    getter: (c: Customer) => string | undefined,
    rejectPlaceholderName = false
  ): string => {
    for (const c of ordered) {
      const val = String(getter(c) ?? '').trim();
      if (!val) continue;
      if (rejectPlaceholderName && isPlaceholderCustomerName(val, c.phone)) continue;
      return val;
    }
    return String(getter(survivor) ?? '').trim();
  };

  // Collect ALL unique normalized phone numbers from survivor + merged duplicates
  const allPhones = collectCombinedPhones(ordered);
  const survivorPrimaryNorm = normalizeCustomerPhoneKey(survivor.phone);
  const primaryPhone =
    (survivorPrimaryNorm && isIranMobilePhone(survivorPrimaryNorm)
      ? survivorPrimaryNorm
      : null) ||
    allPhones.find((ph) => isIranMobilePhone(ph)) ||
    survivorPrimaryNorm ||
    allPhones[0] ||
    String(survivor.phone || '').trim();

  const survivorTelNorm = normalizeCustomerPhoneKey(survivor.tel);
  const bestLandline =
    (survivorTelNorm && !isIranMobilePhone(survivorTelNorm) ? survivorTelNorm : null) ||
    allPhones.find((ph) => ph !== primaryPhone && !isIranMobilePhone(ph)) ||
    survivorTelNorm ||
    undefined;

  const additionalPhones = allPhones.filter(
    (ph) => ph !== primaryPhone && ph !== bestLandline
  );

  // Merge channel source (`in_store` + `online_store` -> `both`)
  const sources = new Set<CustomerChannelSource>();
  let hasOnline = false;
  for (const c of ordered) {
    if (c.customerSource) sources.add(c.customerSource);
    else sources.add(isSepidarCustomerProfile(c) ? 'in_store' : 'in_store');
    if (
      c.hasOnlineAccount ||
      c.customerSource === 'online_store' ||
      c.customerSource === 'both' ||
      String(c.id || '').startsWith('cust-onl-')
    ) {
      hasOnline = true;
      sources.add('online_store');
    }
    if (isSepidarCustomerProfile(c)) {
      sources.add('in_store');
    }
  }
  const mergedSource: CustomerChannelSource =
    sources.has('both') || (sources.has('in_store') && sources.has('online_store'))
      ? 'both'
      : sources.has('online_store')
        ? 'online_store'
        : 'in_store';

  const sepidarDonor = ordered.find((c) => isSepidarCustomerProfile(c));
  const mergedAddresses = mergeAddresses(ordered);
  const mergedBanks = mergeBankAccounts(ordered);

  const preferredProductIds = Array.from(
    new Set(
      ordered.flatMap((c) => (Array.isArray(c.preferredProductIds) ? c.preferredProductIds : []))
    )
  );

  const mergedNotesParts = Array.from(
    new Set(
      ordered
        .map((c) => String(c.notes || '').trim())
        .filter(Boolean)
    )
  );

  const maxCreditLimit = Math.max(0, ...ordered.map((c) => Number(c.creditLimit || 0)));
  const maxDiscount = Math.max(0, ...ordered.map((c) => Number(c.discountPercent || 0)));
  const maxSettlementDays = Math.max(
    0,
    ...ordered.map((c) => Number(c.settlementPeriodDays || 0))
  );

  const verifiedDonor = ordered.find((c) => c.mobileVerified);
  const onlineBranchDonor = ordered.find((c) => c.defaultBranchId);

  return {
    ...survivor,
    code: String(survivor.code || '').trim() || pickBestText((c) => c.code),
    accountingCode: pickBestText((c) => c.accountingCode) || undefined,
    name: pickBestText((c) => c.name, true) || survivor.name,
    type:
      survivor.type && survivor.type !== 'حقیقی'
        ? survivor.type
        : ordered.find((c) => c.type && c.type !== 'حقیقی')?.type || survivor.type || 'حقیقی',
    customerSource: mergedSource,
    hasOnlineAccount: hasOnline || Boolean(survivor.hasOnlineAccount),
    mobileVerified: Boolean(verifiedDonor),
    verifiedAt: verifiedDonor?.verifiedAt || survivor.verifiedAt,
    gender: (ordered.find((c) => c.gender)?.gender || survivor.gender || '') as Customer['gender'],
    birthdayJalali: pickBestText((c) => c.birthdayJalali) || undefined,
    marketingSmsOptIn: ordered.some((c) => Boolean(c.marketingSmsOptIn)),
    defaultBranchId: onlineBranchDonor?.defaultBranchId || survivor.defaultBranchId,
    categoryId: pickBestText((c) => c.categoryId) || undefined,
    contactPerson: pickBestText((c) => c.contactPerson, true) || undefined,
    nationalId: pickBestText((c) => c.nationalId) || undefined,
    economicCode: pickBestText((c) => c.economicCode) || undefined,
    registrationNo: pickBestText((c) => c.registrationNo) || undefined,
    phone: primaryPhone,
    tel: bestLandline,
    additionalPhones: additionalPhones.length > 0 ? additionalPhones : undefined,
    fax: pickBestText((c) => c.fax) || undefined,
    email: pickBestText((c) => c.email) || undefined,
    province: pickBestText((c) => c.province) || undefined,
    city: pickBestText((c) => c.city) || undefined,
    postalCode: pickBestText((c) => c.postalCode) || undefined,
    address: pickBestText((c) => c.address) || '',
    deliveryAddress: pickBestText((c) => c.deliveryAddress) || undefined,
    addresses: mergedAddresses.length > 0 ? mergedAddresses : undefined,
    discountPercent: maxDiscount || undefined,
    creditLimit: maxCreditLimit || undefined,
    settlementPeriodDays: maxSettlementDays || undefined,
    paymentTerms:
      survivor.paymentTerms && survivor.paymentTerms !== 'نقدی'
        ? survivor.paymentTerms
        : ordered.find((c) => c.paymentTerms && c.paymentTerms !== 'نقدی')?.paymentTerms ||
          survivor.paymentTerms ||
          'نقدی',
    salesAgent: pickBestText((c) => c.salesAgent) || undefined,
    bankAccounts: mergedBanks.length > 0 ? mergedBanks : undefined,
    preferredProductIds: preferredProductIds.length > 0 ? preferredProductIds : undefined,
    isActive: ordered.some((c) => c.isActive !== false),
    status: survivor.status || (ordered.some((c) => c.isActive !== false) ? 'active' : 'inactive'),
    notes: mergedNotesParts.join(' | ') || undefined,
    ...(sepidarDonor
      ? {
          sourceSystem: sepidarDonor.sourceSystem || 'sepidar',
          sourceLabel: sepidarDonor.sourceLabel || 'سپیدار',
          sepidarSourceId: sepidarDonor.sepidarSourceId || survivor.sepidarSourceId,
          sepidarSourceCode: sepidarDonor.sepidarSourceCode || survivor.sepidarSourceCode,
        }
      : {}),
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Pure client-side helper to remap client-side ERP collections in the active period
 * (used both after server execution and for offline/local fallback mode).
 */
export function mergeDuplicateCustomersInDb(
  db: AppDatabase,
  activePeriodId: string,
  survivorCustomer: Customer,
  duplicateIdsToRemove: string[]
): { updatedDb: AppDatabase; summary: CustomerMergeSummary } {
  const removeSet = new Set(duplicateIdsToRemove.filter((id) => id !== survivorCustomer.id));
  const combinedPhones = collectCombinedPhones([
    survivorCustomer,
    ...(db.customers || []).filter((c) => removeSet.has(c.id)),
  ]);

  const customers = (db.customers || [])
    .filter((c) => !removeSet.has(c.id))
    .map((c) => (c.id === survivorCustomer.id ? { ...survivorCustomer } : c));

  let remappedProductionOrdersCount = 0;
  const customerProductionOrders = (db.customerProductionOrders || []).map((po) => {
    if (po.periodId === activePeriodId && po.customerId && removeSet.has(po.customerId)) {
      remappedProductionOrdersCount++;
      return {
        ...po,
        customerId: survivorCustomer.id,
        customerName: survivorCustomer.name,
        customerPhone: po.customerPhone || survivorCustomer.phone || '',
      };
    }
    return po;
  });

  let remappedTreasuryReceiptsCount = 0;
  const treasuryReceipts = (db.treasuryReceipts || []).map((r) => {
    if (
      r.periodId === activePeriodId &&
      r.counterpartyType === 'customer' &&
      r.counterpartyId &&
      removeSet.has(r.counterpartyId)
    ) {
      remappedTreasuryReceiptsCount++;
      return {
        ...r,
        counterpartyId: survivorCustomer.id,
        counterpartyName: survivorCustomer.name,
      };
    }
    return r;
  });

  let remappedTreasuryPaymentsCount = 0;
  const treasuryPayments = (db.treasuryPayments || []).map((p) => {
    if (
      p.periodId === activePeriodId &&
      p.beneficiaryType === 'customer' &&
      p.beneficiaryId &&
      removeSet.has(p.beneficiaryId)
    ) {
      remappedTreasuryPaymentsCount++;
      return {
        ...p,
        beneficiaryId: survivorCustomer.id,
        beneficiaryName: survivorCustomer.name,
      };
    }
    return p;
  });

  let remappedSettlementsCount = 0;
  const counterpartySettlements = (db.counterpartySettlements || []).map((s) => {
    if (
      s.periodId === activePeriodId &&
      s.partyType === 'customer' &&
      s.partyId &&
      removeSet.has(s.partyId)
    ) {
      remappedSettlementsCount++;
      return {
        ...s,
        partyId: survivorCustomer.id,
        partyName: survivorCustomer.name,
      };
    }
    return s;
  });

  let remappedBarterCount = 0;
  const barterTransactions = (db.barterTransactions || []).map((b) => {
    if (b.periodId !== activePeriodId) return b;
    let changed = false;
    let next = b;
    if (b.partyAType === 'customer' && b.partyAId && removeSet.has(b.partyAId)) {
      changed = true;
      next = { ...next, partyAId: survivorCustomer.id, partyAName: survivorCustomer.name };
    }
    if (b.partyBType === 'customer' && b.partyBId && removeSet.has(b.partyBId)) {
      changed = true;
      next = { ...next, partyBId: survivorCustomer.id, partyBName: survivorCustomer.name };
    }
    if (changed) remappedBarterCount++;
    return next;
  });

  const updatedDb: AppDatabase = {
    ...db,
    customers,
    customerProductionOrders,
    treasuryReceipts,
    treasuryPayments,
    counterpartySettlements,
    barterTransactions,
  };

  return {
    updatedDb,
    summary: {
      survivorId: survivorCustomer.id,
      survivorName: survivorCustomer.name,
      survivorCode: survivorCustomer.code,
      removedCustomerIds: Array.from(removeSet),
      combinedPhones,
      remappedProductionOrdersCount,
      remappedTreasuryReceiptsCount,
      remappedTreasuryPaymentsCount,
      remappedSettlementsCount,
      remappedBarterCount,
    },
  };
}
