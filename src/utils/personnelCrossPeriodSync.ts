import { Period, Personnel, PersonnelBankAccount, PersonnelChild } from '../types';
import { formatWithCommas, toEnglishDigits, toPersianDigits } from './persianUtils';

export type PersonnelSyncCategoryId =
  | 'identity'
  | 'contact'
  | 'family'
  | 'banking'
  | 'insurance'
  | 'documents';

export interface PersonnelSyncCategoryMeta {
  id: PersonnelSyncCategoryId;
  label: string;
}

export const PERSONNEL_SYNC_CATEGORIES: PersonnelSyncCategoryMeta[] = [
  { id: 'identity', label: 'اطلاعات هویتی و پایه' },
  { id: 'contact', label: 'تماس و سکونت' },
  { id: 'family', label: 'تأهل و اولاد' },
  { id: 'banking', label: 'اطلاعات بانکی' },
  { id: 'insurance', label: 'بیمه و سوابق' },
  { id: 'documents', label: 'مدارک پرونده و سفته' }
];

export type PersonnelMatchType = 'attendanceCode' | 'nationalId' | 'employeeCode' | 'fullName';

export type IdentityApprovalReason = 'fullNameMatch' | 'attendanceCodeNameMismatch';

export interface PeriodSummary {
  id: string;
  name: string;
  startDate?: string;
}

export interface SyncableFieldDef {
  key: keyof Personnel;
  label: string;
  category: PersonnelSyncCategoryId;
  kind: 'text' | 'date' | 'code' | 'number' | 'numberZeroIsEmpty' | 'booleanFlag' | 'marital' | 'gender' | 'military' | 'bankAccounts' | 'childrenList';
}

/**
 * فیلدهای مجاز برای مقایسه و یکسان‌سازی بین دوره‌ها.
 * توجه: کد پرسنلی (employeeCode) و کلیه اقلام قراردادی/مالی/حقوقی/تردد/فعالیت دوره‌ای عمداً در این فهرست نیستند
 * تا ساختار ارجاعات و محاسبات هر دوره دست‌نخورده باقی بماند.
 */
