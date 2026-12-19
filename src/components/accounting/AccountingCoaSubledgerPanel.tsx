/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Chart of Accounts (4-Level Hierarchy) & Subledgers Panel.
 * Supports:
 * - Single & bulk deletion of accounts and subledgers (with posted-voucher protection)
 * - Standard Iranian CoA modal supporting BOTH full seed AND individual account creation by level (گروه / کل / معین)
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  Edit3,
  FolderTree,
  Layers,
  Link2,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Table2,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import type { AppDatabase } from '../../types';
import {
  ACCOUNT_CATEGORY_LABELS_FA,
  ACCOUNT_LEVEL_LABELS_FA,
  ACCOUNT_NATURE_LABELS_FA,
  DEFAULT_IRANIAN_COA_SEED,
  SUBLEDGER_TYPE_LABELS_FA,
  type AccAccount,
  type AccExternalAccountMapping,
  type AccSubledger,
  type AccSubledgerType,
  type AccountCategory,
  type AccountLevel,
  type AccountNature,
} from '../../shared/accounting';
import {
  createSingleStandardAccount,
  deleteAccountsApi,
  deleteSubledgersApi,
  saveAccount,
  saveSubledger,
  seedDefaultCoa,
  syncErpSubledgers,
} from '../../services/accountingService';
import {
  createDefaultCoaNumberingConfig,
  getCoaRuleForLevel,
  suggestNextCoaAccountCode,
  suggestNextCoaSubledgerCode,
  type CounterpartySubledgerAuditReport,
  type ErpCoaNumberingConfig,
  type ErpCounterpartyAccountPolicy,
} from '../../shared/erpSuite';
import {
  ensureCounterpartySubledgerApi,
  fetchCoaNumberingConfigApi,
  fetchCounterpartyPolicies,
  fetchCounterpartySubledgerAuditApi,
  saveCounterpartyPolicyApi,
} from '../../services/erpSuiteService';
import { matchPersianString, toPersianDigits } from '../../utils/persianUtils';
import SearchableSelect from '../SearchableSelect';
import { ErpButton, KpiStrip, UnifiedModal } from '../ui/UnifiedErpUi';
import { useErpFeedback } from '../ui/ToastContext';

interface Props {
  db: AppDatabase;
  activeBranchId: string;
  activePeriodId: string;
  accounts: AccAccount[];
  subledgers: AccSubledger[];
  externalMappings?: AccExternalAccountMapping[];
  onRefresh: () => Promise<void>;
}