export const SYNCABLE_PERSONNEL_FIELDS: SyncableFieldDef[] = [
  // هویتی و پایه
  { key: 'firstName', label: 'نام', category: 'identity', kind: 'text' },
  { key: 'lastName', label: 'نام خانوادگی', category: 'identity', kind: 'text' },
  { key: 'fatherName', label: 'نام پدر', category: 'identity', kind: 'text' },
  { key: 'nationalId', label: 'کد ملی', category: 'identity', kind: 'code' },
  { key: 'birthCertificateNumber', label: 'شماره شناسنامه', category: 'identity', kind: 'code' },
  { key: 'birthDate', label: 'تاریخ تولد', category: 'identity', kind: 'date' },
  { key: 'birthPlace', label: 'محل تولد', category: 'identity', kind: 'text' },
  { key: 'gender', label: 'جنسیت', category: 'identity', kind: 'gender' },
  { key: 'militaryStatus', label: 'وضعیت نظام وظیفه', category: 'identity', kind: 'military' },
  { key: 'attendanceCode', label: 'کد دستگاه حضور و غیاب', category: 'identity', kind: 'code' },
  { key: 'accountCode', label: 'کد تفصیلی حسابداری', category: 'identity', kind: 'code' },
  { key: 'role', label: 'سمت شغلی', category: 'identity', kind: 'text' },

  // تماس و سکونت
  { key: 'mobile', label: 'تلفن همراه', category: 'contact', kind: 'code' },
  { key: 'emergencyMobile', label: 'تلفن تماس اضطراری', category: 'contact', kind: 'code' },
  { key: 'postalCode', label: 'کد پستی', category: 'contact', kind: 'code' },
  { key: 'address', label: 'نشانی محل سکونت', category: 'contact', kind: 'text' },

  // تأهل و اولاد
  { key: 'maritalStatus', label: 'وضعیت تأهل', category: 'family', kind: 'marital' },
  { key: 'childrenCount', label: 'تعداد فرزندان مشمول', category: 'family', kind: 'number' },
  { key: 'childrenList', label: 'فهرست جزئیات فرزندان', category: 'family', kind: 'childrenList' },

  // بانکی
  { key: 'bankAccounts', label: 'حساب‌های بانکی', category: 'banking', kind: 'bankAccounts' },
  { key: 'bankName', label: 'نام بانک (فیلد پایه)', category: 'banking', kind: 'text' },
  { key: 'bankAccount', label: 'شماره حساب (فیلد پایه)', category: 'banking', kind: 'code' },
  { key: 'shaba', label: 'شماره شبا (فیلد پایه)', category: 'banking', kind: 'code' },
  { key: 'cardNo', label: 'شماره کارت (فیلد پایه)', category: 'banking', kind: 'code' },

  // بیمه و سوابق
  { key: 'insuranceCode', label: 'شماره بیمه تأمین اجتماعی', category: 'insurance', kind: 'code' },
  { key: 'entryDate', label: 'تاریخ استخدام / شروع همکاری', category: 'insurance', kind: 'date' },
  { key: 'seniorityBaseStartDate', label: 'تاریخ مبنای پایه سنوات', category: 'insurance', kind: 'date' },
  { key: 'insuranceDate', label: 'تاریخ شروع بیمه', category: 'insurance', kind: 'date' },
  { key: 'insuranceHistory', label: 'سابقه بیمه (متنی/ماه)', category: 'insurance', kind: 'text' },
  { key: 'insuranceHistoryDays', label: 'سابقه بیمه (روز)', category: 'insurance', kind: 'numberZeroIsEmpty' },
  { key: 'hasSupplementaryInsurance', label: 'پوشش بیمه تکمیلی', category: 'insurance', kind: 'booleanFlag' },
  { key: 'supplementaryInsuranceDate', label: 'تاریخ شروع بیمه تکمیلی', category: 'insurance', kind: 'date' },

  // مدارک پرونده و سفته
  { key: 'hasNationalCardCopy', label: 'کپی کارت ملی', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasBirthCertificatePagesCopy', label: 'کپی تمام صفحات شناسنامه', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasPhoto', label: 'عکس پرسنلی', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasSocialSecurityRegistrationForm', label: 'فرم ثبت‌نام تأمین اجتماعی', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasHealthCard', label: 'کارت بهداشت', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasPreEmploymentExam', label: 'معاینات بدو استخدام', category: 'documents', kind: 'booleanFlag' },
  { key: 'hasPromissoryNote', label: 'تحویل سفته حسن انجام کار', category: 'documents', kind: 'booleanFlag' },
  { key: 'promissoryNoteNumber', label: 'شماره سفته', category: 'documents', kind: 'code' },
  { key: 'promissoryNoteIssuerName', label: 'نام ضامن / صادرکننده سفته', category: 'documents', kind: 'text' },
  { key: 'promissoryNoteAmount', label: 'مبلغ سفته (ریال)', category: 'documents', kind: 'numberZeroIsEmpty' }
];

const EMPTY_STRING_PLACEHOLDERS = new Set([
  '',
  '-',
  '—',
  '--',
  'ثبت نشده',
  'ندارد',
  'نامشخص',
  'null',
  'undefined'
]);

export function normalizePersianForMatch(input?: string | null): string {
  if (!input) return '';
  return toEnglishDigits(String(input))
    .replace(/[\u200B-\u200D\uFEFF\u200C]/g, ' ')
    .replace(/[يی]/g, 'ی')
    .replace(/[كک]/g, 'ک')
    .replace(/[آأإ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function normalizeAttendanceCodeKey(input?: string | null): string {
  if (!input) return '';
  const cleaned = toEnglishDigits(String(input)).replace(/[\s-]+/g, '').trim();
  if (!cleaned || EMPTY_STRING_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  if (/^\d+$/.test(cleaned)) {
    const stripped = cleaned.replace(/^0+/, '');
    return stripped; // returns '' if all zeros (e.g. "0" or "000")
  }
  return cleaned.toUpperCase();
}

export function normalizeNationalIdKey(input?: string | null): string {
  if (!input) return '';
  const digits = toEnglishDigits(String(input)).replace(/\D+/g, '');
  if (digits.length < 8) return '';
  if (/^0+$/.test(digits)) return '';
  return digits;
}

export function normalizeEmployeeCodeKey(input?: string | null): string {
  if (!input) return '';
  const cleaned = toEnglishDigits(String(input)).trim();
  if (!cleaned || EMPTY_STRING_PLACEHOLDERS.has(cleaned.toLowerCase())) return '';
  return cleaned;
}

export function getPersonnelDisplayName(p: Personnel): string {
  const combined = `${(p.firstName || '').trim()} ${(p.lastName || '').trim()}`.trim();
  if (combined) return combined;
  return (p.fullName || '').trim() || `کد ${toPersianDigits(p.employeeCode || '-')}`;
}

export function normalizeFullNameKey(p: Personnel): string {
  const combined = `${(p.firstName || '').trim()} ${(p.lastName || '').trim()}`.trim();
  const base = combined || (p.fullName || '').trim();
  const norm = normalizePersianForMatch(base);
  // Require at least 3 chars so single-letter garbage doesn't falsely pair
  return norm.length >= 3 ? norm : '';
}

function getNormalizedLastNameCompact(p: Personnel): string {
  const explicitLast = normalizePersianForMatch(p.lastName).replace(/\s+/g, '');
  if (explicitLast.length >= 2) return explicitLast;
  const full = normalizeFullNameKey(p);
  if (!full) return '';
  const parts = full.split(' ').filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 1] : '';
}

function areNamesCompatibleForAttendanceMatch(a: Personnel, b: Personnel): boolean {
  const fullA = normalizeFullNameKey(a);
  const fullB = normalizeFullNameKey(b);
  if (!fullA || !fullB) return true;

  const compactA = fullA.replace(/\s+/g, '');
  const compactB = fullB.replace(/\s+/g, '');
  if (compactA === compactB) return true;
  if (compactA.includes(compactB) || compactB.includes(compactA)) return true;

  const lastA = getNormalizedLastNameCompact(a);
  const lastB = getNormalizedLastNameCompact(b);
  if (lastA.length >= 2 && lastB.length >= 2 && lastA === lastB) return true;

  return false;
}

function groupHasAttendanceNameMismatch(records: MatchedPersonPeriodRecord[]): boolean {
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      if (!areNamesCompatibleForAttendanceMatch(records[i].record, records[j].record)) {
        return true;
      }
    }
  }
  return false;
}

function normalizeDateKey(val: unknown): string {
  if (val === null || val === undefined) return '';
  const raw = toEnglishDigits(String(val)).trim();
  if (!raw || EMPTY_STRING_PLACEHOLDERS.has(raw.toLowerCase())) return '';
  const parts = raw.replace(/[-_.\s/]+/g, '/').split('/').filter(Boolean);
  if (parts.length === 3) {
    const [a, b, c] = parts.map(x => parseInt(x, 10));
    if (!isNaN(a) && !isNaN(b) && !isNaN(c)) {
      const y = c > 1300 ? c : a;
      const m = b;
      const d = c > 1300 ? a : c;
      return `${y}/${String(m).padStart(2, '0')}/${String(d).padStart(2, '0')}`;
    }
  }
  return raw;
}

function cleanBankAccounts(val: unknown): PersonnelBankAccount[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((item): item is PersonnelBankAccount => Boolean(item && typeof item === 'object'))
    .map(item => ({
      bankName: String(item.bankName || '').trim(),
      accountNo: String(item.accountNo || '').trim(),
      shaba: String(item.shaba || '').trim(),
      cardNo: String(item.cardNo || '').trim()
    }))
    .filter(item => Boolean(item.bankName || item.accountNo || item.shaba || item.cardNo));
}

function cleanChildrenList(val: unknown): PersonnelChild[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((item): item is PersonnelChild => Boolean(item && typeof item === 'object'))
    .map(item => ({
      gender: item.gender === 'دختر' ? 'دختر' : 'پسر',
      age: Number(item.age) || 0,
      subjectToAllowance: Boolean(item.subjectToAllowance),
      isStudent: Boolean(item.isStudent)
    }));
}

function inspectFieldValue(
  record: Personnel,
  field: SyncableFieldDef
): { isEmpty: boolean; canonicalKey: string; rawValue: unknown; displayValue: string } {
  const raw = record[field.key];

  switch (field.kind) {
    case 'booleanFlag': {
      const boolVal = Boolean(raw);
      if (!boolVal) {
        return { isEmpty: true, canonicalKey: '', rawValue: false, displayValue: 'ثبت نشده' };
      }
      return { isEmpty: false, canonicalKey: 'true', rawValue: true, displayValue: 'دارد / تایید شده' };
    }

    case 'marital': {
      let status: 'مجرد' | 'متاهل' | '' = '';
      if (raw === 'متاهل' || raw === 'مجرد') {
        status = raw;
      } else if (typeof record.isMarried === 'boolean') {
        status = record.isMarried ? 'متاهل' : 'مجرد';
      }
      if (!status) {
        return { isEmpty: true, canonicalKey: '', rawValue: undefined, displayValue: 'ثبت نشده' };
      }
      return { isEmpty: false, canonicalKey: status, rawValue: status, displayValue: status };
    }

    case 'gender': {
      if (raw !== 'مرد' && raw !== 'زن') {
        return { isEmpty: true, canonicalKey: '', rawValue: undefined, displayValue: 'ثبت نشده' };
      }
      return { isEmpty: false, canonicalKey: raw, rawValue: raw, displayValue: raw };
    }

    case 'military': {
      const str = typeof raw === 'string' ? raw.trim() : '';
      if (!str || EMPTY_STRING_PLACEHOLDERS.has(str.toLowerCase())) {
        return { isEmpty: true, canonicalKey: '', rawValue: '', displayValue: 'ثبت نشده' };
      }
      return { isEmpty: false, canonicalKey: normalizePersianForMatch(str), rawValue: str, displayValue: str };
    }

    case 'date': {
      const norm = normalizeDateKey(raw);
      if (!norm) {
        return { isEmpty: true, canonicalKey: '', rawValue: '', displayValue: 'ثبت نشده' };
      }
      return {
        isEmpty: false,
        canonicalKey: norm,
        rawValue: norm,
        displayValue: toPersianDigits(norm)
      };
    }

    case 'code': {
      const str = raw !== null && raw !== undefined ? String(raw).trim() : '';
      const normCheck = normalizePersianForMatch(str);
      if (!str || EMPTY_STRING_PLACEHOLDERS.has(normCheck)) {
        return { isEmpty: true, canonicalKey: '', rawValue: '', displayValue: 'ثبت نشده' };
      }
      if (field.key === 'attendanceCode') {
        const canonicalAtt = normalizeAttendanceCodeKey(str);
        if (!canonicalAtt) {
          return { isEmpty: true, canonicalKey: '', rawValue: '', displayValue: 'ثبت نشده' };
        }
        return {
          isEmpty: false,
          canonicalKey: canonicalAtt,
          rawValue: str,
          displayValue: toPersianDigits(str)
        };
      }
      const canonical = toEnglishDigits(str).replace(/[\s-]+/g, '').toUpperCase();
      return {
        isEmpty: false,
        canonicalKey: canonical,
        rawValue: str,
        displayValue: toPersianDigits(str)
      };
    }

    case 'number': {
      if (raw === null || raw === undefined || raw === '' || Number.isNaN(Number(raw))) {
        return { isEmpty: true, canonicalKey: '', rawValue: undefined, displayValue: 'ثبت نشده' };
      }
      const num = Number(raw);
      return {
        isEmpty: false,
        canonicalKey: String(num),
        rawValue: num,
        displayValue: toPersianDigits(formatWithCommas(num))
      };
    }

    case 'numberZeroIsEmpty': {
      const num = Number(raw);
      if (raw === null || raw === undefined || raw === '' || Number.isNaN(num) || num <= 0) {
        return { isEmpty: true, canonicalKey: '', rawValue: 0, displayValue: 'ثبت نشده' };
      }
      const suffix = field.key === 'promissoryNoteAmount' ? ' ریال' : field.key === 'insuranceHistoryDays' ? ' روز' : '';
      return {
        isEmpty: false,
        canonicalKey: String(num),
        rawValue: num,
        displayValue: `${toPersianDigits(formatWithCommas(num))}${suffix}`
      };
    }

    case 'bankAccounts': {
      const cleaned = cleanBankAccounts(raw);
      if (cleaned.length === 0) {
        return { isEmpty: true, canonicalKey: '', rawValue: [], displayValue: 'ثبت نشده' };
      }
      const canonicalParts = cleaned
        .map(b =>
          [
            normalizePersianForMatch(b.bankName),
            toEnglishDigits(b.accountNo).replace(/[\s-]+/g, ''),
            toEnglishDigits(b.shaba).replace(/[\s-]+/g, '').toUpperCase(),
            toEnglishDigits(b.cardNo).replace(/[\s-]+/g, '')
          ].join('|')
        )
        .sort();
      const displayParts = cleaned.map(b => {
        const segs: string[] = [];
        if (b.bankName) segs.push(b.bankName);
        if (b.shaba) segs.push(`شبا: ${toPersianDigits(b.shaba)}`);
        if (b.accountNo) segs.push(`حساب: ${toPersianDigits(b.accountNo)}`);
        if (b.cardNo) segs.push(`کارت: ${toPersianDigits(b.cardNo)}`);
        return segs.join(' - ');
      });
      return {
        isEmpty: false,
        canonicalKey: canonicalParts.join('||'),
        rawValue: cleaned,
        displayValue: displayParts.join(' | ')
      };
    }

    case 'childrenList': {
      const cleaned = cleanChildrenList(raw);
      if (cleaned.length === 0) {
        return { isEmpty: true, canonicalKey: '', rawValue: [], displayValue: 'ثبت نشده' };
      }
      const canonicalParts = cleaned
        .map(c => `${c.gender}|${c.age}|${c.subjectToAllowance ? 1 : 0}|${c.isStudent ? 1 : 0}`)
        .sort();
      const summary = cleaned
        .map(c => `${c.gender} ${toPersianDigits(c.age)} ساله${c.subjectToAllowance ? ' (مشمول)' : ''}`)
        .join('، ');
      return {
        isEmpty: false,
        canonicalKey: canonicalParts.join('||'),
        rawValue: cleaned,
        displayValue: `${toPersianDigits(cleaned.length)} فرزند: ${summary}`
      };
    }

    case 'text':
    default: {
      const str = raw !== null && raw !== undefined ? String(raw).trim() : '';
      const norm = normalizePersianForMatch(str);
      if (!str || EMPTY_STRING_PLACEHOLDERS.has(norm)) {
        return { isEmpty: true, canonicalKey: '', rawValue: '', displayValue: 'ثبت نشده' };
      }
      return {
        isEmpty: false,
        canonicalKey: norm,
        rawValue: str,
        displayValue: toPersianDigits(str)
      };
    }
  }
}

export interface PeriodFieldSnapshot {
  periodId: string;
  periodName: string;
  recordId: string;
  isEmpty: boolean;
  canonicalKey: string;
  rawValue: unknown;
  displayValue: string;
}

export interface FieldOptionChoice {
  optionKey: string;
  rawValue: unknown;
  displayValue: string;
  sourcePeriodIds: string[];
  sourcePeriodNames: string[];
}

export interface FieldDiscrepancyItem {
  fieldKey: keyof Personnel;
  label: string;
  category: PersonnelSyncCategoryId;
  kind: 'missing' | 'conflict';
  valuesByPeriod: Record<string, PeriodFieldSnapshot>;
  distinctOptions: FieldOptionChoice[];
  missingPeriodCount: number;
}

export interface MatchedPersonPeriodRecord {
  periodId: string;
  periodName: string;
  record: Personnel;
  matchedBy: PersonnelMatchType;
}

export interface MatchedPersonReport {
  groupId: string;
  displayName: string;
  matchType: PersonnelMatchType;
  requiresNameApproval: boolean;
  approvalReason?: IdentityApprovalReason;
  matchBadgeLabel: string;
  records: MatchedPersonPeriodRecord[];
  discrepancies: FieldDiscrepancyItem[];
  missingCount: number;
  conflictCount: number;
}

export interface PersonnelCrossPeriodReport {
  periods: PeriodSummary[];
  totalMatchedPersons: number;
  personsWithIssues: MatchedPersonReport[];
  fullySyncedCount: number;
  totalMissingFields: number;
  totalConflictFields: number;
  pendingNameMatchCount: number;
}

function canJoinGroup(groupRecords: MatchedPersonPeriodRecord[], candidate: Personnel): boolean {
  if (groupRecords.some(r => r.periodId === candidate.periodId)) {
    return false;
  }
  const candNat = normalizeNationalIdKey(candidate.nationalId);
  if (candNat) {
    for (const item of groupRecords) {
      const existingNat = normalizeNationalIdKey(item.record.nationalId);
      if (existingNat && existingNat !== candNat) {
        return false;
      }
    }
  }
  return true;
}

export function buildPersonnelCrossPeriodReport(
  allPersonnel: Personnel[],
  periodsInput: Period[]
): PersonnelCrossPeriodReport {
  const periodMap = new Map<string, PeriodSummary>();
  const sortedPeriods: PeriodSummary[] = [...(periodsInput || [])]
    .sort((a, b) => (a.startDate || a.id).localeCompare(b.startDate || b.id))
    .map(p => ({ id: p.id, name: p.name || p.id, startDate: p.startDate }));

  for (const p of sortedPeriods) {
    periodMap.set(p.id, p);
  }

  // Ensure any periodId referenced in personnel records is also represented
  for (const emp of allPersonnel || []) {
    if (emp.periodId && !periodMap.has(emp.periodId)) {
      const fallback: PeriodSummary = { id: emp.periodId, name: emp.periodId };
      periodMap.set(emp.periodId, fallback);
      sortedPeriods.push(fallback);
    }
  }
  const periodOrder = new Map<string, number>();
  sortedPeriods.forEach((p, idx) => periodOrder.set(p.id, idx));

  const validRecords = (allPersonnel || []).filter(p => Boolean(p && p.id && p.periodId));

  interface InternalGroup {
    id: string;
    matchType: PersonnelMatchType;
    requiresNameApproval: boolean;
    approvalReason?: IdentityApprovalReason;
    records: MatchedPersonPeriodRecord[];
  }

  const groups: InternalGroup[] = [];
  const assignedRecordIds = new Set<string>();

  const getPeriodName = (periodId: string) => periodMap.get(periodId)?.name || periodId;

  let groupSeq = 1;

  // --- TIER 1: Attendance Code (leading-zero normalized, guarded by National ID + Name Mismatch check) ---
  const byAttCode = new Map<string, Personnel[]>();
  for (const emp of validRecords) {
    const attKey = normalizeAttendanceCodeKey(emp.attendanceCode);
    if (!attKey) continue;
    const list = byAttCode.get(attKey) || [];
    list.push(emp);
    byAttCode.set(attKey, list);
  }

  for (const [, list] of byAttCode.entries()) {
    const sorted = [...list].sort(
      (a, b) => (periodOrder.get(a.periodId) ?? 999) - (periodOrder.get(b.periodId) ?? 999)
    );
    // Partition into compatible sub-groups (never merge two different valid nationalIds)
    const buckets: MatchedPersonPeriodRecord[][] = [];
    for (const emp of sorted) {
      let placed = false;
      for (const bucket of buckets) {
        if (canJoinGroup(bucket, emp)) {
          bucket.push({
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'attendanceCode'
          });
          placed = true;
          break;
        }
      }
      if (!placed) {
        buckets.push([
          {
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'attendanceCode'
          }
        ]);
      }
    }
    for (const bucket of buckets) {
      if (bucket.length >= 2) {
        const hasNameMismatch = groupHasAttendanceNameMismatch(bucket);
        groups.push({
          id: `grp-att-${groupSeq++}`,
          matchType: 'attendanceCode',
          requiresNameApproval: hasNameMismatch,
          approvalReason: hasNameMismatch ? 'attendanceCodeNameMismatch' : undefined,
          records: bucket
        });
        bucket.forEach(r => assignedRecordIds.add(r.record.id));
      }
    }
  }

  // --- TIER 2A: Attach unassigned records to existing Tier-1 groups via National ID ---
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const natKey = normalizeNationalIdKey(emp.nationalId);
    if (!natKey) continue;

    const matchingGroup = groups.find(
      g =>
        canJoinGroup(g.records, emp) &&
        g.records.some(r => normalizeNationalIdKey(r.record.nationalId) === natKey)
    );
    if (matchingGroup) {
      matchingGroup.records.push({
        periodId: emp.periodId,
        periodName: getPeriodName(emp.periodId),
        record: emp,
        matchedBy: 'nationalId'
      });
      assignedRecordIds.add(emp.id);
    }
  }

  // --- TIER 2B: Group remaining unassigned records by National ID ---
  const byNatId = new Map<string, Personnel[]>();
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const natKey = normalizeNationalIdKey(emp.nationalId);
    if (!natKey) continue;
    const list = byNatId.get(natKey) || [];
    list.push(emp);
    byNatId.set(natKey, list);
  }

  for (const [, list] of byNatId.entries()) {
    const distinctPeriodRecords: MatchedPersonPeriodRecord[] = [];
    const seenPeriods = new Set<string>();
    const sorted = [...list].sort(
      (a, b) => (periodOrder.get(a.periodId) ?? 999) - (periodOrder.get(b.periodId) ?? 999)
    );
    for (const emp of sorted) {
      if (seenPeriods.has(emp.periodId)) continue;
      seenPeriods.add(emp.periodId);
      distinctPeriodRecords.push({
        periodId: emp.periodId,
        periodName: getPeriodName(emp.periodId),
        record: emp,
        matchedBy: 'nationalId'
      });
    }
    if (distinctPeriodRecords.length >= 2) {
      groups.push({
        id: `grp-nat-${groupSeq++}`,
        matchType: 'nationalId',
        requiresNameApproval: false,
        records: distinctPeriodRecords
      });
      distinctPeriodRecords.forEach(r => assignedRecordIds.add(r.record.id));
    }
  }

  // --- TIER 2A: Attach unassigned records to existing Tier-1 groups via Employee Code ---
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const empCode = normalizeEmployeeCodeKey(emp.employeeCode);
    if (!empCode) continue;

    const matchingGroup = groups.find(
      g =>
        canJoinGroup(g.records, emp) &&
        g.records.some(r => normalizeEmployeeCodeKey(r.record.employeeCode) === empCode)
    );
    if (matchingGroup) {
      matchingGroup.records.push({
        periodId: emp.periodId,
        periodName: getPeriodName(emp.periodId),
        record: emp,
        matchedBy: 'employeeCode'
      });
      assignedRecordIds.add(emp.id);
    }
  }

  // --- TIER 2B: Group remaining unassigned records by Employee Code ---
  const byEmpCode = new Map<string, Personnel[]>();
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const empCode = normalizeEmployeeCodeKey(emp.employeeCode);
    if (!empCode) continue;
    const list = byEmpCode.get(empCode) || [];
    list.push(emp);
    byEmpCode.set(empCode, list);
  }

  for (const [, list] of byEmpCode.entries()) {
    const sorted = [...list].sort(
      (a, b) => (periodOrder.get(a.periodId) ?? 999) - (periodOrder.get(b.periodId) ?? 999)
    );
    // Partition into compatible sub-groups (never merge two different valid nationalIds)
    const buckets: MatchedPersonPeriodRecord[][] = [];
    for (const emp of sorted) {
      let placed = false;
      for (const bucket of buckets) {
        if (canJoinGroup(bucket, emp)) {
          bucket.push({
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'employeeCode'
          });
          placed = true;
          break;
        }
      }
      if (!placed) {
        buckets.push([
          {
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'employeeCode'
          }
        ]);
      }
    }
    for (const bucket of buckets) {
      if (bucket.length >= 2) {
        groups.push({
          id: `grp-code-${groupSeq++}`,
          matchType: 'employeeCode',
          requiresNameApproval: false,
          records: bucket
        });
        bucket.forEach(r => assignedRecordIds.add(r.record.id));
      }
    }
  }

  // --- TIER 3A: Attach unassigned records to existing groups via Full Name (triggers Name Approval!) ---
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const nameKey = normalizeFullNameKey(emp);
    if (!nameKey) continue;

    const matchingGroup = groups.find(
      g =>
        canJoinGroup(g.records, emp) &&
        g.records.some(r => normalizeFullNameKey(r.record) === nameKey)
    );
    if (matchingGroup) {
      matchingGroup.records.push({
        periodId: emp.periodId,
        periodName: getPeriodName(emp.periodId),
        record: emp,
        matchedBy: 'fullName'
      });
      matchingGroup.requiresNameApproval = true;
      if (!matchingGroup.approvalReason) {
        matchingGroup.approvalReason = 'fullNameMatch';
      }
      assignedRecordIds.add(emp.id);
    }
  }

  // --- TIER 3B: Group remaining unassigned records by Full Name (requires Name Approval) ---
  const byFullName = new Map<string, Personnel[]>();
  for (const emp of validRecords) {
    if (assignedRecordIds.has(emp.id)) continue;
    const nameKey = normalizeFullNameKey(emp);
    if (!nameKey) continue;
    const list = byFullName.get(nameKey) || [];
    list.push(emp);
    byFullName.set(nameKey, list);
  }

  for (const [, list] of byFullName.entries()) {
    const sorted = [...list].sort(
      (a, b) => (periodOrder.get(a.periodId) ?? 999) - (periodOrder.get(b.periodId) ?? 999)
    );
    const buckets: MatchedPersonPeriodRecord[][] = [];
    for (const emp of sorted) {
      let placed = false;
      for (const bucket of buckets) {
        if (canJoinGroup(bucket, emp)) {
          bucket.push({
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'fullName'
          });
          placed = true;
          break;
        }
      }
      if (!placed) {
        buckets.push([
          {
            periodId: emp.periodId,
            periodName: getPeriodName(emp.periodId),
            record: emp,
            matchedBy: 'fullName'
          }
        ]);
      }
    }
    for (const bucket of buckets) {
      if (bucket.length >= 2) {
        groups.push({
          id: `grp-name-${groupSeq++}`,
          matchType: 'fullName',
          requiresNameApproval: true,
          approvalReason: 'fullNameMatch',
          records: bucket
        });
        bucket.forEach(r => assignedRecordIds.add(r.record.id));
      }
    }
  }

  // --- Build discrepancy items per matched person ---
  const personsWithIssues: MatchedPersonReport[] = [];
  let fullySyncedCount = 0;
  let totalMissingFields = 0;
  let totalConflictFields = 0;
  let pendingNameMatchCount = 0;

  for (const g of groups) {
    g.records.sort(
      (a, b) => (periodOrder.get(a.periodId) ?? 999) - (periodOrder.get(b.periodId) ?? 999)
    );

    const discrepancies: FieldDiscrepancyItem[] = [];

    for (const field of SYNCABLE_PERSONNEL_FIELDS) {
      const valuesByPeriod: Record<string, PeriodFieldSnapshot> = {};
      const optionMap = new Map<string, FieldOptionChoice>();
      let missingPeriodCount = 0;

      for (const item of g.records) {
        const inspected = inspectFieldValue(item.record, field);
        valuesByPeriod[item.periodId] = {
          periodId: item.periodId,
          periodName: item.periodName,
          recordId: item.record.id,
          isEmpty: inspected.isEmpty,
          canonicalKey: inspected.canonicalKey,
          rawValue: inspected.rawValue,
          displayValue: inspected.displayValue
        };

        if (inspected.isEmpty) {
          missingPeriodCount += 1;
        } else {
          const existing = optionMap.get(inspected.canonicalKey);
          if (existing) {
            existing.sourcePeriodIds.push(item.periodId);
            existing.sourcePeriodNames.push(item.periodName);
          } else {
            optionMap.set(inspected.canonicalKey, {
              optionKey: inspected.canonicalKey,
              rawValue: inspected.rawValue,
              displayValue: inspected.displayValue,
              sourcePeriodIds: [item.periodId],
              sourcePeriodNames: [item.periodName]
            });
          }
        }
      }

      const distinctOptions = Array.from(optionMap.values());
      if (distinctOptions.length === 0) {
        // Empty in all periods -> nothing to sync
        continue;
      }
      if (distinctOptions.length === 1 && missingPeriodCount === 0) {
        // Identical non-empty value across all periods -> already synced
        continue;
      }

      const kind: 'missing' | 'conflict' = distinctOptions.length > 1 ? 'conflict' : 'missing';
      discrepancies.push({
        fieldKey: field.key,
        label: field.label,
        category: field.category,
        kind,
        valuesByPeriod,
        distinctOptions,
        missingPeriodCount
      });
    }

    if (discrepancies.length === 0) {
      fullySyncedCount += 1;
      continue;
    }

    const missingCount = discrepancies.filter(d => d.kind === 'missing').length;
    const conflictCount = discrepancies.filter(d => d.kind === 'conflict').length;
    totalMissingFields += missingCount;
    totalConflictFields += conflictCount;
    if (g.requiresNameApproval) pendingNameMatchCount += 1;

    // Pick best display name (from latest period that has a name)
    const latestWithName = [...g.records].reverse().find(r => getPersonnelDisplayName(r.record));
    const displayName = latestWithName ? getPersonnelDisplayName(latestWithName.record) : 'پرسنل بدون نام';

    const matchBadgeLabel = g.requiresNameApproval
      ? g.approvalReason === 'attendanceCodeNameMismatch'
        ? 'تطبیق با کد تردد — تفاوت نام (نیازمند تأیید)'
        : g.matchType === 'fullName'
          ? 'تطبیق با نام و نام خانوادگی (نیازمند تأیید)'
          : 'ترکیبی با نام (نیازمند تأیید)'
      : g.matchType === 'attendanceCode'
        ? 'تطبیق با کد تردد'
        : g.matchType === 'nationalId'
          ? 'تطبیق با کد ملی'
          : 'تطبیق با کد پرسنلی';

    personsWithIssues.push({
      groupId: g.id,
      displayName,
      matchType: g.matchType,
      requiresNameApproval: g.requiresNameApproval,
      approvalReason: g.approvalReason,
      matchBadgeLabel,
      records: g.records,
      discrepancies,
      missingCount,
      conflictCount
    });
  }

  // Sort: name-approval items first, then conflicts descending, then missing descending, then name
  personsWithIssues.sort((a, b) => {
    if (a.requiresNameApproval !== b.requiresNameApproval) {
      return a.requiresNameApproval ? -1 : 1;
    }
    if (a.conflictCount !== b.conflictCount) {
      return b.conflictCount - a.conflictCount;
    }
    if (a.missingCount !== b.missingCount) {
      return b.missingCount - a.missingCount;
    }
    return a.displayName.localeCompare(b.displayName, 'fa');
  });

  return {
    periods: sortedPeriods,
    totalMatchedPersons: groups.length,
    personsWithIssues,
    fullySyncedCount,
    totalMissingFields,
    totalConflictFields,
    pendingNameMatchCount
  };
}

export interface FieldSyncSelection {
  enabled: boolean;
  selectedOptionKey: string;
}

/**
 * key format: `${groupId}::${String(fieldKey)}`
 */
export type SyncSelectionMap = Record<string, FieldSyncSelection>;

export function makeSelectionKey(groupId: string, fieldKey: keyof Personnel): string {
  return `${groupId}::${String(fieldKey)}`;
}

function cloneSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(item => (item && typeof item === 'object' ? { ...item } : item));
  }
  if (value && typeof value === 'object') {
    return { ...(value as Record<string, unknown>) };
  }
  return value;
}

export function applyPersonnelCrossPeriodSelections(
  allPersonnel: Personnel[],
  personsWithIssues: MatchedPersonReport[],
  approvedNameGroupIds: Set<string>,
  selections: SyncSelectionMap
): {
  updatedPersonnel: Personnel[];
  updatedRecordsCount: number;
  updatedFieldsCount: number;
  updatedPersonsCount: number;
} {
  // Map recordId -> patch object
  const patchesByRecordId = new Map<string, Partial<Personnel>>();
  let updatedFieldsCount = 0;
  const touchedPersonGroupIds = new Set<string>();

  for (const person of personsWithIssues) {
    if (person.requiresNameApproval && !approvedNameGroupIds.has(person.groupId)) {
      continue;
    }

    for (const disc of person.discrepancies) {
      const sel = selections[makeSelectionKey(person.groupId, disc.fieldKey)];
      if (!sel || !sel.enabled || !sel.selectedOptionKey) continue;

      const chosen = disc.distinctOptions.find(opt => opt.optionKey === sel.selectedOptionKey);
      if (!chosen) continue;

      let fieldChangedAnyRecord = false;
      for (const recWrap of person.records) {
        const snap = disc.valuesByPeriod[recWrap.periodId];
        // Skip records that already match the chosen canonical value
        if (snap && !snap.isEmpty && snap.canonicalKey === chosen.optionKey) {
          continue;
        }

        const existingPatch = patchesByRecordId.get(recWrap.record.id) || {};
        (existingPatch as Record<string, unknown>)[disc.fieldKey as string] = cloneSyncValue(chosen.rawValue);

        // Keep coupled fields coherent
        if (disc.fieldKey === 'maritalStatus') {
          existingPatch.isMarried = chosen.rawValue === 'متاهل';
        }

        patchesByRecordId.set(recWrap.record.id, existingPatch);
        fieldChangedAnyRecord = true;
      }

      if (fieldChangedAnyRecord) {
        updatedFieldsCount += 1;
        touchedPersonGroupIds.add(person.groupId);
      }
    }
  }

  if (patchesByRecordId.size === 0) {
    return {
      updatedPersonnel: allPersonnel,
      updatedRecordsCount: 0,
      updatedFieldsCount: 0,
      updatedPersonsCount: 0
    };
  }

  const updatedPersonnel = allPersonnel.map(emp => {
    const patch = patchesByRecordId.get(emp.id);
    if (!patch) return emp;

    const merged: Personnel = {
      ...emp,
      ...patch
    };

    // Keep fullName synchronized if firstName or lastName was updated
    if (patch.firstName !== undefined || patch.lastName !== undefined) {
      const nextFull = `${(merged.firstName || '').trim()} ${(merged.lastName || '').trim()}`.trim();
      if (nextFull) {
        merged.fullName = nextFull;
      }
    }

    // Mirror patched fields into nested legacy `personnel` object if present
    if (emp.personnel && typeof emp.personnel === 'object') {
      const nestedPatch: Record<string, unknown> = { ...patch };
      if (patch.firstName !== undefined || patch.lastName !== undefined) {
        nestedPatch.fullName = merged.fullName;
      }
      merged.personnel = {
        ...emp.personnel,
        ...nestedPatch
      };
    }

    return merged;
  });

  return {
    updatedPersonnel,
    updatedRecordsCount: patchesByRecordId.size,
    updatedFieldsCount,
    updatedPersonsCount: touchedPersonGroupIds.size
  };
}