export const AccountingCoaSubledgerPanel: React.FC<Props> = ({
  db,
  activeBranchId,
  activePeriodId,
  accounts,
  subledgers,
  externalMappings = [],
  onRefresh,
}) => {
  const feedback = useErpFeedback();
  const [section, setSection] = useState<'coa' | 'subledgers' | 'counterparty_policies'>('coa');
  const [coaDisplayMode, setCoaDisplayMode] = useState<'tree' | 'table'>('tree');
  const [subDisplayMode, setSubDisplayMode] = useState<'tree' | 'table'>('tree');
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [openKols, setOpenKols] = useState<Record<string, boolean>>({});
  const [openMoins, setOpenMoins] = useState<Record<string, boolean>>({});
  const [openSubGroups, setOpenSubGroups] = useState<Record<string, boolean>>({});
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [subTypeFilter, setSubTypeFilter] = useState<string>('all');
  const [busy, setBusy] = useState(false);

  // Phase 6: Counterparty control-account policies & unmapped/duplicate audit
  const [policies, setPolicies] = useState<ErpCounterpartyAccountPolicy[]>([]);
  const [cpAudit, setCpAudit] = useState<CounterpartySubledgerAuditReport | null>(null);
  const [coaNumberingConfig, setCoaNumberingConfig] = useState<ErpCoaNumberingConfig>(() =>
    createDefaultCoaNumberingConfig(activeBranchId)
  );
  const [polType, setPolType] = useState<'customer' | 'supplier'>('supplier');
  const [polGroupKey, setPolGroupKey] = useState('__default__');
  const [polGroupLabel, setPolGroupLabel] = useState('عمومی');
  const [polControlAccId, setPolControlAccId] = useState('');
  const [polAutoCreate, setPolAutoCreate] = useState(true);
  const [polPrefix, setPolPrefix] = useState('SUP');

  useEffect(() => {
    let active = true;
    fetchCoaNumberingConfigApi(activeBranchId)
      .then((res) => {
        if (active && res?.config) setCoaNumberingConfig(res.config);
      })
      .catch(() => {
        if (active) setCoaNumberingConfig(createDefaultCoaNumberingConfig(activeBranchId));
      });
    return () => {
      active = false;
    };
  }, [activeBranchId]);

  // Selection for bulk delete
  const [selectedAccIds, setSelectedAccIds] = useState<Set<string>>(new Set());
  const [selectedSubIds, setSelectedSubIds] = useState<Set<string>>(new Set());

  // Delete confirmation modal
  const [deleteConfirm, setDeleteConfirm] = useState<{
    target: 'accounts' | 'subledgers';
    ids?: string[];
    deleteAll?: boolean;
    label: string;
  } | null>(null);

  // Standard Iranian CoA picker modal (full seed OR single by level)
  const [stdModalOpen, setStdModalOpen] = useState(false);
  const [stdLevelTab, setStdLevelTab] = useState<1 | 2 | 3>(1);
  const [stdSearch, setStdSearch] = useState('');

  // Account Modal
  const [accModalOpen, setAccModalOpen] = useState(false);
  const [editingAcc, setEditingAcc] = useState<AccAccount | null>(null);
  const [accCode, setAccCode] = useState('');
  const [accTitle, setAccTitle] = useState('');
  const [accLevel, setAccLevel] = useState<AccountLevel>(3);
  const [accParentId, setAccParentId] = useState('');
  const [accCategory, setAccCategory] = useState<AccountCategory>('expense');
  const [accNature, setAccNature] = useState<AccountNature>('debit');
  const [accPostable, setAccPostable] = useState(true);
  const [accReqSub, setAccReqSub] = useState(false);
  const [accReqCc, setAccReqCc] = useState(false);
  const [accActive, setAccActive] = useState(true);
  const [accDesc, setAccDesc] = useState('');

  // Subledger Modal
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<AccSubledger | null>(null);
  const [subCode, setSubCode] = useState('');
  const [subTitle, setSubTitle] = useState('');
  const [subType, setSubType] = useState<AccSubledgerType>('customer');
  const [subActive, setSubActive] = useState(true);
  const [subNotes, setSubNotes] = useState('');

  const existingAccountCodes = useMemo(() => new Set(accounts.map((a) => a.code)), [accounts]);

  const filteredAccounts = useMemo(() => {
    const q = search.trim();
    return accounts.filter((a) => {
      if (catFilter !== 'all' && a.category !== catFilter) return false;
      if (!q) return true;
      return matchPersianString(a.title, q) || matchPersianString(a.code, q);
    });
  }, [accounts, search, catFilter]);

  const filteredSubledgers = useMemo(() => {
    const q = search.trim();
    return subledgers.filter((s) => {
      if (subTypeFilter !== 'all' && s.subledgerType !== subTypeFilter) return false;
      if (!q) return true;
      return matchPersianString(s.title, q) || matchPersianString(s.code, q);
    });
  }, [subledgers, search, subTypeFilter]);

  const filteredStandardSeed = useMemo(() => {
    const q = stdSearch.trim();
    return DEFAULT_IRANIAN_COA_SEED.filter((item) => {
      if (item.level !== stdLevelTab) return false;
      if (!q) return true;
      return matchPersianString(item.title, q) || matchPersianString(item.code, q);
    });
  }, [stdLevelTab, stdSearch]);

  const openChildAccountModal = (parent: AccAccount) => {
    const nextLevel = Math.min(4, parent.level + 1) as AccountLevel;
    const suggested = suggestNextCoaAccountCode(coaNumberingConfig, nextLevel, accounts, parent);
    setEditingAcc(null);
    setAccCode(suggested);
    setAccTitle('');
    setAccLevel(nextLevel);
    setAccParentId(parent.id);
    setAccCategory(parent.category);
    setAccNature(parent.nature);
    setAccPostable(nextLevel >= 3);
    setAccReqSub(false);
    setAccReqCc(false);
    setAccActive(true);
    setAccDesc('');
    setAccModalOpen(true);
  };

  // Resolve subledger types AND explicit external/Saman Moin <-> Tafsili links
  const subledgersByType = useMemo(() => {
    const map = new Map<AccSubledgerType, AccSubledger[]>();
    for (const s of subledgers) {
      const list = map.get(s.subledgerType) || [];
      list.push(s);
      map.set(s.subledgerType, list);
    }
    return map;
  }, [subledgers]);

  const policyTypesByAccountId = useMemo(() => {
    const map = new Map<string, Set<AccSubledgerType>>();
    for (const p of policies) {
      if (!p.controlAccountId) continue;
      const set = map.get(p.controlAccountId) || new Set<AccSubledgerType>();
      set.add(p.counterpartyType);
      map.set(p.controlAccountId, set);
    }
    return map;
  }, [policies]);

  // Extract Saman (kolCode, moinCode) keys for Saman-transferred Moin accounts & link Saman tafsilis
  const { explicitSubledgersByAccountId, samanMoinAccountIds } = useMemo(() => {
    const byAccountId = new Map<string, AccSubledger[]>();
    const seenPair = new Set<string>();
    const addLink = (accountId: string, sub: AccSubledger) => {
      const key = `${accountId}::${sub.id}`;
      if (seenPair.has(key)) return;
      seenPair.add(key);
      const list = byAccountId.get(accountId) || [];
      list.push(sub);
      byAccountId.set(accountId, list);
    };

    const normalizeCodePart = (raw: string): string =>
      raw
        .trim()
        .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

    const subById = new Map<string, AccSubledger>(subledgers.map((s) => [s.id, s]));
    const accById = new Map<string, AccAccount>(accounts.map((a) => [a.id, a]));

    // 1) Explicit links stored in acc_external_account_mappings (erpAccountId -> erpSubledgerId)
    for (const m of externalMappings) {
      if (m.mappingStatus === 'disabled' || !m.erpAccountId || !m.erpSubledgerId) continue;
      const sub = subById.get(m.erpSubledgerId);
      if (sub) {
        addLink(m.erpAccountId, sub);
      }
    }

    // 2) Backward-compatible & exact Saman (kolCode / moinCode) metadata links for transferred accounts
    const moinAccIdsBySamanKey = new Map<string, string[]>();
    const samanMoinIds = new Set<string>();
    const registerSamanMoin = (kolRaw: string, moinRaw: string, accountId: string) => {
      const kol = normalizeCodePart(kolRaw);
      const moin = normalizeCodePart(moinRaw);
      if (!kol || !moin) return;
      samanMoinIds.add(accountId);
      const key = `${kol}/${moin}`;
      const list = moinAccIdsBySamanKey.get(key) || [];
      if (!list.includes(accountId)) list.push(accountId);
      moinAccIdsBySamanKey.set(key, list);
    };

    for (const acc of accounts) {
      if (acc.level !== 3) continue;
      const desc = acc.description || '';
      const descMatch = desc.match(/منتقل‌شده از معین سامان\s+([^\s/]+)\s*\/\s*([^\s)،)]+)/);
      if (descMatch) {
        registerSamanMoin(descMatch[1], descMatch[2], acc.id);
        continue;
      }
      // Fallback: parent Kol transferred from Saman and Moin code follows `<group>-<kol>-<moin>`
      const parent = acc.parentId ? accById.get(acc.parentId) : undefined;
      if (parent && parent.description?.includes('منتقل‌شده از کل سامان')) {
        const kolMatch = parent.description.match(/منتقل‌شده از کل سامان\s+([^\s)،)]+)/);
        const parts = acc.code.split('-');
        if (kolMatch && parts.length >= 3) {
          registerSamanMoin(kolMatch[1], parts[parts.length - 1], acc.id);
        }
      }
    }

    // Also match any Saman external mapping that references (externalKolCode, externalMoinCode) -> erpSubledgerId
    for (const m of externalMappings) {
      if (m.mappingStatus === 'disabled' || m.sourceSystem !== 'saman' || !m.erpSubledgerId) continue;
      if (!m.externalKolCode || !m.externalMoinCode) continue;
      const sub = subById.get(m.erpSubledgerId);
      if (!sub) continue;
      const key = `${normalizeCodePart(m.externalKolCode)}/${normalizeCodePart(m.externalMoinCode)}`;
      for (const moinAccId of moinAccIdsBySamanKey.get(key) || []) {
        addLink(moinAccId, sub);
      }
    }

    // Match Saman-transferred subledgers via their structured notes: "(کل <kol> / معین <moin1>، <moin2> / شناسه ...)"
    for (const sub of subledgers) {
      if (sub.externalSource !== 'saman' && !sub.code.startsWith('SMN-')) continue;
      const notes = sub.notes || '';
      const regex = /کل\s+([^\s/،)]+)\s*\/\s*معین\s+([^/)]+?)(?=\s*\/|\s*\)|$)/g;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(notes)) !== null) {
        const kol = normalizeCodePart(match[1]);
        const moinTokens = match[2]
          .split(/[،,]+/)
          .map((t) => normalizeCodePart(t))
          .filter(Boolean);
        for (const moin of moinTokens) {
          const accIds = moinAccIdsBySamanKey.get(`${kol}/${moin}`) || [];
          for (const accId of accIds) {
            addLink(accId, sub);
          }
        }
      }
    }

    // Sort linked subledgers numerically by code
    byAccountId.forEach((list) => {
      list.sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    });

    return {
      explicitSubledgersByAccountId: byAccountId,
      samanMoinAccountIds: samanMoinIds,
    };
  }, [accounts, subledgers, externalMappings]);

  const getLinkedSubledgersForAccount = useCallback(
    (acc: AccAccount): AccSubledger[] => {
      const seen = new Set<string>();
      const out: AccSubledger[] = [];

      // 1) Explicit account-to-subledger links (Saman / Sepidar transfers & approved external mappings)
      const explicitSubs = explicitSubledgersByAccountId.get(acc.id) || [];
      for (const s of explicitSubs) {
        if (!seen.has(s.id)) {
          seen.add(s.id);
          out.push(s);
        }
      }

      // 2) Explicitly allowed subledger types & counterparty control-account policies
      const types = new Set<AccSubledgerType>();
      if (Array.isArray(acc.allowedSubledgerTypes)) {
        acc.allowedSubledgerTypes.forEach((t) => types.add(t));
      }
      const polTypes = policyTypesByAccountId.get(acc.id);
      if (polTypes) polTypes.forEach((t) => types.add(t));

      // 3) Standard Iranian CoA keyword fallback (skip for Saman-transferred Moins so unrelated ERP subledgers don't pollute them)
      if (
        types.size === 0 &&
        out.length === 0 &&
        !samanMoinAccountIds.has(acc.id) &&
        (acc.requiresSubledger || acc.level === 3)
      ) {
        const title = acc.title || '';
        if (/دریافتنی|مشتری|بدهکار/.test(title)) types.add('customer');
        if (/پرداختنی|تأمین|تامین|بستانکار/.test(title)) types.add('supplier');
        if (/بانک|موجودی بانک/.test(title)) types.add('bank');
        if (/صندوق|تنخواه/.test(title)) types.add('cash');
        if (/کارتخوان|پوز|pos/i.test(title)) types.add('pos');
        if (/انبار|موجودی کالا|مواد اولیه/.test(title)) types.add('warehouse');
        if (/حقوق|پرسنل|کارکنان|مساعده/.test(title)) types.add('personnel');
        if (acc.requiresCostCenter) types.add('cost_center');
      }

      types.forEach((t) => {
        for (const s of subledgersByType.get(t) || []) {
          if (!seen.has(s.id)) {
            seen.add(s.id);
            out.push(s);
          }
        }
      });
      return out;
    },
    [explicitSubledgersByAccountId, policyTypesByAccountId, samanMoinAccountIds, subledgersByType]
  );

  // Build hierarchical tree matching SamanAccountTreePanel (Group -> Kol -> Moin -> Tafsili/Subledgers)
  interface CoaTreeMoin {
    account: AccAccount;
    childAccounts: AccAccount[];
    linkedSubledgers: AccSubledger[];
    totalTafsili: number;
  }
  interface CoaTreeKol {
    account: AccAccount;
    moins: CoaTreeMoin[];
    totalTafsili: number;
  }
  interface CoaTreeGroup {
    id: string;
    account: AccAccount | null;
    code: string;
    title: string;
    category: AccountCategory;
    kols: CoaTreeKol[];
    directMoins: CoaTreeMoin[];
    totalMoins: number;
    totalTafsili: number;
  }

  const coaTree = useMemo<CoaTreeGroup[]>(() => {
    const q = search.trim();
    const byId = new Map<string, AccAccount>(accounts.map((a) => [a.id, a]));
    const catAccounts = accounts.filter((a) => catFilter === 'all' || a.category === catFilter);

    const groups = catAccounts
      .filter((a) => a.level === 1)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    const kols = catAccounts
      .filter((a) => a.level === 2)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    const moins = catAccounts
      .filter((a) => a.level === 3)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));
    const level4s = catAccounts
      .filter((a) => a.level === 4)
      .sort((a, b) => a.code.localeCompare(b.code, 'en', { numeric: true }));

    const matchesAcc = (a: AccAccount) =>
      !q || matchPersianString(a.title, q) || matchPersianString(a.code, q);
    const matchesSub = (s: AccSubledger) =>
      !q || matchPersianString(s.title, q) || matchPersianString(s.code, q);

    const l4ByParent = new Map<string, AccAccount[]>();
    for (const l4 of level4s) {
      const pid = l4.parentId || '__orphan__';
      const arr = l4ByParent.get(pid) || [];
      arr.push(l4);
      l4ByParent.set(pid, arr);
    }

    const buildMoinNode = (m: AccAccount, parentMatched: boolean): CoaTreeMoin | null => {
      const selfHit = parentMatched || matchesAcc(m);
      const allL4 = l4ByParent.get(m.id) || [];
      const allSubs = getLinkedSubledgersForAccount(m);
      const childAccounts = selfHit ? allL4 : allL4.filter(matchesAcc);
      const linkedSubledgers = selfHit ? allSubs : allSubs.filter(matchesSub);
      if (!selfHit && childAccounts.length === 0 && linkedSubledgers.length === 0) return null;
      return {
        account: m,
        childAccounts,
        linkedSubledgers,
        totalTafsili: childAccounts.length + linkedSubledgers.length,
      };
    };

    const moinsByKol = new Map<string, AccAccount[]>();
    const orphanMoinsByCat = new Map<AccountCategory, AccAccount[]>();
    for (const m of moins) {
      const parent = m.parentId ? byId.get(m.parentId) : undefined;
      if (parent && parent.level === 2) {
        const arr = moinsByKol.get(parent.id) || [];
        arr.push(m);
        moinsByKol.set(parent.id, arr);
      } else {
        const arr = orphanMoinsByCat.get(m.category) || [];
        arr.push(m);
        orphanMoinsByCat.set(m.category, arr);
      }
    }

    const kolsByGroup = new Map<string, AccAccount[]>();
    const orphanKolsByCat = new Map<AccountCategory, AccAccount[]>();
    for (const k of kols) {
      const parent = k.parentId ? byId.get(k.parentId) : undefined;
      if (parent && parent.level === 1) {
        const arr = kolsByGroup.get(parent.id) || [];
        arr.push(k);
        kolsByGroup.set(parent.id, arr);
      } else {
        const arr = orphanKolsByCat.get(k.category) || [];
        arr.push(k);
        orphanKolsByCat.set(k.category, arr);
      }
    }

    const buildKolNode = (k: AccAccount, parentMatched: boolean): CoaTreeKol | null => {
      const selfHit = parentMatched || matchesAcc(k);
      const childMoins = (moinsByKol.get(k.id) || [])
        .map((m) => buildMoinNode(m, selfHit))
        .filter((x): x is CoaTreeMoin => x !== null);
      if (!selfHit && childMoins.length === 0) return null;
      const totalTafsili = childMoins.reduce((s, m) => s + m.totalTafsili, 0);
      return { account: k, moins: childMoins, totalTafsili };
    };

    const result: CoaTreeGroup[] = [];
    const usedOrphanCats = new Set<AccountCategory>();

    for (const g of groups) {
      const gHit = matchesAcc(g);
      const rawKols = [...(kolsByGroup.get(g.id) || [])];
      if (!usedOrphanCats.has(g.category) && orphanKolsByCat.has(g.category)) {
        rawKols.push(...(orphanKolsByCat.get(g.category) || []));
        usedOrphanCats.add(g.category);
      }
      const kolNodes = rawKols
        .map((k) => buildKolNode(k, gHit))
        .filter((x): x is CoaTreeKol => x !== null);

      const directMoins = (moinsByKol.get(g.id) || [])
        .map((m) => buildMoinNode(m, gHit))
        .filter((x): x is CoaTreeMoin => x !== null);

      if (!gHit && kolNodes.length === 0 && directMoins.length === 0) continue;

      const totalMoins =
        directMoins.length + kolNodes.reduce((s, k) => s + k.moins.length, 0);
      const totalTafsili =
        directMoins.reduce((s, m) => s + m.totalTafsili, 0) +
        kolNodes.reduce((s, k) => s + k.totalTafsili, 0);

      result.push({
        id: g.id,
        account: g,
        code: g.code,
        title: g.title,
        category: g.category,
        kols: kolNodes,
        directMoins,
        totalMoins,
        totalTafsili,
      });
    }

    // Add synthetic category groups for any orphan kols/moins without a level-1 parent
    const remainingCats = new Set<AccountCategory>([
      ...Array.from(orphanKolsByCat.keys()).filter((c) => !usedOrphanCats.has(c)),
      ...Array.from(orphanMoinsByCat.keys()),
    ]);
    for (const cat of remainingCats) {
      const kolNodes = (usedOrphanCats.has(cat) ? [] : orphanKolsByCat.get(cat) || [])
        .map((k) => buildKolNode(k, false))
        .filter((x): x is CoaTreeKol => x !== null);
      const directMoins = (orphanMoinsByCat.get(cat) || [])
        .map((m) => buildMoinNode(m, false))
        .filter((x): x is CoaTreeMoin => x !== null);
      if (kolNodes.length === 0 && directMoins.length === 0) continue;
      result.push({
        id: `cat-${cat}`,
        account: null,
        code: '—',
        title: ACCOUNT_CATEGORY_LABELS_FA[cat],
        category: cat,
        kols: kolNodes,
        directMoins,
        totalMoins: directMoins.length + kolNodes.reduce((s, k) => s + k.moins.length, 0),
        totalTafsili:
          directMoins.reduce((s, m) => s + m.totalTafsili, 0) +
          kolNodes.reduce((s, k) => s + k.totalTafsili, 0),
      });
    }

    return result;
  }, [accounts, catFilter, search, getLinkedSubledgersForAccount]);

  const subledgerGroups = useMemo(() => {
    const map = new Map<AccSubledgerType, AccSubledger[]>();
    for (const s of filteredSubledgers) {
      const list = map.get(s.subledgerType) || [];
      list.push(s);
      map.set(s.subledgerType, list);
    }
    return (Object.keys(SUBLEDGER_TYPE_LABELS_FA) as AccSubledgerType[])
      .filter((t) => (map.get(t)?.length || 0) > 0)
      .map((t) => ({
        type: t,
        label: SUBLEDGER_TYPE_LABELS_FA[t],
        items: map.get(t) || [],
      }));
  }, [filteredSubledgers]);

  const expandAllTree = () => {
    if (section === 'coa') {
      const gMap: Record<string, boolean> = {};
      const kMap: Record<string, boolean> = {};
      const mMap: Record<string, boolean> = {};
      for (const g of coaTree) {
        gMap[g.id] = true;
        for (const m of g.directMoins) mMap[m.account.id] = true;
        for (const k of g.kols) {
          kMap[k.account.id] = true;
          for (const m of k.moins) mMap[m.account.id] = true;
        }
      }
      setOpenGroups(gMap);
      setOpenKols(kMap);
      setOpenMoins(mMap);
    } else if (section === 'subledgers') {
      const sMap: Record<string, boolean> = {};
      subledgerGroups.forEach((sg) => {
        sMap[sg.type] = true;
      });
      setOpenSubGroups(sMap);
    }
  };

  const collapseAllTree = () => {
    if (section === 'coa') {
      setOpenGroups({});
      setOpenKols({});
      setOpenMoins({});
    } else if (section === 'subledgers') {
      setOpenSubGroups({});
    }
  };

  const treeKpiCounts = useMemo(() => {
    const groupCount = accounts.filter((a) => a.level === 1).length;
    const kolCount = accounts.filter((a) => a.level === 2).length;
    const moinCount = accounts.filter((a) => a.level === 3).length;
    const postableCount = accounts.filter((a) => a.isPostable && a.isActive).length;
    return { groupCount, kolCount, moinCount, postableCount };
  }, [accounts]);

  const openAccountModal = (acc?: AccAccount) => {
    if (acc) {
      setEditingAcc(acc);
      setAccCode(acc.code);
      setAccTitle(acc.title);
      setAccLevel(acc.level);
      setAccParentId(acc.parentId || '');
      setAccCategory(acc.category);
      setAccNature(acc.nature);
      setAccPostable(acc.isPostable);
      setAccReqSub(acc.requiresSubledger);
      setAccReqCc(acc.requiresCostCenter);
      setAccActive(acc.isActive);
      setAccDesc(acc.description || '');
    } else {
      const defaultLevel: AccountLevel = 3;
      const defaultParent = accounts.find((a) => a.level === 2) || null;
      const suggested = suggestNextCoaAccountCode(
        coaNumberingConfig,
        defaultLevel,
        accounts,
        defaultParent
      );
      setEditingAcc(null);
      setAccCode(suggested);
      setAccTitle('');
      setAccLevel(defaultLevel);
      setAccParentId(defaultParent?.id || '');
      setAccCategory(defaultParent?.category || 'expense');
      setAccNature(defaultParent?.nature || 'debit');
      setAccPostable(true);
      setAccReqSub(false);
      setAccReqCc(false);
      setAccActive(true);
      setAccDesc('');
    }
    setAccModalOpen(true);
  };

  const openSubledgerModal = (sub?: AccSubledger) => {
    if (sub) {
      setEditingSub(sub);
      setSubCode(sub.code);
      setSubTitle(sub.title);
      setSubType(sub.subledgerType);
      setSubActive(sub.isActive);
      setSubNotes(sub.notes || '');
    } else {
      const defaultType: AccSubledgerType = 'cost_center';
      const suggested = suggestNextCoaSubledgerCode(coaNumberingConfig, defaultType, subledgers);
      setEditingSub(null);
      setSubCode(suggested);
      setSubTitle('');
      setSubType(defaultType);
      setSubActive(true);
      setSubNotes('');
    }
    setSubModalOpen(true);
  };

  const handleSeedCoa = async () => {
    setBusy(true);
    try {
      const res = await seedDefaultCoa(activeBranchId);
      feedback.toast(
        res.inserted > 0
          ? `${toPersianDigits(res.inserted)} حساب استاندارد ایرانی با موفقیت اضافه شد.`
          : 'کدینگ استاندارد قبلاً به طور کامل ایجاد شده است.',
        'success'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ایجاد کدینگ استاندارد', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateSingleStandard = async (code: string) => {
    setBusy(true);
    try {
      const res = await createSingleStandardAccount(code, activeBranchId);
      feedback.toast(
        res.created.length > 0
          ? `حساب استاندارد ${toPersianDigits(res.target.code)} (${res.target.title}) ایجاد شد.`
          : `حساب ${toPersianDigits(res.target.code)} از قبل در کدینگ موجود است.`,
        res.created.length > 0 ? 'success' : 'info'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ایجاد حساب استاندارد', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteDelete = async () => {
    if (!deleteConfirm) return;
    setBusy(true);
    try {
      const res =
        deleteConfirm.target === 'accounts'
          ? await deleteAccountsApi(
              { ids: deleteConfirm.ids, deleteAll: deleteConfirm.deleteAll },
              activeBranchId
            )
          : await deleteSubledgersApi(
              { ids: deleteConfirm.ids, deleteAll: deleteConfirm.deleteAll },
              activeBranchId
            );

      const skippedCount = res.skipped?.length || 0;
      if (res.deletedCount > 0 && skippedCount === 0) {
        feedback.toast(`${toPersianDigits(res.deletedCount)} مورد با موفقیت حذف شد.`, 'success');
      } else if (res.deletedCount > 0 && skippedCount > 0) {
        feedback.toast(
          `${toPersianDigits(res.deletedCount)} مورد حذف شد و ${toPersianDigits(skippedCount)} مورد به‌دلیل وجود گردش در اسناد یا زیرمجموعه حفظ شد.`,
          'warning'
        );
      } else if (skippedCount > 0) {
        feedback.toast(res.skipped[0]?.reason || 'هیچ موردی قابل حذف نبود (دارای گردش در اسناد).', 'warning');
      } else {
        feedback.toast('موردی برای حذف یافت نشد.', 'info');
      }
      setSelectedAccIds(new Set());
      setSelectedSubIds(new Set());
      setDeleteConfirm(null);
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در حذف', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await saveAccount(
        {
          id: editingAcc?.id,
          code: accCode.trim(),
          title: accTitle.trim(),
          level: accLevel,
          parentId: accLevel === 1 ? null : accParentId || null,
          category: accCategory,
          nature: accNature,
          isPostable: accPostable,
          requiresSubledger: accReqSub,
          requiresCostCenter: accReqCc,
          isActive: accActive,
          description: accDesc.trim() || null,
        },
        activeBranchId
      );
      feedback.toast('حساب با موفقیت ذخیره شد.', 'success');
      setAccModalOpen(false);
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره حساب', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSubledger = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await saveSubledger(
        {
          id: editingSub?.id,
          code: subCode.trim(),
          title: subTitle.trim(),
          subledgerType: subType,
          erpEntityType: editingSub?.erpEntityType ?? null,
          erpEntityId: editingSub?.erpEntityId ?? null,
          isActive: subActive,
          notes: subNotes.trim() || null,
        },
        activeBranchId
      );
      feedback.toast('تفصیلی با موفقیت ذخیره شد.', 'success');
      setSubModalOpen(false);
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره تفصیلی', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSyncErpEntities = async () => {
    setBusy(true);
    try {
      const virtualSubledgers: Array<{ code: string; subledgerType?: string }> = subledgers.map((s) => ({
        code: s.code,
        subledgerType: s.subledgerType,
      }));
      const allocCode = (type: AccSubledgerType): string => {
        const nextCode = suggestNextCoaSubledgerCode(coaNumberingConfig, type, virtualSubledgers);
        virtualSubledgers.push({ code: nextCode, subledgerType: type });
        return nextCode;
      };

      const entities: Array<{
        erpEntityType: 'customer' | 'supplier' | 'bank' | 'cash' | 'pos' | 'warehouse';
        erpEntityId: string;
        suggestedCode: string;
        title: string;
      }> = [];
      (db.customers || [])
        .filter((c) => !c.periodId || c.periodId === activePeriodId)
        .forEach((c) =>
          entities.push({
            erpEntityType: 'customer',
            erpEntityId: c.id,
            suggestedCode: allocCode('customer'),
            title: c.name,
          })
        );
      (db.suppliers || [])
        .filter((s) => !s.periodId || s.periodId === activePeriodId)
        .forEach((s) =>
          entities.push({
            erpEntityType: 'supplier',
            erpEntityId: s.id,
            suggestedCode: allocCode('supplier'),
            title: s.name,
          })
        );
      (db.bankAccounts || [])
        .filter((b) => !b.periodId || b.periodId === activePeriodId)
        .forEach((b) =>
          entities.push({
            erpEntityType: 'bank',
            erpEntityId: b.id,
            suggestedCode: allocCode('bank'),
            title: `${b.bankName}${b.accountTitle ? ` — ${b.accountTitle}` : ''}`,
          })
        );
      (db.cashDrawers || [])
        .filter((c) => !c.periodId || c.periodId === activePeriodId)
        .forEach((c) =>
          entities.push({
            erpEntityType: 'cash',
            erpEntityId: c.id,
            suggestedCode: allocCode('cash'),
            title: c.name,
          })
        );
      (db.posTerminals || [])
        .filter((p) => !p.periodId || p.periodId === activePeriodId)
        .forEach((p) =>
          entities.push({
            erpEntityType: 'pos',
            erpEntityId: p.id,
            suggestedCode: allocCode('pos'),
            title: p.title || p.terminalId || p.id,
          })
        );
      (db.warehouses || [])
        .filter((w) => !w.periodId || w.periodId === activePeriodId)
        .forEach((w) =>
          entities.push({
            erpEntityType: 'warehouse',
            erpEntityId: w.id,
            suggestedCode: allocCode('warehouse'),
            title: w.name,
          })
        );

      const res = await syncErpSubledgers(entities, activeBranchId);
      feedback.toast(
        `${toPersianDigits(res.created)} تفصیلی جدید با اتصال شناسه ERP ایجاد شد (${toPersianDigits(res.skipped)} مورد قبلاً متصل بود).`,
        'success'
      );
      await onRefresh();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در همگام‌سازی تفصیلی‌ها', 'error');
    } finally {
      setBusy(false);
    }
  };

  const loadCounterpartyGovernance = useCallback(async () => {
    try {
      const [polRes, audRes] = await Promise.all([
        fetchCounterpartyPolicies(activeBranchId),
        fetchCounterpartySubledgerAuditApi(
          {
            customers: (db.customers || [])
              .filter((c) => !c.periodId || c.periodId === activePeriodId)
              .map((c) => ({
                id: c.id,
                name: c.name,
                code: c.code,
                nationalId: (c as any).nationalId,
                groupName: (c as any).group || '__default__',
              })),
            suppliers: (db.suppliers || [])
              .filter((s) => !s.periodId || s.periodId === activePeriodId)
              .map((s) => ({
                id: s.id,
                name: s.name,
                code: s.accountId,
                nationalId: (s as any).nationalId,
                groupName: (s as any).group || '__default__',
              })),
          },
          activeBranchId
        ),
      ]);
      setPolicies(polRes.policies || []);
      setCpAudit(audRes.audit || null);
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در بارگذاری سیاست‌های تفصیلی و گزارش ممیزی', 'error');
    }
  }, [activeBranchId, activePeriodId, db.customers, db.suppliers, feedback]);

  // Preload counterparty policies on mount so the CoA tree displays control-account subledgers immediately
  useEffect(() => {
    let cancelled = false;
    fetchCounterpartyPolicies(activeBranchId)
      .then((res) => {
        if (!cancelled) setPolicies(res.policies || []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeBranchId]);

  useEffect(() => {
    if (section === 'counterparty_policies') {
      void loadCounterpartyGovernance();
    }
  }, [section, loadCounterpartyGovernance]);

  const handleSavePolicy = async () => {
    if (!polControlAccId) {
      feedback.toast('لطفاً حساب معین کنترلی (دریافتنی یا پرداختنی) را انتخاب کنید.', 'error');
      return;
    }
    setBusy(true);
    try {
      await saveCounterpartyPolicyApi(
        activePeriodId,
        {
          counterpartyType: polType,
          groupKey: polGroupKey.trim() || '__default__',
          groupLabel: polGroupLabel.trim() || 'عمومی',
          controlAccountId: polControlAccId,
          autoCreateSubledger: polAutoCreate,
          codePrefix: polPrefix.trim() || (polType === 'customer' ? 'CUS' : 'SUP'),
        },
        activeBranchId
      );
      feedback.toast('سیاست حساب کنترلی و ایجاد خودکار تفصیلی ذخیره شد.', 'success');
      await loadCounterpartyGovernance();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ذخیره سیاست تفصیلی', 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleEnsureCounterpartySubledger = async (
    counterpartyType: 'customer' | 'supplier',
    counterpartyId: string,
    name: string,
    nationalId?: string | null,
    groupKey?: string | null
  ) => {
    setBusy(true);
    try {
      const res = await ensureCounterpartySubledgerApi(
        {
          counterpartyType,
          counterpartyId,
          name,
          nationalId: nationalId || null,
          groupKey: groupKey || '__default__',
          forceCreate: true,
        },
        activeBranchId
      );
      feedback.toast(
        res.created
          ? `تفصیلی ${toPersianDigits(res.subledgerCode || '')} برای «${name}» ایجاد و متصل شد.`
          : `اتصال تفصیلی ${toPersianDigits(res.subledgerCode || '')} تأیید شد.`,
        'success'
      );
      await onRefresh();
      await loadCounterpartyGovernance();
    } catch (err: any) {
      feedback.toast(err?.message || 'خطا در ایجاد/اتصال تفصیلی طرف‌حساب', 'error');
    } finally {
      setBusy(false);
    }
  };

  const parentOptions = useMemo(
    () =>
      accounts
        .filter((a) => a.level < accLevel && a.id !== editingAcc?.id)
        .map((a) => ({
          value: a.id,
          label: `${a.code} — ${a.title} (${ACCOUNT_LEVEL_LABELS_FA[a.level]})`,
        })),
    [accounts, accLevel, editingAcc?.id]
  );

  const allVisibleAccSelected =
    filteredAccounts.length > 0 && filteredAccounts.every((a) => selectedAccIds.has(a.id));
  const allVisibleSubSelected =
    filteredSubledgers.length > 0 && filteredSubledgers.every((s) => selectedSubIds.has(s.id));

  const toggleAllVisibleAcc = () => {
    if (allVisibleAccSelected) {
      const next = new Set(selectedAccIds);
      filteredAccounts.forEach((a) => next.delete(a.id));
      setSelectedAccIds(next);
    } else {
      const next = new Set(selectedAccIds);
      filteredAccounts.forEach((a) => next.add(a.id));
      setSelectedAccIds(next);
    }
  };

  const toggleAllVisibleSub = () => {
    if (allVisibleSubSelected) {
      const next = new Set(selectedSubIds);
      filteredSubledgers.forEach((s) => next.delete(s.id));
      setSelectedSubIds(next);
    } else {
      const next = new Set(selectedSubIds);
      filteredSubledgers.forEach((s) => next.add(s.id));
      setSelectedSubIds(next);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 dark:bg-slate-950/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSection('coa')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              section === 'coa'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>کدینگ حساب‌ها ({toPersianDigits(accounts.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('subledgers')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              section === 'subledgers'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>تفصیلی‌ها و ابعاد ({toPersianDigits(subledgers.length)})</span>
          </button>
          <button
            type="button"
            onClick={() => setSection('counterparty_policies')}
            className={`px-3.5 py-2 rounded-xl text-xs font-black transition-all cursor-pointer flex items-center gap-1.5 ${
              section === 'counterparty_policies'
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>سیاست و ممیزی مشتریان/تأمین‌کنندگان</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {section === 'coa' ? (
            <>
              {selectedAccIds.size > 0 && (
                <ErpButton
                  variant="danger"
                  size="sm"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  disabled={busy}
                  onClick={() =>
                    setDeleteConfirm({
                      target: 'accounts',
                      ids: Array.from(selectedAccIds),
                      label: `${toPersianDigits(selectedAccIds.size)} حساب انتخاب‌شده`,
                    })
                  }
                >
                  حذف انتخاب‌شده‌ها ({toPersianDigits(selectedAccIds.size)})
                </ErpButton>
              )}
              {accounts.length > 0 && (
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Trash2 className="w-3.5 h-3.5 text-rose-500" />}
                  disabled={busy}
                  onClick={() =>
                    setDeleteConfirm({
                      target: 'accounts',
                      deleteAll: true,
                      label: 'همه حساب‌های بدون گردش این شعبه',
                    })
                  }
                >
                  حذف کلی
                </ErpButton>
              )}
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<Sparkles className="w-3.5 h-3.5 text-amber-500" />}
                disabled={busy}
                onClick={() => setStdModalOpen(true)}
              >
                ایجاد کدینگ استاندارد ایرانی
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => openAccountModal()}
              >
                حساب جدید
              </ErpButton>
            </>
          ) : (
            <>
              {selectedSubIds.size > 0 && (
                <ErpButton
                  variant="danger"
                  size="sm"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  disabled={busy}
                  onClick={() =>
                    setDeleteConfirm({
                      target: 'subledgers',
                      ids: Array.from(selectedSubIds),
                      label: `${toPersianDigits(selectedSubIds.size)} تفصیلی انتخاب‌شده`,
                    })
                  }
                >
                  حذف انتخاب‌شده‌ها ({toPersianDigits(selectedSubIds.size)})
                </ErpButton>
              )}
              {subledgers.length > 0 && (
                <ErpButton
                  variant="secondary"
                  size="sm"
                  icon={<Trash2 className="w-3.5 h-3.5 text-rose-500" />}
                  disabled={busy}
                  onClick={() =>
                    setDeleteConfirm({
                      target: 'subledgers',
                      deleteAll: true,
                      label: 'همه تفصیلی‌های بدون گردش این شعبه',
                    })
                  }
                >
                  حذف کلی
                </ErpButton>
              )}
              <ErpButton
                variant="secondary"
                size="sm"
                icon={<RefreshCw className="w-3.5 h-3.5 text-emerald-500" />}
                disabled={busy}
                onClick={handleSyncErpEntities}
              >
                اتصال مشتریان/تأمین‌کنندگان/بانک/صندوق ERP
              </ErpButton>
              <ErpButton
                variant="primary"
                size="sm"
                icon={<Plus className="w-3.5 h-3.5" />}
                onClick={() => openSubledgerModal()}
              >
                تفصیلی جدید
              </ErpButton>
            </>
          )}
        </div>
      </div>

      {/* KPI Strip matching Saman Account Tree */}
      {section !== 'counterparty_policies' && (
        <KpiStrip
          items={[
            {
              label: 'گروه / کل تعریف‌شده',
              value: `${toPersianDigits(treeKpiCounts.groupCount)} / ${toPersianDigits(treeKpiCounts.kolCount)}`,
              tone: 'info',
            },
            {
              label: 'حساب‌های معین',
              value: toPersianDigits(treeKpiCounts.moinCount),
              tone: 'success',
            },
            {
              label: 'حساب‌های تفصیلی و ابعاد',
              value: toPersianDigits(subledgers.length),
              tone: 'default',
            },
            {
              label: 'حساب‌های فعال قابل ثبت سند',
              value: toPersianDigits(treeKpiCounts.postableCount),
              tone: treeKpiCounts.postableCount > 0 ? 'success' : 'warning',
            },
          ]}
        />
      )}

      {/* Saman-style Tree Header & Filters (hidden in counterparty_policies) */}
      {section !== 'counterparty_policies' && (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FolderTree className="w-4 h-4 text-emerald-600 shrink-0" />
              <div>
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  {section === 'coa'
                    ? 'درخت سرفصل‌های کدینگ و تفصیلی‌های ERP (گروه ← کل ← معین ← تفصیلی)'
                    : 'درخت تفصیلی‌ها و ابعاد حسابداری ERP'}
                </h3>
                <p className="text-[11px] text-slate-500">
                  {section === 'coa'
                    ? 'نمایش درختی استاندارد مشابه درخت سرفصل‌های سامان · با باز کردن هر معین، تفصیلی‌های متصل و زیرمجموعه‌های آن نمایش داده می‌شوند.'
                    : 'تفصیلی‌های مشتریان، تأمین‌کنندگان، بانک‌ها، صندوق‌ها، انبارها و مراکز هزینه به تفکیک گروه قابل باز و بسته شدن هستند.'}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {(section === 'coa' ? coaDisplayMode === 'tree' : subDisplayMode === 'tree') && (
                <>
                  <ErpButton variant="secondary" size="sm" onClick={expandAllTree}>
                    باز کردن همه
                  </ErpButton>
                  <ErpButton variant="secondary" size="sm" onClick={collapseAllTree}>
                    بستن همه
                  </ErpButton>
                </>
              )}
              <div className="inline-flex rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 p-0.5">
                <button
                  type="button"
                  onClick={() =>
                    section === 'coa' ? setCoaDisplayMode('tree') : setSubDisplayMode('tree')
                  }
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer flex items-center gap-1 ${
                    (section === 'coa' ? coaDisplayMode : subDisplayMode) === 'tree'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <FolderTree className="w-3.5 h-3.5" />
                  <span>درختی</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    section === 'coa' ? setCoaDisplayMode('table') : setSubDisplayMode('table')
                  }
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors cursor-pointer flex items-center gap-1 ${
                    (section === 'coa' ? coaDisplayMode : subDisplayMode) === 'table'
                      ? 'bg-emerald-600 text-white'
                      : 'text-slate-600 dark:text-slate-300'
                  }`}
                >
                  <Table2 className="w-3.5 h-3.5" />
                  <span>جدولی</span>
                </button>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={
                  section === 'coa'
                    ? 'جستجو در کد یا عنوان گروه، کل، معین یا تفصیلی...'
                    : 'جستجو در کد یا عنوان تفصیلی...'
                }
                className="w-full pr-9 pl-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>
            {section === 'coa' ? (
              <select
                value={catFilter}
                onChange={(e) => setCatFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="all">همه گروه‌های اصلی</option>
                {(Object.keys(ACCOUNT_CATEGORY_LABELS_FA) as AccountCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {ACCOUNT_CATEGORY_LABELS_FA[cat]}
                  </option>
                ))}
              </select>
            ) : (
              <select
                value={subTypeFilter}
                onChange={(e) => setSubTypeFilter(e.target.value)}
                className="px-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-white"
              >
                <option value="all">همه انواع تفصیلی</option>
                {(Object.keys(SUBLEDGER_TYPE_LABELS_FA) as AccSubledgerType[]).map((t) => (
                  <option key={t} value={t}>
                    {SUBLEDGER_TYPE_LABELS_FA[t]}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>
      )}

      {section === 'counterparty_policies' ? (
        <div className="space-y-4 text-xs">
          {/* Policy Config Form */}
          <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-3">
            <div className="flex items-center justify-between">
              <div className="font-black text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                تنظیم حساب کنترلی (معین) و ایجاد خودکار تفصیلی بر اساس شناسه پایدار (بدون تکیه بر نام)
              </div>
              <ErpButton variant="secondary" size="sm" onClick={() => void loadCounterpartyGovernance()}>
                بروزرسانی ممیزی
              </ErpButton>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">نوع طرف‌حساب</label>
                <select
                  value={polType}
                  onChange={(e) => {
                    const t = e.target.value as 'customer' | 'supplier';
                    setPolType(t);
                    setPolPrefix(t === 'customer' ? 'CUS' : 'SUP');
                  }}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="supplier">تأمین‌کننده (پرداختنی)</option>
                  <option value="customer">مشتری (دریافتنی)</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">کلید گروه</label>
                <input
                  value={polGroupKey}
                  onChange={(e) => setPolGroupKey(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">عنوان گروه</label>
                <input
                  value={polGroupLabel}
                  onChange={(e) => setPolGroupLabel(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-[11px] text-slate-400 mb-1">حساب معین کنترلی *</label>
                <select
                  value={polControlAccId}
                  onChange={(e) => setPolControlAccId(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white"
                >
                  <option value="">-- انتخاب معین کنترلی --</option>
                  {accounts
                    .filter((a) => a.isActive && a.isPostable)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.title}
                      </option>
                    ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">پیشوند کد تفصیلی</label>
                <input
                  value={polPrefix}
                  onChange={(e) => setPolPrefix(e.target.value)}
                  className="w-full bg-slate-900 border border-slate-700 rounded-xl px-2.5 py-2 text-white font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={polAutoCreate}
                  onChange={(e) => setPolAutoCreate(e.target.checked)}
                />
                <span>ایجاد خودکار تفصیلی یکتا برای طرف‌حساب‌های جدید متصل به شناسه داخلی / کد ملی</span>
              </label>
              <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleSavePolicy()}>
                ذخیره سیاست گروه
              </ErpButton>
            </div>

            {policies.length > 0 && (
              <div className="pt-2 border-t border-slate-800 grid grid-cols-1 md:grid-cols-2 gap-2">
                {policies.map((p) => (
                  <div
                    key={`${p.counterpartyType}-${p.groupKey}`}
                    className="p-2.5 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between"
                  >
                    <div>
                      <div className="font-bold text-white">
                        {p.counterpartyType === 'supplier' ? 'تأمین‌کننده' : 'مشتری'} · {p.groupLabel} ({p.groupKey})
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono">
                        معین کنترلی: {p.controlAccountCode || p.controlAccountId} — {p.controlAccountTitle} · پیشوند: {p.codePrefix}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-bold ${
                        p.autoCreateSubledger
                          ? 'bg-emerald-500/15 text-emerald-300'
                          : 'bg-slate-800 text-slate-400'
                      }`}
                    >
                      {p.autoCreateSubledger ? 'ایجاد خودکار فعال' : 'فقط دستی'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Audit Report: Unmapped & Duplicate Counterparties */}
          {cpAudit && (() => {
            const unmapped = cpAudit.issues.filter((i) => i.issueType === 'unmapped');
            const duplicates = cpAudit.issues.filter((i) => i.issueType !== 'unmapped');
            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                  <div className="font-black text-amber-300">
                    طرف‌حساب‌های بدون تفصیلی متصل ({toPersianDigits(unmapped.length)} مورد · متصل‌شده: {toPersianDigits(cpAudit.mappedCustomers + cpAudit.mappedSuppliers)} از {toPersianDigits(cpAudit.totalCustomers + cpAudit.totalSuppliers)})
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-1.5">
                    {unmapped.length === 0 ? (
                      <div className="text-emerald-400 text-center py-6">
                        همه مشتریان و تأمین‌کنندگان دوره به تفصیلی یکتا متصل هستند.
                      </div>
                    ) : (
                      unmapped.map((item) => (
                        <div
                          key={`${item.counterpartyType}-${item.id}`}
                          className="p-2 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-bold text-white">{item.name}</div>
                            <div className="text-[10px] text-slate-400">
                              {item.counterpartyType === 'supplier' ? 'تأمین‌کننده' : 'مشتری'} · شناسه: {item.id}
                            </div>
                          </div>
                          <ErpButton
                            variant="secondary"
                            size="sm"
                            disabled={busy}
                            onClick={() =>
                              void handleEnsureCounterpartySubledger(
                                item.counterpartyType,
                                item.id,
                                item.name,
                                item.nationalId,
                                item.groupName
                              )
                            }
                          >
                            ایجاد/اتصال تفصیلی
                          </ErpButton>
                        </div>
                      ))
                    )}
                  </div>
                </div>

                <div className="p-4 rounded-2xl bg-slate-950/70 border border-slate-800 space-y-2.5">
                  <div className="font-black text-rose-300">
                    ممیزی تفصیلی‌های تکراری یا مشکوک ({toPersianDigits(duplicates.length)} مورد)
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-1.5">
                    {duplicates.length === 0 ? (
                      <div className="text-emerald-400 text-center py-6">
                        هیچ طرف‌حساب یا تفصیلی تکراری (هم‌نام، هم‌کد یا هم‌کدملی) شناسایی نشد.
                      </div>
                    ) : (
                      duplicates.map((d, i) => (
                        <div key={`${d.id}-${i}`} className="p-2.5 rounded-xl bg-rose-950/20 border border-rose-500/30">
                          <div className="font-bold text-rose-200">{d.name} ({d.code})</div>
                          <div className="text-[11px] text-slate-300 mt-1">{d.issueDetail}</div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            );
          })()}
        </div>
      ) : section === 'coa' && coaDisplayMode === 'tree' ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2.5">
          {coaTree.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              هنوز حسابی ثبت نشده است. برای شروع می‌توانید دکمه «ایجاد کدینگ استاندارد ایرانی» را بزنید.
            </div>
          ) : (
            coaTree.map((group) => {
              const isSearching = search.trim().length > 0;
              const groupExpanded = isSearching || Boolean(openGroups[group.id]);

              const renderMoinBranch = (moinNode: CoaTreeMoin) => {
                const m = moinNode.account;
                const moinExpanded = isSearching || Boolean(openMoins[m.id]);
                const hasChildren = moinNode.totalTafsili > 0;
                return (
                  <div
                    key={m.id}
                    className="rounded-lg border border-slate-200/80 dark:border-slate-800 overflow-hidden"
                  >
                    <div className="w-full px-3 py-2 bg-sky-50/40 dark:bg-sky-950/20 hover:bg-sky-50 dark:hover:bg-sky-950/40 flex flex-wrap items-center justify-between gap-2 text-right transition-colors">
                      <div className="flex items-center gap-2 min-w-0">
                        <input
                          type="checkbox"
                          checked={selectedAccIds.has(m.id)}
                          onChange={(e) => {
                            const next = new Set(selectedAccIds);
                            if (e.target.checked) next.add(m.id);
                            else next.delete(m.id);
                            setSelectedAccIds(next);
                          }}
                          aria-label={`انتخاب ${m.title}`}
                        />
                        <button
                          type="button"
                          onClick={() =>
                            setOpenMoins((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                          }
                          className="flex items-center gap-2 min-w-0 text-right cursor-pointer"
                        >
                          {moinExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                          ) : (
                            <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                          )}
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                            معین {toPersianDigits(m.code)}
                          </span>
                          <span className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate">
                            {m.title}
                          </span>
                        </button>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            m.nature === 'debit'
                              ? 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {ACCOUNT_NATURE_LABELS_FA[m.nature]}
                        </span>
                        {m.requiresSubledger && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-300">
                            تفصیلی اجباری
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[10px] text-slate-500">
                          {toPersianDigits(String(moinNode.totalTafsili))} تفصیلی
                        </span>
                        <button
                          type="button"
                          onClick={() => openChildAccountModal(m)}
                          className="p-1 rounded-lg text-slate-500 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-500/15 cursor-pointer"
                          title="افزودن حساب سطح ۴ زیر این معین"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => openAccountModal(m)}
                          className="p-1 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                          title="ویرایش معین"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteConfirm({
                              target: 'accounts',
                              ids: [m.id],
                              label: `حساب معین ${toPersianDigits(m.code)} (${m.title})`,
                            })
                          }
                          className="p-1 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                          title="حذف معین"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    {moinExpanded && (
                      <div className="divide-y divide-slate-100 dark:divide-slate-800/80 pr-5 bg-white dark:bg-slate-950/50">
                        {!hasChildren ? (
                          <div className="px-3 py-2 text-[11px] text-slate-400">
                            تفصیلی متصلی برای این معین یافت نشد.
                          </div>
                        ) : (
                          <>
                            {moinNode.childAccounts.map((l4) => (
                              <div
                                key={l4.id}
                                className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                    تفصیلی {toPersianDigits(l4.code)}
                                  </span>
                                  <span className="text-slate-800 dark:text-slate-200 truncate">
                                    {l4.title}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={() => openAccountModal(l4)}
                                    className="p-1 rounded text-slate-400 hover:text-indigo-500 cursor-pointer"
                                    title="ویرایش"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setDeleteConfirm({
                                        target: 'accounts',
                                        ids: [l4.id],
                                        label: `تفصیلی ${toPersianDigits(l4.code)} (${l4.title})`,
                                      })
                                    }
                                    className="p-1 rounded text-slate-400 hover:text-rose-500 cursor-pointer"
                                    title="حذف"
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                            {moinNode.linkedSubledgers.map((sub) => (
                              <div
                                key={sub.id}
                                className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                                    تفصیلی {toPersianDigits(sub.code)}
                                  </span>
                                  <span className="text-slate-800 dark:text-slate-200 truncate">
                                    {sub.title}
                                  </span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 dark:bg-indigo-500/15 text-indigo-700 dark:text-indigo-300">
                                    {SUBLEDGER_TYPE_LABELS_FA[sub.subledgerType]}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {sub.externalSource === 'saman' && (
                                    <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/20">
                                      سامان
                                    </span>
                                  )}
                                  {sub.erpEntityId && (
                                    <span className="text-[10px] font-mono text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                                      <Link2 className="w-3 h-3" />
                                      ERP
                                    </span>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => openSubledgerModal(sub)}
                                    className="p-1 rounded text-slate-400 hover:text-indigo-500 cursor-pointer"
                                    title="ویرایش تفصیلی"
                                  >
                                    <Edit3 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              };

              return (
                <div
                  key={group.id}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                >
                  {/* Level 1: Group Header */}
                  <div className="px-3.5 py-2.5 bg-indigo-50/50 dark:bg-indigo-950/30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/70 dark:border-slate-800">
                    <div className="flex items-center gap-2 min-w-0">
                      {group.account && (
                        <input
                          type="checkbox"
                          checked={selectedAccIds.has(group.account.id)}
                          onChange={(e) => {
                            const next = new Set(selectedAccIds);
                            if (e.target.checked) next.add(group.account!.id);
                            else next.delete(group.account!.id);
                            setSelectedAccIds(next);
                          }}
                          aria-label={`انتخاب ${group.title}`}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setOpenGroups((prev) => ({ ...prev, [group.id]: !prev[group.id] }))
                        }
                        className="flex items-center gap-2 min-w-0 text-right cursor-pointer"
                      >
                        {groupExpanded ? (
                          <ChevronDown className="w-4 h-4 text-indigo-600 shrink-0" />
                        ) : (
                          <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                        )}
                        <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-black bg-indigo-600/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30">
                          گروه {toPersianDigits(group.code)}
                        </span>
                        <span className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                          {group.title}
                        </span>
                        <span className="text-[11px] text-slate-500 shrink-0">
                          ({toPersianDigits(String(group.kols.length))} کل ·{' '}
                          {toPersianDigits(String(group.totalMoins))} معین ·{' '}
                          {toPersianDigits(String(group.totalTafsili))} تفصیلی)
                        </span>
                      </button>
                    </div>
                    {group.account && (
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => openChildAccountModal(group.account!)}
                          className="px-2 py-1 rounded-lg text-[10.5px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 cursor-pointer flex items-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          کل جدید
                        </button>
                        <button
                          type="button"
                          onClick={() => openAccountModal(group.account!)}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                          title="ویرایش گروه"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setDeleteConfirm({
                              target: 'accounts',
                              ids: [group.account!.id],
                              label: `گروه ${toPersianDigits(group.code)} (${group.title})`,
                            })
                          }
                          className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                          title="حذف گروه"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Level 2: Kols inside Group */}
                  {groupExpanded && (
                    <div className="p-2.5 pr-5 space-y-2 bg-white dark:bg-slate-900">
                      {group.kols.map((kol) => {
                        const k = kol.account;
                        const kolExpanded = isSearching || Boolean(openKols[k.id]);
                        return (
                          <div
                            key={k.id}
                            className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                          >
                            <div className="px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-2 min-w-0">
                                <input
                                  type="checkbox"
                                  checked={selectedAccIds.has(k.id)}
                                  onChange={(e) => {
                                    const next = new Set(selectedAccIds);
                                    if (e.target.checked) next.add(k.id);
                                    else next.delete(k.id);
                                    setSelectedAccIds(next);
                                  }}
                                  aria-label={`انتخاب ${k.title}`}
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setOpenKols((prev) => ({ ...prev, [k.id]: !prev[k.id] }))
                                  }
                                  className="flex items-center gap-2 min-w-0 text-right cursor-pointer"
                                >
                                  {kolExpanded ? (
                                    <ChevronDown className="w-4 h-4 text-emerald-600 shrink-0" />
                                  ) : (
                                    <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                                  )}
                                  <span className="px-2 py-0.5 rounded-md text-[11px] font-mono font-black bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                                    کل {toPersianDigits(k.code)}
                                  </span>
                                  <span className="text-xs font-black text-slate-900 dark:text-slate-100 truncate">
                                    {k.title}
                                  </span>
                                  <span className="text-[11px] text-slate-500 shrink-0">
                                    ({toPersianDigits(String(kol.moins.length))} معین ·{' '}
                                    {toPersianDigits(String(kol.totalTafsili))} تفصیلی)
                                  </span>
                                </button>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => openChildAccountModal(k)}
                                  className="px-2 py-1 rounded-lg text-[10.5px] font-bold text-sky-700 dark:text-sky-300 bg-sky-500/10 hover:bg-sky-500/20 cursor-pointer flex items-center gap-1"
                                >
                                  <Plus className="w-3 h-3" />
                                  معین جدید
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openAccountModal(k)}
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                                  title="ویرایش کل"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDeleteConfirm({
                                      target: 'accounts',
                                      ids: [k.id],
                                      label: `حساب کل ${toPersianDigits(k.code)} (${k.title})`,
                                    })
                                  }
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                                  title="حذف کل"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {kolExpanded && (
                              <div className="p-2 pr-6 space-y-1.5 bg-white dark:bg-slate-900">
                                {kol.moins.length === 0 ? (
                                  <div className="py-2 px-3 text-[11px] text-slate-400">
                                    حساب معینی زیر این کل تعریف نشده است.
                                  </div>
                                ) : (
                                  kol.moins.map(renderMoinBranch)
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                      {group.directMoins.map(renderMoinBranch)}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : section === 'coa' ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-2.5 px-2.5 text-center w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleAccSelected}
                      onChange={toggleAllVisibleAcc}
                      aria-label="انتخاب همه حساب‌ها"
                    />
                  </th>
                  <th className="py-2.5 px-3 text-right">کد حساب</th>
                  <th className="py-2.5 px-3 text-right">عنوان حساب</th>
                  <th className="py-2.5 px-3 text-center">سطح</th>
                  <th className="py-2.5 px-3 text-center">طبقه</th>
                  <th className="py-2.5 px-3 text-center">ماهیت</th>
                  <th className="py-2.5 px-3 text-center">قابل ثبت سند</th>
                  <th className="py-2.5 px-3 text-center">تفصیلی اجباری</th>
                  <th className="py-2.5 px-3 text-center">وضعیت</th>
                  <th className="py-2.5 px-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredAccounts.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-10 text-center text-slate-400">
                      هنوز حسابی ثبت نشده است. برای شروع می‌توانید دکمه «ایجاد کدینگ استاندارد ایرانی» را بزنید.
                    </td>
                  </tr>
                ) : (
                  filteredAccounts.map((acc) => (
                    <tr
                      key={acc.id}
                      className={`hover:bg-slate-50/70 dark:hover:bg-slate-800/40 ${
                        acc.level === 1
                          ? 'bg-slate-50/60 dark:bg-slate-950/60 font-black'
                          : acc.level === 2
                          ? 'font-bold'
                          : ''
                      }`}
                    >
                      <td className="py-2.5 px-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={selectedAccIds.has(acc.id)}
                          onChange={(e) => {
                            const next = new Set(selectedAccIds);
                            if (e.target.checked) next.add(acc.id);
                            else next.delete(acc.id);
                            setSelectedAccIds(next);
                          }}
                          aria-label={`انتخاب ${acc.title}`}
                        />
                      </td>
                      <td className="py-2.5 px-3 font-mono text-indigo-700 dark:text-indigo-300">
                        {toPersianDigits(acc.code)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-900 dark:text-white">
                        <span style={{ paddingRight: `${(acc.level - 1) * 14}px` }}>
                          {acc.title}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center text-slate-600 dark:text-slate-300">
                        {ACCOUNT_LEVEL_LABELS_FA[acc.level]}
                      </td>
                      <td className="py-2.5 px-3 text-center">{ACCOUNT_CATEGORY_LABELS_FA[acc.category]}</td>
                      <td className="py-2.5 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold ${
                            acc.nature === 'debit'
                              ? 'bg-sky-50 dark:bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              : 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {ACCOUNT_NATURE_LABELS_FA[acc.nature]}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.isPostable ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 mx-auto" />
                        ) : (
                          <span className="text-[10px] text-slate-400">سرفصل</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.requiresSubledger ? (
                          <span className="text-[10.5px] font-bold text-rose-600 dark:text-rose-400">الزامی</span>
                        ) : (
                          <span className="text-[10px] text-slate-400">اختیاری</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {acc.isActive ? (
                          <span className="text-[10.5px] font-bold text-emerald-600 dark:text-emerald-400">فعال</span>
                        ) : (
                          <span className="text-[10px] font-bold text-slate-400">غیرفعال</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openAccountModal(acc)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                            title="ویرایش حساب"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteConfirm({
                                target: 'accounts',
                                ids: [acc.id],
                                label: `حساب ${toPersianDigits(acc.code)} (${acc.title})`,
                              })
                            }
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                            title="حذف حساب"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : subDisplayMode === 'tree' ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-3 space-y-2">
          {subledgerGroups.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400">
              تفصیلی ثبت نشده است. می‌توانید با دکمه «اتصال مشتریان/تأمین‌کنندگان/بانک/صندوق ERP» تفصیلی‌ها را به‌صورت دقیق متصل کنید.
            </div>
          ) : (
            subledgerGroups.map((sg) => {
              const isSearching = search.trim().length > 0;
              const expanded = isSearching || openSubGroups[sg.type] !== false;
              return (
                <div
                  key={sg.type}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden"
                >
                  <button
                    type="button"
                    onClick={() =>
                      setOpenSubGroups((prev) => ({
                        ...prev,
                        [sg.type]: prev[sg.type] === false ? true : false,
                      }))
                    }
                    className="w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800/70 flex items-center justify-between gap-2 text-right cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      {expanded ? (
                        <ChevronDown className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
                      )}
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-black bg-emerald-600/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                        گروه تفصیلی
                      </span>
                      <span className="text-xs font-black text-slate-900 dark:text-slate-100">
                        {sg.label}
                      </span>
                    </div>
                    <span className="text-[11px] text-slate-500">
                      {toPersianDigits(String(sg.items.length))} تفصیلی
                    </span>
                  </button>

                  {expanded && (
                    <div className="divide-y divide-slate-100 dark:divide-slate-800/80 pr-5 bg-white dark:bg-slate-950/50">
                      {sg.items.map((sub) => (
                        <div
                          key={sub.id}
                          className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-900"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <input
                              type="checkbox"
                              checked={selectedSubIds.has(sub.id)}
                              onChange={(e) => {
                                const next = new Set(selectedSubIds);
                                if (e.target.checked) next.add(sub.id);
                                else next.delete(sub.id);
                                setSelectedSubIds(next);
                              }}
                              aria-label={`انتخاب ${sub.title}`}
                            />
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                              تفصیلی {toPersianDigits(sub.code)}
                            </span>
                            <span className="font-bold text-slate-800 dark:text-slate-200 truncate">
                              {sub.title}
                            </span>
                            {sub.erpEntityId ? (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10px] font-mono">
                                <Link2 className="w-3 h-3" />
                                {sub.erpEntityType}:{sub.erpEntityId.slice(0, 8)}
                              </span>
                            ) : (
                              <span className="text-[10px] text-slate-400">مستقل</span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {sub.isActive ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                            ) : (
                              <XCircle className="w-3.5 h-3.5 text-slate-400" />
                            )}
                            <button
                              type="button"
                              onClick={() => openSubledgerModal(sub)}
                              className="p-1 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                              title="ویرایش تفصیلی"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDeleteConfirm({
                                  target: 'subledgers',
                                  ids: [sub.id],
                                  label: `تفصیلی ${toPersianDigits(sub.code)} (${sub.title})`,
                                })
                              }
                              className="p-1 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                              title="حذف تفصیلی"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden bg-white dark:bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300">
                <tr>
                  <th className="py-2.5 px-2.5 text-center w-9">
                    <input
                      type="checkbox"
                      checked={allVisibleSubSelected}
                      onChange={toggleAllVisibleSub}
                      aria-label="انتخاب همه تفصیلی‌ها"
                    />
                  </th>
                  <th className="py-2.5 px-3 text-right">کد تفصیلی</th>
                  <th className="py-2.5 px-3 text-right">عنوان</th>
                  <th className="py-2.5 px-3 text-center">نوع تفصیلی</th>
                  <th className="py-2.5 px-3 text-center">اتصال به موجودیت ERP</th>
                  <th className="py-2.5 px-3 text-center">وضعیت</th>
                  <th className="py-2.5 px-3 text-center">عملیات</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {filteredSubledgers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-400">
                      تفصیلی ثبت نشده است. می‌توانید با دکمه «اتصال مشتریان/تأمین‌کنندگان/بانک/صندوق ERP» تفصیلی‌ها را به‌صورت دقیق متصل کنید.
                    </td>
                  </tr>
                ) : (
                  filteredSubledgers.map((sub) => (
                    <tr key={sub.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2.5 px-2.5 text-center">
                        <input
                          type="checkbox"
                          checked={selectedSubIds.has(sub.id)}
                          onChange={(e) => {
                            const next = new Set(selectedSubIds);
                            if (e.target.checked) next.add(sub.id);
                            else next.delete(sub.id);
                            setSelectedSubIds(next);
                          }}
                          aria-label={`انتخاب ${sub.title}`}
                        />
                      </td>
                      <td className="py-2.5 px-3 font-mono font-bold text-indigo-700 dark:text-indigo-300">
                        {toPersianDigits(sub.code)}
                      </td>
                      <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white">{sub.title}</td>
                      <td className="py-2.5 px-3 text-center">{SUBLEDGER_TYPE_LABELS_FA[sub.subledgerType]}</td>
                      <td className="py-2.5 px-3 text-center">
                        {sub.erpEntityId ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold font-mono">
                            <Link2 className="w-3 h-3" />
                            {sub.erpEntityType}:{sub.erpEntityId.slice(0, 10)}
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-slate-400">مستقل / دستی</span>
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        {sub.isActive ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-500 mx-auto" />
                        ) : (
                          <XCircle className="w-4 h-4 text-slate-400 mx-auto" />
                        )}
                      </td>
                      <td className="py-2.5 px-3 text-center">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => openSubledgerModal(sub)}
                            className="p-1.5 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 dark:hover:bg-indigo-500/15 cursor-pointer"
                            title="ویرایش تفصیلی"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setDeleteConfirm({
                                target: 'subledgers',
                                ids: [sub.id],
                                label: `تفصیلی ${toPersianDigits(sub.code)} (${sub.title})`,
                              })
                            }
                            className="p-1.5 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/15 cursor-pointer"
                            title="حذف تفصیلی"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Standard Iranian CoA Picker Modal (Full Seed OR Single by Level) */}
      <UnifiedModal
        open={stdModalOpen}
        onClose={() => setStdModalOpen(false)}
        title="ایجاد کدینگ استاندارد ایرانی"
        subtitle="ایجاد یکجا یا انتخاب تک‌تک حساب‌ها به تفکیک گروه، کل و معین"
        icon={<Sparkles className="w-5 h-5 text-amber-500" />}
        maxWidthClass="max-w-3xl"
      >
        <div className="space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60">
            <div>
              <div className="font-black text-slate-900 dark:text-slate-100">ایجاد یکجای همه سرفصل‌های استاندارد</div>
              <div className="text-[11px] text-slate-500">
                تمام {toPersianDigits(DEFAULT_IRANIAN_COA_SEED.length)} حساب استاندارد (گروه، کل و معین) بدون حذف حساب‌های فعلی اضافه می‌شوند.
              </div>
            </div>
            <ErpButton variant="primary" size="sm" disabled={busy} onClick={() => void handleSeedCoa()}>
              <Sparkles className="w-3.5 h-3.5" />
              ایجاد یکجا
            </ErpButton>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              {([1, 2, 3] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setStdLevelTab(lvl)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    stdLevelTab === lvl
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                  }`}
                >
                  {lvl === 1 ? '۱ - گروه' : lvl === 2 ? '۲ - کل' : '۳ - معین'}
                </button>
              ))}
            </div>
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={stdSearch}
                onChange={(e) => setStdSearch(e.target.value)}
                placeholder="جستجوی کد یا عنوان استاندارد..."
                className="w-full pr-8 pl-2.5 py-1.5 text-xs rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden max-h-[45vh] overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {filteredStandardSeed.map((item) => {
              const exists = existingAccountCodes.has(item.code);
              return (
                <div
                  key={item.code}
                  className="px-3 py-2 flex items-center justify-between gap-2 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono font-bold text-indigo-700 dark:text-indigo-300">
                        {toPersianDigits(item.code)}
                      </span>
                      <span className="font-bold text-slate-900 dark:text-slate-100 truncate">{item.title}</span>
                    </div>
                    <div className="text-[10px] text-slate-500">
                      {ACCOUNT_CATEGORY_LABELS_FA[item.category]} · {ACCOUNT_NATURE_LABELS_FA[item.nature]}
                      {item.parentCode ? ` · والد: ${toPersianDigits(item.parentCode)}` : ''}
                    </div>
                  </div>
                  {exists ? (
                    <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 text-[10.5px] font-bold shrink-0">
                      <CheckCircle2 className="w-3 h-3" />
                      موجود
                    </span>
                  ) : (
                    <ErpButton
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleCreateSingleStandard(item.code)}
                    >
                      <Plus className="w-3 h-3" />
                      ایجاد
                    </ErpButton>
                  )}
                </div>
              );
            })}
          </div>
          <div className="text-[11px] text-slate-500">
            نکته: هنگام ایجاد تکی حساب‌های سطح «کل» یا «معین»، حساب والد استاندارد آن‌ها نیز در صورت نبود به‌صورت خودکار ایجاد می‌شود.
          </div>
        </div>
      </UnifiedModal>

      {/* Delete Confirmation Modal */}
      <UnifiedModal
        open={Boolean(deleteConfirm)}
        onClose={() => !busy && setDeleteConfirm(null)}
        title="تأیید حذف از کدینگ ERP"
        icon={<AlertTriangle className="w-5 h-5 text-rose-500" />}
        maxWidth="md"
      >
        {deleteConfirm && (
          <div className="space-y-4 text-xs">
            <p className="text-slate-700 dark:text-slate-200 leading-6">
              آیا از حذف <strong>{deleteConfirm.label}</strong> اطمینان دارید؟
            </p>
            <div className="p-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/60 text-amber-900 dark:text-amber-200 text-[11px]">
              حساب‌ها و تفصیلی‌هایی که در اسناد حسابداری گردش دارند یا دارای زیرمجموعه فعال هستند به‌صورت خودکار محافظت شده و حذف نمی‌شوند.
            </div>
            <div className="flex justify-end gap-2">
              <ErpButton variant="secondary" size="sm" onClick={() => setDeleteConfirm(null)} disabled={busy}>
                انصراف
              </ErpButton>
              <ErpButton variant="danger" size="sm" onClick={() => void handleExecuteDelete()} disabled={busy}>
                {busy ? 'در حال حذف...' : 'تأیید حذف'}
              </ErpButton>
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Account Form Modal */}
      <UnifiedModal
        open={accModalOpen}
        onClose={() => setAccModalOpen(false)}
        title={editingAcc ? 'ویرایش حساب در کدینگ' : 'تعریف حساب جدید در کدینگ'}
        maxWidth="lg"
      >
        <form onSubmit={handleSaveAccount} className="space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-bold">کد حساب *</label>
                {!editingAcc && (
                  <button
                    type="button"
                    onClick={() => {
                      const parent = accounts.find((a) => a.id === accParentId) || null;
                      setAccCode(suggestNextCoaAccountCode(coaNumberingConfig, accLevel, accounts, parent));
                    }}
                    className="inline-flex items-center gap-1 text-[10.5px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    تولید خودکار کد
                  </button>
                )}
              </div>
              <input
                required
                readOnly={!editingAcc && coaNumberingConfig.enforceAutoCode}
                value={accCode}
                onChange={(e) => setAccCode(e.target.value)}
                placeholder="مثلاً 7104"
                className={`w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-mono ${
                  !editingAcc && coaNumberingConfig.enforceAutoCode
                    ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 cursor-not-allowed'
                    : 'bg-white dark:bg-slate-900'
                }`}
              />
              {!editingAcc && (
                <div className="text-[10px] text-slate-500 mt-1">
                  الگوی فعال ({getCoaRuleForLevel(coaNumberingConfig, accLevel).mode === 'hierarchical' ? 'سلسله‌مراتبی' : 'مستقل'}) از بخش «شماره‌گذاری یکتا اسناد»
                  {coaNumberingConfig.enforceAutoCode ? ' — قفل‌شده روی کد خودکار' : ''}
                </div>
              )}
            </div>
            <div>
              <label className="block font-bold mb-1">عنوان حساب *</label>
              <input
                required
                value={accTitle}
                onChange={(e) => setAccTitle(e.target.value)}
                placeholder="مثلاً هزینه بسته‌بندی و مصرفی"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">سطح حساب</label>
              <select
                value={accLevel}
                onChange={(e) => {
                  const nextLevel = Number(e.target.value) as AccountLevel;
                  setAccLevel(nextLevel);
                  if (!editingAcc) {
                    const nextParent =
                      nextLevel === 1
                        ? null
                        : accounts.find((a) => a.id === accParentId && a.level < nextLevel) ||
                          accounts.find((a) => a.level === nextLevel - 1) ||
                          null;
                    setAccParentId(nextParent?.id || '');
                    if (nextParent) {
                      setAccCategory(nextParent.category);
                      setAccNature(nextParent.nature);
                    }
                    setAccPostable(nextLevel >= 3);
                    setAccCode(suggestNextCoaAccountCode(coaNumberingConfig, nextLevel, accounts, nextParent));
                  }
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value={1}>۱ - گروه</option>
                <option value={2}>۲ - کل</option>
                <option value={3}>۳ - معین</option>
                <option value={4}>۴ - تفصیلی سطح حساب</option>
              </select>
            </div>
            {accLevel > 1 && (
              <div>
                <label className="block font-bold mb-1">حساب والد *</label>
                <SearchableSelect
                  value={accParentId}
                  onChange={(val) => {
                    setAccParentId(val);
                    if (!editingAcc) {
                      const parent = accounts.find((a) => a.id === val) || null;
                      if (parent) {
                        setAccCategory(parent.category);
                        setAccNature(parent.nature);
                      }
                      setAccCode(suggestNextCoaAccountCode(coaNumberingConfig, accLevel, accounts, parent));
                    }
                  }}
                  options={parentOptions}
                  placeholder="-- انتخاب حساب والد --"
                />
              </div>
            )}
            <div>
              <label className="block font-bold mb-1">طبقه مالی</label>
              <select
                value={accCategory}
                onChange={(e) => setAccCategory(e.target.value as AccountCategory)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(Object.keys(ACCOUNT_CATEGORY_LABELS_FA) as AccountCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {ACCOUNT_CATEGORY_LABELS_FA[cat]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">ماهیت حساب</label>
              <select
                value={accNature}
                onChange={(e) => setAccNature(e.target.value as AccountNature)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                <option value="debit">بدهکار</option>
                <option value="credit">بستانکار</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accPostable} onChange={(e) => setAccPostable(e.target.checked)} />
              <span>قابل ثبت سند (Postable)</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accReqSub} onChange={(e) => setAccReqSub(e.target.checked)} />
              <span>تفصیلی اجباری</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accReqCc} onChange={(e) => setAccReqCc(e.target.checked)} />
              <span>مرکز هزینه اجباری</span>
            </label>
            <label className="flex items-center gap-1.5 cursor-pointer">
              <input type="checkbox" checked={accActive} onChange={(e) => setAccActive(e.target.checked)} />
              <span>حساب فعال است</span>
            </label>
          </div>

          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input
              value={accDesc}
              onChange={(e) => setAccDesc(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setAccModalOpen(false)}>
              انصراف
            </ErpButton>
            <ErpButton type="submit" variant="primary" size="sm" disabled={busy}>
              ذخیره حساب
            </ErpButton>
          </div>
        </form>
      </UnifiedModal>

      {/* Subledger Form Modal */}
      <UnifiedModal
        open={subModalOpen}
        onClose={() => setSubModalOpen(false)}
        title={editingSub ? 'ویرایش تفصیلی' : 'تعریف تفصیلی جدید'}
        maxWidth="md"
      >
        <form onSubmit={handleSaveSubledger} className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-bold">کد تفصیلی *</label>
                {!editingSub && (
                  <button
                    type="button"
                    onClick={() => setSubCode(suggestNextCoaSubledgerCode(coaNumberingConfig, subType, subledgers))}
                    className="inline-flex items-center gap-1 text-[10.5px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                  >
                    <Sparkles className="w-3 h-3" />
                    تولید خودکار کد
                  </button>
                )}
              </div>
              <input
                required
                readOnly={!editingSub && coaNumberingConfig.enforceAutoCode}
                value={subCode}
                onChange={(e) => setSubCode(e.target.value)}
                placeholder="مثلاً CC-0001"
                className={`w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 font-mono ${
                  !editingSub && coaNumberingConfig.enforceAutoCode
                    ? 'bg-slate-100 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 cursor-not-allowed'
                    : 'bg-white dark:bg-slate-900'
                }`}
              />
              {!editingSub && (
                <div className="text-[10px] text-slate-500 mt-1">
                  بر اساس الگوی «{coaNumberingConfig.subledger.strategy === 'unified' ? 'یکپارچه' : 'تفکیکی'}» شماره‌گذاری کدینگ
                  {coaNumberingConfig.enforceAutoCode ? ' — قفل‌شده روی کد خودکار' : ''}
                </div>
              )}
            </div>
            <div>
              <label className="block font-bold mb-1">نوع تفصیلی</label>
              <select
                value={subType}
                onChange={(e) => {
                  const nextType = e.target.value as AccSubledgerType;
                  setSubType(nextType);
                  if (!editingSub) {
                    setSubCode(suggestNextCoaSubledgerCode(coaNumberingConfig, nextType, subledgers));
                  }
                }}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
              >
                {(Object.keys(SUBLEDGER_TYPE_LABELS_FA) as AccSubledgerType[]).map((t) => (
                  <option key={t} value={t}>
                    {SUBLEDGER_TYPE_LABELS_FA[t]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <div>
            <label className="block font-bold mb-1">عنوان تفصیلی *</label>
            <input
              required
              value={subTitle}
              onChange={(e) => setSubTitle(e.target.value)}
              placeholder="مثلاً کارگاه تولید نان یا نام طرف‌حساب"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <div>
            <label className="block font-bold mb-1">توضیحات</label>
            <input
              value={subNotes}
              onChange={(e) => setSubNotes(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </div>
          <label className="flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={subActive} onChange={(e) => setSubActive(e.target.checked)} />
            <span>فعال است</span>
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <ErpButton variant="secondary" size="sm" onClick={() => setSubModalOpen(false)}>
              انصراف
            </ErpButton>
            <ErpButton type="submit" variant="primary" size="sm" disabled={busy}>
              ذخیره تفصیلی
            </ErpButton>
          </div>
        </form>
      </UnifiedModal>
    </div>
  );
};
