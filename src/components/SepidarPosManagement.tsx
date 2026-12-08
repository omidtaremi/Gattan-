/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 *
 * Independent ERP Module: «مدیریت سرویس صندوق سپیدار»
 * Strictly isolated staging, reconciliation, two-stage user-approved transfer,
 * monthly Rial reconciliation, operations logs & full audit trail.
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  Calendar,
  CheckCircle2,
  Database,
  Edit3,
  Eye,
  FileCheck2,
  GitCompare,
  History,
  LayoutDashboard,
  Link2,
  Package,
  Receipt,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  ShoppingBag,
  ShoppingCart,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import type { BranchDefinition, Period, User } from '../types';
import { isAdminUser } from '../shared/rbac';
import { SearchableSelect } from './SearchableSelect';
import {
  SEPIDAR_DEFAULT_DB_NAME,
  SEPIDAR_ENTITY_LABELS_FA,
  SEPIDAR_MASTER_ENTITY_TYPES,
  SEPIDAR_MATCH_STATUS_LABELS_FA,
  SEPIDAR_MAPPED_MEANING_LABELS_FA,
  SEPIDAR_STATUS_GROUP_LABELS_FA,
  analyzeSepidarItemPayload,
  extractReceiptChannelBreakdown,
  formatSyncStartDateDualFa,
  gregorianToJalali,
  jalaliToGregorian,
  matchesSepidarSearchQuery,
  type SepidarAuditLogItem,
  type SepidarDocumentTransferPreview,
  type SepidarEntityType,
  type SepidarErrorLogItem,
  type SepidarImportedDocumentRecord,
  type SepidarMappedStatusMeaning,
  type SepidarMatchStatus,
  type SepidarStagingRecord,
  type SepidarStatusCodeGroup,
  type SepidarStatusMappingRecord,
  type SepidarTransferHistoryItem,
} from '../shared/sepidarPos';
import {
  SepidarApiError,
  applySepidarMasterDecisionApi,
  approveSepidarDocumentTransferApi,
  fetchSepidarErpCandidates,
  fetchSepidarErrors,
  fetchSepidarOverview,
  fetchSepidarStagingRecords,
  fetchSepidarStatusMappings,
  fetchSepidarTransferHistory,
  previewSepidarDocumentTransferApi,
  recomputeSepidarMatchesApi,
  rejectSepidarStagingRecordApi,
  resolveSepidarErrorApi,
  saveSepidarStatusMappingApi,
  type SepidarDateFilterParams,
  type SepidarErpCandidates,
  type SepidarOverviewResponse,
} from '../services/sepidarPosService';
import {
  ErpButton,
  KpiStrip,
  ModuleHeader,
  ModulePrimaryTabs,
  StatusText,
  UnifiedModal,
  UnifiedSearchInput,
  type StatusTone,
  type TabOption,
} from './ui/UnifiedErpUi';
import { SepidarAgentsAndSettingsView } from './sepidar/SepidarAgentsAndSettingsView';
import { SepidarDailyDashboardView } from './sepidar/SepidarDailyDashboardView';
import { SepidarMonthlyReconciliationView } from './sepidar/SepidarMonthlyReconciliationView';
import { SepidarGlReadinessPanel } from './sepidar/SepidarGlReadinessPanel';

type SepidarSubTab =
  | 'daily_dashboard'
  | 'connection'
  | 'master_queue'
  | 'sales_docs'
  | 'purchase_docs'
  | 'treasury_docs'
  | 'master_reconcile'
  | 'document_transfer'
  | 'operations_logs'
  | 'monthly_report'
  | 'transfer_history';

export interface SepidarPosManagementProps {
  currentUser: User | null;
  branches: BranchDefinition[];
  activeBranchId: string;
  periods?: Period[];
  activePeriodId?: string;
  serverMode: 'postgres' | 'local';
  onRefreshFromServer?: () => Promise<void> | void;
}

type SepidarDateFilterMode = 'all' | 'period' | 'single' | 'range';

function getTodayJalaliStr(): string {
  try {
    const iso = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Tehran',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return formatSyncStartDateDualFa(iso)?.jalali || '';
  } catch {
    return '';
  }
}

function getPeriodDateRange(period: Period | undefined): { dateFrom?: string; dateTo?: string } {
  if (!period) return {};
  if (period.startDate || period.endDate) {
    return {
      dateFrom: period.startDate?.trim() || undefined,
      dateTo: period.endDate?.trim() || undefined,
    };
  }
  const m = String(period.id || '').trim().match(/^(1[34]\d{2})-(\d{2})$/);
  if (m) {
    const jy = Number(m[1]);
    const jm = Number(m[2]);
    let lastDay = jm <= 6 ? 31 : 30;
    if (jm === 12) {
      const g30 = jalaliToGregorian(jy, 12, 30);
      const back = gregorianToJalali(g30.gy, g30.gm, g30.gd);
      lastDay = back.jm === 12 && back.jd === 30 ? 30 : 29;
    }
    const jmStr = String(jm).padStart(2, '0');
    return {
      dateFrom: `${jy}/${jmStr}/01`,
      dateTo: `${jy}/${jmStr}/${String(lastDay).padStart(2, '0')}`,
    };
  }
  return {};
}

const CODE_GROUP_LABELS = SEPIDAR_STATUS_GROUP_LABELS_FA;

function statusToneForMatch(status: SepidarMatchStatus): StatusTone {
  switch (status) {
    case 'transferred':
    case 'approved':
      return 'success';
    case 'matched':
      return 'info';
    case 'conflict':
    case 'needs_review':
    case 'updated_after_transfer':
      return 'warning';
    case 'rejected':
      return 'danger';
    default:
      return 'neutral';
  }
}

function fmtRial(v?: number | null): string {
  if (v === null || v === undefined) return '—';
  return `${Math.round(v).toLocaleString('fa-IR')} ریال`;
}

function fmtDateFa(iso?: string | null): string {
  if (!iso) return '—';
  try {
    return new Date(iso).toLocaleString('fa-IR', {
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso);
  }
}

function getCandidateListForEntity(
  entityType: SepidarEntityType,
  candidates: SepidarErpCandidates | null
): Array<{ id: string; label: string; erpEntityType: string; searchBlob: string }> {
  if (!candidates) return [];
  switch (entityType) {
    case 'item':
      // STRICT RULE: Sepidar items match ONLY against Final Products in Sales (`products`), NEVER inventory `items`.
      return candidates.products.map((p) => ({
        id: p.id,
        label: `[محصول نهایی فروش] ${p.label}`,
        erpEntityType: 'product',
        searchBlob: `${p.label} ${p.accountId || ''} ${p.code || ''} ${p.barcode || ''} ${p.periodName || ''}`.toLowerCase(),
      }));
    case 'party':
      return [
        ...candidates.customers.map((c) => ({
          id: c.id,
          label: `[مشتری] ${c.label}`,
          erpEntityType: 'customer',
          searchBlob: `${c.label} ${c.code || ''}`.toLowerCase(),
        })),
        ...candidates.suppliers.map((s) => ({
          id: s.id,
          label: `[تأمین‌کننده] ${s.label}`,
          erpEntityType: 'supplier',
          searchBlob: s.label.toLowerCase(),
        })),
      ];
    case 'bank_account':
      return candidates.bankAccounts.map((b) => ({
        id: b.id,
        label: b.label,
        erpEntityType: 'bankAccount',
        searchBlob: b.label.toLowerCase(),
      }));
    case 'pos':
      return candidates.posTerminals.map((p) => ({
        id: p.id,
        label: p.label,
        erpEntityType: 'posTerminal',
        searchBlob: p.label.toLowerCase(),
      }));
    case 'cash':
      return candidates.cashDrawers.map((c) => ({
        id: c.id,
        label: c.label,
        erpEntityType: 'cashDrawer',
        searchBlob: c.label.toLowerCase(),
      }));
    case 'stock':
      return candidates.warehouses.map((w) => ({
        id: w.id,
        label: w.label,
        erpEntityType: 'warehouse',
        searchBlob: w.label.toLowerCase(),
      }));
    default:
      return [];
  }
}

export const SepidarPosManagement: React.FC<SepidarPosManagementProps> = ({
  currentUser,
  branches,
  activeBranchId,
  periods = [],
  activePeriodId,
  serverMode,
  onRefreshFromServer,
}) => {
  const isAdmin = isAdminUser(currentUser);
  const [activeTab, setActiveTab] = useState<SepidarSubTab>('daily_dashboard');
  const [notice, setNotice] = useState<{ text: string; tone: 'success' | 'error' } | null>(null);
  const [postgresRequired, setPostgresRequired] = useState(serverMode !== 'postgres');

  const [overview, setOverview] = useState<SepidarOverviewResponse | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);

  // Staging list state
  const [stagingRecords, setStagingRecords] = useState<SepidarStagingRecord[]>([]);
  const [stagingTotal, setStagingTotal] = useState(0);
  const [stagingTitleMismatchCount, setStagingTitleMismatchCount] = useState(0);
  const [loadingStaging, setLoadingStaging] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState<string>('');
  const [titleMismatchFilter, setTitleMismatchFilter] = useState<'' | 'mismatch' | 'matched'>('');

  // Status mappings & ERP candidates
  const [statusMappings, setStatusMappings] = useState<SepidarStatusMappingRecord[]>([]);
  const [erpCandidates, setErpCandidates] = useState<SepidarErpCandidates | null>(null);

  // Errors & transfer history
  const [errorsList, setErrorsList] = useState<SepidarErrorLogItem[]>([]);
  const [transferData, setTransferData] = useState<{
    history: SepidarTransferHistoryItem[];
    importedDocuments: SepidarImportedDocumentRecord[];
    auditLogs: SepidarAuditLogItem[];
  }>({ history: [], importedDocuments: [], auditLogs: [] });

  // Global Date / Financial Period Filter (applied across staging, logs, monthly report & history)
  const [dateFilterMode, setDateFilterMode] = useState<SepidarDateFilterMode>('all');
  const [filterPeriodId, setFilterPeriodId] = useState<string>(() => activePeriodId || periods[0]?.id || '');
  const [filterSingleJalali, setFilterSingleJalali] = useState<string>(() => getTodayJalaliStr());
  const [filterRangeFrom, setFilterRangeFrom] = useState<string>('');
  const [filterRangeTo, setFilterRangeTo] = useState<string>('');

  useEffect(() => {
    if (activePeriodId && !filterPeriodId) {
      setFilterPeriodId(activePeriodId);
    }
  }, [activePeriodId, filterPeriodId]);

  const activeDateFilter = useMemo<SepidarDateFilterParams & { label?: string }>(() => {
    if (dateFilterMode === 'period') {
      const p = periods.find((x) => x.id === filterPeriodId) || periods.find((x) => x.id === activePeriodId);
      const range = getPeriodDateRange(p);
      if (range.dateFrom || range.dateTo) {
        return {
          dateFrom: range.dateFrom,
          dateTo: range.dateTo,
          label: p ? `دوره: ${p.name}` : undefined,
        };
      }
      return {};
    }
    if (dateFilterMode === 'single') {
      const d = filterSingleJalali.trim();
      return d ? { jalaliDate: d, label: `تاریخ ${d}` } : {};
    }
    if (dateFilterMode === 'range') {
      const f = filterRangeFrom.trim();
      const t = filterRangeTo.trim();
      if (!f && !t) return {};
      return {
        dateFrom: f || undefined,
        dateTo: t || undefined,
        label: `${f || '...'} تا ${t || '...'}`,
      };
    }
    return {};
  }, [dateFilterMode, filterPeriodId, activePeriodId, periods, filterSingleJalali, filterRangeFrom, filterRangeTo]);

  // Modals & interactive selection
  const [inspectRecord, setInspectRecord] = useState<SepidarStagingRecord | null>(null);
  const [inspectSearch, setInspectSearch] = useState('');
  const [opsSearchText, setOpsSearchText] = useState('');
  const [historySearchText, setHistorySearchText] = useState('');
  const [linkRecord, setLinkRecord] = useState<SepidarStagingRecord | null>(null);
  const [selectedLinkErpId, setSelectedLinkErpId] = useState('');
  const [selectedLinkErpType, setSelectedLinkErpType] = useState('');
  const [editMasterModal, setEditMasterModal] = useState<{
    record: SepidarStagingRecord;
    action: 'approve_create' | 'approve_update';
    erpRecordId?: string;
    erpEntityType?: string;
  } | null>(null);
  const [overrideTitle, setOverrideTitle] = useState('');
  const [overrideAccCode, setOverrideAccCode] = useState('');
  const [overrideBarcode, setOverrideBarcode] = useState('');
  const [rejectTarget, setRejectTarget] = useState<SepidarStagingRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');

  // Document batch transfer selection + preview modal
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [docPreview, setDocPreview] = useState<SepidarDocumentTransferPreview | null>(null);
  const [allowDupWarnings, setAllowDupWarnings] = useState(false);
  const [transferNotes, setTransferNotes] = useState('');
  const [busyAction, setBusyAction] = useState(false);

  useEffect(() => {
    setInspectSearch('');
  }, [inspectRecord]);

  const filteredErrorsList = useMemo(() => {
    if (!opsSearchText.trim()) return errorsList;
    return errorsList.filter((err) =>
      matchesSepidarSearchQuery(opsSearchText, [
        err.errorCode,
        err.errorMessage,
        err.entityType,
        err.sourceId,
        err.severity,
      ])
    );
  }, [errorsList, opsSearchText]);

  const filteredTransferHistory = useMemo(() => {
    if (!historySearchText.trim()) return transferData.history;
    return transferData.history.filter((h) =>
      matchesSepidarSearchQuery(
        historySearchText,
        [h.transferBatchId, h.entityType, h.transferScope, h.approvedBy, h.recordCount],
        [h.totalAmountRial]
      )
    );
  }, [transferData.history, historySearchText]);

  const filteredImportedDocs = useMemo(() => {
    if (!historySearchText.trim()) return transferData.importedDocuments;
    return transferData.importedDocuments.filter((d) =>
      matchesSepidarSearchQuery(
        historySearchText,
        [d.docNumber, d.sourceId, d.jalaliDate, d.docDate, d.approvedBy, SEPIDAR_ENTITY_LABELS_FA[d.docType]],
        [d.netAmountRial]
      )
    );
  }, [transferData.importedDocuments, historySearchText]);

  const filteredAuditLogs = useMemo(() => {
    if (!historySearchText.trim()) return transferData.auditLogs;
    return transferData.auditLogs.filter((a) =>
      matchesSepidarSearchQuery(historySearchText, [a.action, a.actorUsername, a.targetId])
    );
  }, [transferData.auditLogs, historySearchText]);

  const filteredInspectPayloadLines = useMemo(() => {
    if (!inspectRecord) return '';
    const fullText = JSON.stringify(inspectRecord.payload, null, 2);
    if (!inspectSearch.trim()) return fullText;
    const lines = fullText.split('\n');
    const matched = lines.filter((line) => matchesSepidarSearchQuery(inspectSearch, [line]));
    return matched.length > 0 ? matched.join('\n') : '// هیچ فیلد یا مبلغی مطابق جستجو در این رکورد یافت نشد.';
  }, [inspectRecord, inspectSearch]);

  const notify = useCallback((text: string, tone: 'success' | 'error' = 'success') => {
    setNotice({ text, tone });
    setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 5500);
  }, []);

  const loadOverview = useCallback(async () => {
    setLoadingOverview(true);
    try {
      const data = await fetchSepidarOverview(activeBranchId);
      setOverview(data);
      setPostgresRequired(false);
    } catch (err: any) {
      if (err instanceof SepidarApiError && err.postgresRequired) {
        setPostgresRequired(true);
      } else {
        notify(err?.message || 'خطا در دریافت اطلاعات سرویس صندوق سپیدار', 'error');
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [activeBranchId, notify]);

  const loadTabData = useCallback(async () => {
    if (postgresRequired) return;
    const df = activeDateFilter;
    try {
      if (activeTab === 'master_queue' || activeTab === 'master_reconcile') {
        setLoadingStaging(true);
        const [stgRes, mapRes, candRes] = await Promise.all([
          fetchSepidarStagingRecords({
            branchId: activeBranchId,
            entityGroup: 'master',
            entityType: (entityFilter || undefined) as SepidarEntityType | undefined,
            matchStatus: statusFilter || undefined,
            titleMismatch: titleMismatchFilter || undefined,
            search: searchText || undefined,
            jalaliDate: df.jalaliDate,
            dateFrom: df.dateFrom,
            dateTo: df.dateTo,
            limit: 200,
          }),
          fetchSepidarStatusMappings(activeBranchId),
          activeTab === 'master_reconcile'
            ? fetchSepidarErpCandidates(activeBranchId).catch(() => null)
            : Promise.resolve(null),
        ]);
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        setStagingTitleMismatchCount(stgRes.titleMismatchCount || 0);
        setStatusMappings(mapRes.mappings);
        if (candRes) setErpCandidates(candRes.candidates);
      } else if (activeTab === 'sales_docs') {
        setLoadingStaging(true);
        const stgRes = await fetchSepidarStagingRecords({
          branchId: activeBranchId,
          entityType: 'sale_invoice',
          matchStatus: statusFilter || undefined,
          search: searchText || undefined,
          jalaliDate: df.jalaliDate,
          dateFrom: df.dateFrom,
          dateTo: df.dateTo,
          limit: 200,
        });
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
      } else if (activeTab === 'purchase_docs') {
        setLoadingStaging(true);
        const stgRes = await fetchSepidarStagingRecords({
          branchId: activeBranchId,
          entityType: 'purchase_invoice',
          matchStatus: statusFilter || undefined,
          search: searchText || undefined,
          jalaliDate: df.jalaliDate,
          dateFrom: df.dateFrom,
          dateTo: df.dateTo,
          limit: 200,
        });
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
      } else if (activeTab === 'treasury_docs') {
        setLoadingStaging(true);
        const targetType =
          entityFilter === 'receipt' || entityFilter === 'payment'
            ? (entityFilter as SepidarEntityType)
            : undefined;
        const [r1, r2] = targetType
          ? [
              await fetchSepidarStagingRecords({
                branchId: activeBranchId,
                entityType: targetType,
                matchStatus: statusFilter || undefined,
                search: searchText || undefined,
                jalaliDate: df.jalaliDate,
                dateFrom: df.dateFrom,
                dateTo: df.dateTo,
                limit: 150,
              }),
              null,
            ]
          : await Promise.all([
              fetchSepidarStagingRecords({
                branchId: activeBranchId,
                entityType: 'receipt',
                matchStatus: statusFilter || undefined,
                search: searchText || undefined,
                jalaliDate: df.jalaliDate,
                dateFrom: df.dateFrom,
                dateTo: df.dateTo,
                limit: 100,
              }),
              fetchSepidarStagingRecords({
                branchId: activeBranchId,
                entityType: 'payment',
                matchStatus: statusFilter || undefined,
                search: searchText || undefined,
                jalaliDate: df.jalaliDate,
                dateFrom: df.dateFrom,
                dateTo: df.dateTo,
                limit: 100,
              }),
            ]);
        const merged = [...r1.records, ...(r2?.records || [])];
        setStagingRecords(merged);
        setStagingTotal(r1.total + (r2?.total || 0));
      } else if (activeTab === 'document_transfer') {
        setLoadingStaging(true);
        const [stgRes, smRes] = await Promise.all([
          fetchSepidarStagingRecords({
            branchId: activeBranchId,
            entityGroup: 'document',
            entityType: (entityFilter || undefined) as SepidarEntityType | undefined,
            matchStatus: statusFilter || undefined,
            search: searchText || undefined,
            jalaliDate: df.jalaliDate,
            dateFrom: df.dateFrom,
            dateTo: df.dateTo,
            limit: 200,
          }),
          fetchSepidarStatusMappings(activeBranchId).catch(() => ({ ok: true, mappings: [] })),
        ]);
        setStagingRecords(stgRes.records);
        setStagingTotal(stgRes.total);
        if (Array.isArray(smRes.mappings)) setStatusMappings(smRes.mappings);
      } else if (activeTab === 'operations_logs') {
        const res = await fetchSepidarErrors(activeBranchId, df);
        setErrorsList(res.errors);
      } else if (activeTab === 'transfer_history') {
        const res = await fetchSepidarTransferHistory(activeBranchId, df);
        setTransferData({
          history: res.history,
          importedDocuments: res.importedDocuments,
          auditLogs: res.auditLogs,
        });
      }
    } catch (err: any) {
      if (err instanceof SepidarApiError && err.postgresRequired) {
        setPostgresRequired(true);
      } else {
        notify(err?.message || 'خطا در بارگذاری داده‌های این بخش', 'error');
      }
    } finally {
      setLoadingStaging(false);
    }
  }, [activeBranchId, activeDateFilter, activeTab, entityFilter, notify, postgresRequired, searchText, statusFilter, titleMismatchFilter]);

  useEffect(() => {
    setPostgresRequired(serverMode !== 'postgres');
    loadOverview();
  }, [activeBranchId, serverMode, loadOverview]);

  useEffect(() => {
    setEntityFilter('');
    setStatusFilter('');
    setTitleMismatchFilter('');
    setStagingTitleMismatchCount(0);
    setSearchText('');
    setSelectedDocIds([]);
  }, [activeTab]);

  useEffect(() => {
    if (
      !postgresRequired &&
      activeTab !== 'daily_dashboard' &&
      activeTab !== 'connection' &&
      activeTab !== 'monthly_report'
    ) {
      loadTabData();
    }
  }, [activeTab, entityFilter, statusFilter, titleMismatchFilter, searchText, activeDateFilter, postgresRequired, loadTabData]);

  const handleRecomputeMatches = async () => {
    setBusyAction(true);
    try {
      const res = await recomputeSepidarMatchesApi(activeBranchId);
      const resetPart =
        res.resetInvalidItemLinksCount && res.resetInvalidItemLinksCount > 0
          ? ` — ${res.resetInvalidItemLinksCount.toLocaleString('fa-IR')} اتصال نامعتبر قبلی کالا (انبار یا دوره غیرفعال) بازنشانی شد`
          : '';
      notify(
        `تطبیق مجدد انجام شد (${res.updatedMasterCount.toLocaleString('fa-IR')} رکورد پایه و ${res.updatedDocCount.toLocaleString('fa-IR')} سند بررسی گردید${resetPart}).`
      );
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در محاسبه مجدد تطبیق', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const openEditMasterModal = (
    rec: SepidarStagingRecord,
    action: 'approve_create' | 'approve_update',
    erpRecordId?: string,
    erpEntityType?: string
  ) => {
    const p = rec.payload || {};
    if (rec.entityType === 'item') {
      const info = analyzeSepidarItemPayload(p);
      setOverrideTitle(info.cleanTitle || (info.titleIsBarcode ? '' : info.rawTitle));
      setOverrideAccCode(info.code || '');
      setOverrideBarcode(info.effectiveBarcode || '');
    } else if (rec.entityType === 'party') {
      const fullName = [p.Title, p.Name || p.FirstName, p.LastName]
        .map((x) => String(x || '').trim())
        .filter(Boolean)
        .join(' ');
      setOverrideTitle(fullName);
      setOverrideAccCode(String(p.Code || '').trim());
      setOverrideBarcode('');
    } else {
      setOverrideTitle(String(p.Title || rec.displayTitle || '').trim());
      setOverrideAccCode(String(p.Code || '').trim());
      setOverrideBarcode('');
    }
    setEditMasterModal({
      record: rec,
      action,
      erpRecordId: erpRecordId || rec.erpRecordId || rec.suggestedErpId || undefined,
      erpEntityType:
        rec.entityType === 'item'
          ? 'product'
          : erpEntityType || rec.erpEntityType || undefined,
    });
  };

  const handleMasterDecision = async (
    rec: SepidarStagingRecord,
    action: 'approve_create' | 'approve_update' | 'link_existing' | 'reset_to_review',
    erpRecordId?: string,
    erpEntityType?: string,
    overrideFields?: { title?: string; accountingCode?: string; barcode?: string }
  ) => {
    setBusyAction(true);
    try {
      const res = await applySepidarMasterDecisionApi({
        stagingId: rec.id,
        action,
        erpRecordId,
        erpEntityType,
        overrideFields,
        branchId: activeBranchId,
      });
      notify(res.message);
      setLinkRecord(null);
      setEditMasterModal(null);
      await Promise.all([loadOverview(), loadTabData()]);
      if (onRefreshFromServer) await onRefreshFromServer();
    } catch (err: any) {
      notify(err?.message || 'خطا در اعمال تصمیم اطلاعات پایه', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleConfirmReject = async () => {
    if (!rejectTarget) return;
    setBusyAction(true);
    try {
      if (rejectTarget.entityGroup === 'master') {
        await applySepidarMasterDecisionApi({
          stagingId: rejectTarget.id,
          action: 'reject',
          rejectReason: rejectReason || 'ردشده توسط کاربر',
          branchId: activeBranchId,
        });
      } else {
        await rejectSepidarStagingRecordApi(rejectTarget.id, rejectReason || 'ردشده توسط کاربر', activeBranchId);
      }
      setRejectTarget(null);
      setRejectReason('');
      notify('رکورد با دلیل مشخص‌شده رد شد.');
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در رد رکورد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleSaveStatusMapping = async (
    m: SepidarStatusMappingRecord,
    meaning: SepidarMappedStatusMeaning,
    labelFa: string,
    isConfirmed: boolean
  ) => {
    setBusyAction(true);
    try {
      await saveSepidarStatusMappingApi({
        codeGroup: m.codeGroup,
        rawCode: m.rawCode,
        mappedMeaning: meaning,
        labelFa,
        isConfirmed,
        branchId: activeBranchId,
      });
      notify(`نگاشت کد خام ${m.rawCode} ذخیره شد.`);
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در ذخیره نگاشت کد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleOpenDocumentPreview = async (ids: string[]) => {
    if (ids.length === 0) return;
    setBusyAction(true);
    try {
      const res = await previewSepidarDocumentTransferApi(ids, activeBranchId);
      setDocPreview(res.preview);
      setAllowDupWarnings(false);
      setTransferNotes('');
    } catch (err: any) {
      notify(err?.message || 'خطا در تهیه پیش‌نمایش انتقال اسناد', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const handleCommitDocumentTransfer = async () => {
    if (!docPreview || docPreview.eligibleIds.length === 0) return;
    setBusyAction(true);
    try {
      const res = await approveSepidarDocumentTransferApi({
        stagingIds: docPreview.eligibleIds,
        allowDuplicateWarnings: allowDupWarnings,
        notes: transferNotes,
        branchId: activeBranchId,
      });
      setDocPreview(null);
      setSelectedDocIds([]);
      notify(res.message);
      await Promise.all([loadOverview(), loadTabData()]);
    } catch (err: any) {
      notify(err?.message || 'خطا در انتقال اسناد تاییدشده', 'error');
    } finally {
      setBusyAction(false);
    }
  };

  const tabs: TabOption<SepidarSubTab>[] = useMemo(() => {
    const c = overview?.countsByEntity || {};
    const masterPending = SEPIDAR_MASTER_ENTITY_TYPES.reduce(
      (sum, et) => sum + (c[et]?.pending || 0) + (c[et]?.needsReview || 0),
      0
    );
    const docPending =
      (c.sale_invoice?.pending || 0) +
      (c.purchase_invoice?.pending || 0) +
      (c.receipt?.pending || 0) +
      (c.payment?.pending || 0);

    return [
      { id: 'daily_dashboard', label: 'داشبورد روزانه فروش و صندوق', icon: LayoutDashboard },
      { id: 'connection', label: 'تنظیم اتصال و وضعیت سرویس', icon: Server, count: overview?.agents.length },
      { id: 'master_queue', label: 'اطلاعات پایه و صف بررسی', icon: Package, count: masterPending },
      { id: 'sales_docs', label: 'اسناد فروش', icon: ShoppingCart, count: c.sale_invoice?.total },
      { id: 'purchase_docs', label: 'اسناد خرید', icon: ShoppingBag, count: c.purchase_invoice?.total },
      {
        id: 'treasury_docs',
        label: 'دریافت‌ها و پرداخت‌ها',
        icon: Wallet,
        count: (c.receipt?.total || 0) + (c.payment?.total || 0),
      },
      {
        id: 'master_reconcile',
        label: 'تطبیق و تأیید اطلاعات پایه',
        icon: GitCompare,
        badge: overview?.unmappedCodesCount ? `${overview.unmappedCodesCount} کد نگاشت‌نشده` : undefined,
      },
      { id: 'document_transfer', label: 'تأیید و انتقال اسناد به ERP', icon: FileCheck2, count: docPending },
      {
        id: 'operations_logs',
        label: 'گزارش عملیات و خطاها',
        icon: AlertTriangle,
        count: overview?.unresolvedErrorsCount,
      },
      { id: 'monthly_report', label: 'گزارش ماهانه تطبیق فروش', icon: BarChart3 },
      { id: 'transfer_history', label: 'سابقه تأییدها و انتقال', icon: History },
    ];
  }, [overview]);

  const activeBranchName =
    overview?.branchName || branches.find((b) => b.id === activeBranchId)?.name || activeBranchId;

  return (
    <div className="space-y-5">
      <ModuleHeader
        icon={<Database className="w-5 h-5" />}
        title="مدیریت سرویس صندوق سپیدار"
        subtitle={`مخزن ایزوله بررسی، تطبیق و انتقال کنترل‌شده داده‌های ${SEPIDAR_DEFAULT_DB_NAME} (ریال) — جدا از اطلاعات عملیاتی ERP`}
        metaItems={[`شعبه فعال: ${activeBranchName}`, 'واحد مبالغ: ریال']}
        actions={
          !postgresRequired && (
            <div className="flex items-center gap-2">
              <ErpButton
                size="sm"
                variant="secondary"
                disabled={busyAction}
                icon={<ArrowLeftRight className="w-3.5 h-3.5" />}
                onClick={handleRecomputeMatches}
              >
                بروزرسانی تطبیق‌ها
              </ErpButton>
              <ErpButton
                size="sm"
                variant="secondary"
                disabled={loadingOverview || loadingStaging}
                icon={<RefreshCw className={`w-3.5 h-3.5 ${loadingOverview ? 'animate-spin' : ''}`} />}
                onClick={() => {
                  loadOverview();
                  if (
                    activeTab !== 'daily_dashboard' &&
                    activeTab !== 'connection' &&
                    activeTab !== 'monthly_report'
                  ) {
                    loadTabData();
                  }
                }}
              >
                بروزرسانی
              </ErpButton>
            </div>
          )
        }
      />

      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-bold flex items-center justify-between gap-2 ${
            notice.tone === 'error'
              ? 'bg-rose-50 dark:bg-rose-950/40 border-rose-200 dark:border-rose-500/30 text-rose-700 dark:text-rose-300'
              : 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
          }`}
        >
          <span>{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-[11px] opacity-70 hover:opacity-100">
            بستن
          </button>
        </div>
      )}

      {/* Top KPI Summary Strip */}
      {!postgresRequired && overview && (
        <KpiStrip
          items={[
            {
              label: 'عامل‌های ویندوزی متصل',
              value: `${overview.agents.filter((a) => a.online).length} / ${overview.agents.length}`,
              sublabel: overview.agents.some((a) => !a.branchConfirmed) ? 'در انتظار تایید شعبه' : 'شعبه تاییدشده',
              tone: overview.agents.some((a) => a.online) ? 'success' : 'default',
            },
            {
              label: 'در صف بررسی و تطبیق',
              value:
                (overview.countsByStatus.new || 0) +
                (overview.countsByStatus.matched || 0) +
                (overview.countsByStatus.needs_review || 0) +
                (overview.countsByStatus.conflict || 0),
              sublabel: `${overview.countsByStatus.updated_after_transfer || 0} تغییر پس از انتقال`,
              tone: 'info',
            },
            {
              label: 'منتقل‌شده با تایید کاربر',
              value: overview.countsByStatus.transferred || 0,
              sublabel: 'رکورد پایه + اسناد',
              tone: 'success',
            },
            {
              label: 'خطاهای باز و کدهای نگاشت‌نشده',
              value: overview.unresolvedErrorsCount + overview.unmappedCodesCount,
              sublabel: `${overview.unresolvedErrorsCount} خطا · ${overview.unmappedCodesCount} کد خام`,
              tone:
                overview.unresolvedErrorsCount + overview.unmappedCodesCount > 0 ? 'warning' : 'default',
            },
          ]}
        />
      )}

      <ModulePrimaryTabs
        moduleId="sepidar_pos"
        tabs={tabs}
        activeTab={activeTab}
        onChange={(t) => setActiveTab(t)}
      />

      {/* Global Date / Financial Period Filter Bar (all tabs except Daily Dashboard & Connection) */}
      {!postgresRequired && activeTab !== 'daily_dashboard' && activeTab !== 'connection' && (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 font-black text-slate-700 dark:text-slate-200">
              <Calendar className="w-4 h-4 text-slate-500 dark:text-slate-400" />
              فیلتر تاریخ / دوره:
            </span>
            <select
              value={dateFilterMode}
              onChange={(e) => {
                const next = e.target.value as SepidarDateFilterMode;
                setDateFilterMode(next);
                if (next === 'period' && !filterPeriodId) {
                  setFilterPeriodId(activePeriodId || periods[0]?.id || '');
                }
              }}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
            >
              <option value="all">همه زمان‌ها</option>
              {periods.length > 0 && <option value="period">بر اساس دوره مالی</option>}
              <option value="single">یک روز مشخص (شمسی)</option>
              <option value="range">بازه تاریخ (از ... تا ...)</option>
            </select>

            {dateFilterMode === 'period' && periods.length > 0 && (
              <select
                value={filterPeriodId}
                onChange={(e) => setFilterPeriodId(e.target.value)}
                className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-bold text-slate-800 dark:text-slate-100"
              >
                {periods.map((pr) => (
                  <option key={pr.id} value={pr.id}>
                    {pr.name}
                    {pr.isActive ? ' (فعال)' : ''}
                  </option>
                ))}
              </select>
            )}

            {dateFilterMode === 'single' && (
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  dir="ltr"
                  value={filterSingleJalali}
                  onChange={(e) => setFilterSingleJalali(e.target.value)}
                  placeholder="1405/01/15"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
                <button
                  type="button"
                  onClick={() => setFilterSingleJalali(getTodayJalaliStr())}
                  className="h-9 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  امروز
                </button>
              </div>
            )}

            {dateFilterMode === 'range' && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-slate-500 dark:text-slate-400">از:</span>
                <input
                  type="text"
                  dir="ltr"
                  value={filterRangeFrom}
                  onChange={(e) => setFilterRangeFrom(e.target.value)}
                  placeholder="1405/01/01"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
                <span className="text-[11px] text-slate-500 dark:text-slate-400">تا:</span>
                <input
                  type="text"
                  dir="ltr"
                  value={filterRangeTo}
                  onChange={(e) => setFilterRangeTo(e.target.value)}
                  placeholder="1405/01/31"
                  className="h-9 w-28 px-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs font-mono font-bold text-center text-slate-800 dark:text-slate-100"
                />
              </div>
            )}
          </div>

          {dateFilterMode !== 'all' && (
            <div className="flex items-center gap-2 text-xs">
              {activeDateFilter.label && (
                <span className="font-bold text-cyan-700 dark:text-cyan-400">
                  بازه فعال: {activeDateFilter.label}
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setDateFilterMode('all');
                  setFilterRangeFrom('');
                  setFilterRangeTo('');
                }}
                className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                پاک‌سازی
              </button>
            </div>
          )}
        </div>
      )}

      {/* Preview / Non-PostgreSQL Mode Safe Notice */}
      {postgresRequired ? (
        <div className="rounded-2xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/30 p-6 space-y-3">
          <div className="flex items-start gap-3">
            <ShieldAlert className="w-6 h-6 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="space-y-1.5">
              <h3 className="text-sm font-black text-amber-900 dark:text-amber-200">
                حالت پیش‌نمایش محلی فعال است (نیازمند سرور PostgreSQL)
              </h3>
              <p className="text-xs text-amber-800 dark:text-amber-300 leading-6">
                ذخیره‌سازی جداول ایزوله <span className="font-mono font-bold">sepidar_*</span>، مدیریت کلید عامل‌های ویندوزی، دریافت بسته‌های HTTPS از دیتابیس <span className="font-mono font-bold">{SEPIDAR_DEFAULT_DB_NAME}</span> و تایید دو مرحله‌ای روی سرور Ubuntu با اتصال PostgreSQL فعال می‌شود. در حالت پیش‌نمایش محلی هیچ داده جعلی یا تستی به صورت خودکار ساخته نمی‌شود.
              </p>
              <div className="text-[11px] text-amber-700 dark:text-amber-400 pt-1">
                برای فعال‌سازی روی سرور: مایگریشن{' '}
                <span className="font-mono font-bold">db/migrations/001_sepidar_pos_staging.sql</span> را اجرا کرده و سرویس ویندوزی پوشه{' '}
                <span className="font-mono font-bold">sepidar-agent-windows</span> را روی سیستم صندوق نصب کنید.
              </div>
            </div>
          </div>
        </div>
      ) : (
        <>
          {/* PHASE 1: DAILY SALES & CASH DASHBOARD (READ-ONLY ON ERP, STAGING-ONLY) */}
          {activeTab === 'daily_dashboard' && (
            <SepidarDailyDashboardView
              branchId={activeBranchId}
              branches={branches}
              currentUser={currentUser}
              onNotify={notify}
              onJumpToTab={(t) => setActiveTab(t as SepidarSubTab)}
            />
          )}

          {/* SUBSECTION 1: CONNECTION & AGENT STATUS */}
          {activeTab === 'connection' && (
            <SepidarAgentsAndSettingsView
              branchId={activeBranchId}
              branches={branches}
              isAdmin={isAdmin}
              agents={overview?.agents || []}
              checkpoints={overview?.checkpoints || []}
              serverAgentRelease={overview?.serverAgentRelease || null}
              onChanged={loadOverview}
              onNotify={notify}
            />
          )}

          {/* SUBSECTION 2, 3, 4, 5, 6, 7: STAGING QUEUES & APPROVAL WORKFLOWS */}
          {(activeTab === 'master_queue' ||
            activeTab === 'sales_docs' ||
            activeTab === 'purchase_docs' ||
            activeTab === 'treasury_docs' ||
            activeTab === 'master_reconcile' ||
            activeTab === 'document_transfer') && (
            <div className="space-y-4">
              {/* Filter Bar */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                  <UnifiedSearchInput
                    value={searchText}
                    onChange={setSearchText}
                    placeholder="جستجو بر اساس مبلغ (ریال)، عنوان، کد، بارکد، شماره سند یا SourceID..."
                  />
                  {(activeTab === 'master_queue' || activeTab === 'master_reconcile') && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه اطلاعات پایه</option>
                      {SEPIDAR_MASTER_ENTITY_TYPES.map((et) => (
                        <option key={et} value={et}>
                          {SEPIDAR_ENTITY_LABELS_FA[et]}
                        </option>
                      ))}
                    </select>
                  )}
                  {activeTab === 'treasury_docs' && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه دریافت‌ها و پرداخت‌ها</option>
                      <option value="receipt">فقط دریافت‌ها (POS.Receipt)</option>
                      <option value="payment">فقط پرداخت‌ها (POS.Payment)</option>
                    </select>
                  )}
                  {activeTab === 'document_transfer' && (
                    <select
                      value={entityFilter}
                      onChange={(e) => setEntityFilter(e.target.value)}
                      className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                    >
                      <option value="">همه انواع اسناد</option>
                      <option value="sale_invoice">فاکتور فروش</option>
                      <option value="purchase_invoice">فاکتور خرید</option>
                      <option value="receipt">دریافت</option>
                      <option value="payment">پرداخت</option>
                    </select>
                  )}
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-bold"
                  >
                    <option value="">همه وضعیت‌ها</option>
                    {(Object.keys(SEPIDAR_MATCH_STATUS_LABELS_FA) as SepidarMatchStatus[]).map((st) => (
                      <option key={st} value={st}>
                        {SEPIDAR_MATCH_STATUS_LABELS_FA[st]}
                      </option>
                    ))}
                  </select>
                  {(activeTab === 'master_queue' || activeTab === 'master_reconcile') && (
                    <select
                      value={titleMismatchFilter}
                      onChange={(e) =>
                        setTitleMismatchFilter(e.target.value as '' | 'mismatch' | 'matched')
                      }
                      className={`h-9 px-3 rounded-xl border text-xs font-bold ${
                        titleMismatchFilter === 'mismatch'
                          ? 'border-amber-400 dark:border-amber-500/60 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950'
                      }`}
                    >
                      <option value="">تطابق عنوان با ERP (همه)</option>
                      <option value="mismatch">
                        تطبیق‌شده با مغایرت عنوان
                        {stagingTitleMismatchCount > 0
                          ? ` (${stagingTitleMismatchCount.toLocaleString('fa-IR')})`
                          : ''}
                      </option>
                      <option value="matched">تطبیق‌شده با عنوان منطبق</option>
                    </select>
                  )}
                </div>

                {activeTab === 'document_transfer' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-500">
                      انتخاب‌شده: {selectedDocIds.length.toLocaleString('fa-IR')} سند
                    </span>
                    <ErpButton
                      variant="primary"
                      size="sm"
                      disabled={selectedDocIds.length === 0 || busyAction}
                      icon={<FileCheck2 className="w-4 h-4" />}
                      onClick={() => handleOpenDocumentPreview(selectedDocIds)}
                    >
                      پیش‌نمایش و تأیید انتقال دسته‌ای
                    </ErpButton>
                  </div>
                )}
              </div>

              {/* Final Product Matching Rule Notice for Master Reconcile */}
              {(activeTab === 'master_reconcile' || activeTab === 'master_queue') && (
                <div className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs text-slate-700 dark:text-slate-300 leading-5">
                  <strong className="font-black text-slate-900 dark:text-slate-100">قاعده تطبیق کالاهای سپیدار:</strong>{' '}
                  کالاهای دریافتی از سپیدار صرفاً با <strong className="font-black">محصولات نهایی بخش فروش (Products) در دوره مالی فعال</strong> و بر اساس <strong className="font-black">کد حسابداری محصول (accountId = Code)</strong> تطبیق داده می‌شوند و هیچ‌گاه به کالاهای انبار/مواد اولیه یا دوره‌های مالی غیرفعال متصل نمی‌شوند. با کلیک روی دکمه <strong className="font-black">«بروزرسانی تطبیق‌ها»</strong>، تمام اتصالات نامعتبر قبلی (حتی موارد منتقل‌شده قبلی به انبار) به‌طور خودکار بازنشانی و مجدداً با محصولات نهایی دوره فعال تطبیق داده می‌شوند.
                </div>
              )}

              {/* Stage 2 V1 Isolation Banner + Independent GL Readiness Visibility */}
              {activeTab === 'document_transfer' && (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-2xl border border-cyan-200 dark:border-cyan-500/30 bg-cyan-50/70 dark:bg-cyan-950/30 text-xs text-cyan-900 dark:text-cyan-200 leading-5">
                    <strong>مرحله ۲ (انتقال کنترل‌شده اسناد):</strong> انتقال فقط برای اسنادی مجاز است که تمام اطلاعات پایه مرتبط (کالا، طرف حساب، حساب/صندوق/کارتخوان) و نگاشت کد وضعیت خام آن‌ها تایید شده باشد. در نسخه اول، اسناد تاییدشده در مخزن ایزوله <span className="font-mono font-bold">sepidar_imported_documents</span> ثبت می‌شوند و بدون تأیید جداگانه، هیچ تغییری در موجودی انبار یا مانده خزانه ایجاد نمی‌کنند.
                  </div>
                  <SepidarGlReadinessPanel
                    activeBranchId={activeBranchId}
                    activePeriodId={activePeriodId || filterPeriodId || periods[0]?.id || ''}
                    statusMappings={statusMappings}
                    onNavigateStatusMapping={() => setActiveTab('master_reconcile')}
                  />
                </div>
              )}

              {/* Staging Records Table */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-slate-700 dark:text-slate-300">
                    تعداد کل رکوردهای staging مطابق فیلتر: {stagingTotal.toLocaleString('fa-IR')}
                  </span>
                  <div className="flex items-center gap-2">
                    {(activeTab === 'master_queue' || activeTab === 'master_reconcile') &&
                      stagingTitleMismatchCount > 0 && (
                        <button
                          type="button"
                          onClick={() =>
                            setTitleMismatchFilter((prev) => (prev === 'mismatch' ? '' : 'mismatch'))
                          }
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition cursor-pointer ${
                            titleMismatchFilter === 'mismatch'
                              ? 'bg-amber-500 text-white border-amber-500'
                              : 'bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-500/40 hover:bg-amber-100 dark:hover:bg-amber-950/60'
                          }`}
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span>
                            {stagingTitleMismatchCount.toLocaleString('fa-IR')} مورد تطبیق‌شده دارای مغایرت عنوان با ERP
                          </span>
                          {titleMismatchFilter === 'mismatch' && <X className="w-3 h-3" />}
                        </button>
                      )}
                    {loadingStaging && <span className="text-slate-400">در حال بارگذاری...</span>}
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        {activeTab === 'document_transfer' && (
                          <th className="py-2.5 px-3 w-10">
                            <input
                              type="checkbox"
                              checked={
                                stagingRecords.length > 0 &&
                                stagingRecords
                                  .filter((r) => r.matchStatus !== 'transferred' && r.matchStatus !== 'rejected')
                                  .every((r) => selectedDocIds.includes(r.id))
                              }
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSelectedDocIds(
                                    stagingRecords
                                      .filter((r) => r.matchStatus !== 'transferred' && r.matchStatus !== 'rejected')
                                      .map((r) => r.id)
                                  );
                                } else {
                                  setSelectedDocIds([]);
                                }
                              }}
                            />
                          </th>
                        )}
                        <th className="py-2.5 px-3 font-bold">نوع / شناسه مبدأ</th>
                        <th className="py-2.5 px-3 font-bold">عنوان / شماره سند</th>
                        <th className="py-2.5 px-3 font-bold">
                          {activeTab === 'master_queue' || activeTab === 'master_reconcile'
                            ? 'کد / بارکد'
                            : 'تاریخ / کد وضعیت خام'}
                        </th>
                        <th className="py-2.5 px-3 font-bold">
                          {activeTab === 'master_queue' || activeTab === 'master_reconcile'
                            ? 'پیشنهاد تطبیق ERP'
                            : activeTab === 'treasury_docs'
                            ? 'تفکیک کانال‌های پرداخت (ریال)'
                            : 'مبلغ خالص (ریال)'}
                        </th>
                        <th className="py-2.5 px-3 font-bold">وضعیت بررسی</th>
                        <th className="py-2.5 px-3 font-bold">عملیات</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {stagingRecords.length === 0 ? (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-400">
                            رکوردی در این صف وجود ندارد.
                          </td>
                        </tr>
                      ) : (
                        stagingRecords.map((rec) => {
                          const isDoc = rec.entityGroup === 'document';
                          const receiptBreakdown =
                            rec.entityType === 'receipt' ? extractReceiptChannelBreakdown(rec.payload) : null;
                          const canSelectForTransfer =
                            rec.matchStatus !== 'transferred' && rec.matchStatus !== 'rejected';

                          return (
                            <tr key={rec.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30 align-top">
                              {activeTab === 'document_transfer' && (
                                <td className="py-2.5 px-3">
                                  <input
                                    type="checkbox"
                                    disabled={!canSelectForTransfer}
                                    checked={selectedDocIds.includes(rec.id)}
                                    onChange={(e) => {
                                      setSelectedDocIds((prev) =>
                                        e.target.checked
                                          ? [...prev, rec.id]
                                          : prev.filter((id) => id !== rec.id)
                                      );
                                    }}
                                  />
                                </td>
                              )}
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-800 dark:text-slate-200">
                                  {SEPIDAR_ENTITY_LABELS_FA[rec.entityType]}
                                </div>
                                <div className="font-mono text-[11px] text-slate-400">ID: {rec.sourceId}</div>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="font-bold text-slate-900 dark:text-slate-100">
                                  {rec.displayTitle || rec.docNumber || '—'}
                                  {rec.isReturn && (
                                    <span className="mr-1.5 text-[10px] font-black text-rose-600 dark:text-rose-400">
                                      [مرجوعی]
                                    </span>
                                  )}
                                </div>
                                {rec.titleIsBarcode && (
                                  <div className="mt-1 inline-flex items-start gap-1 text-[11px] font-bold text-amber-700 dark:text-amber-300">
                                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                                    <span>
                                      {rec.titleBarcodeWarning || 'در سپیدار مقدار بارکد در فیلد Title ثبت شده است.'}
                                    </span>
                                  </div>
                                )}
                                {rec.matchReason && (
                                  <p className="text-[11px] text-slate-500 mt-0.5 max-w-md">{rec.matchReason}</p>
                                )}
                                {rec.duplicateCandidates.length > 0 && (
                                  <p className="text-[11px] font-bold text-amber-600 dark:text-amber-400 mt-0.5">
                                    هشدار شباهت با سابقه اکسل ERP ({rec.duplicateCandidates.length} مورد)
                                  </p>
                                )}
                              </td>
                              <td className="py-2.5 px-3 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                                {!isDoc ? (
                                  <div>
                                    <div>
                                      {rec.entityType === 'item' ? 'کد حسابداری (Code): ' : 'کد: '}
                                      {rec.sourceCode || '—'}
                                    </div>
                                    {rec.sourceBarcode && <div>بارکد: {rec.sourceBarcode}</div>}
                                  </div>
                                ) : (
                                  <div>
                                    <div>{rec.jalaliDate || rec.docDate?.slice(0, 10) || '—'}</div>
                                    <div className="text-slate-400">
                                      State={rec.rawStateCode ?? '—'}
                                      {rec.rawTypeCode ? ` · Type=${rec.rawTypeCode}` : ''}
                                    </div>
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                {!isDoc ? (
                                  <div className="text-[11px] space-y-1.5">
                                    {rec.erpRecordId ? (
                                      <span className="text-emerald-700 dark:text-emerald-400 font-bold block">
                                        متصل به ERP: {rec.suggestedErpLabel || rec.erpRecordId}
                                      </span>
                                    ) : rec.suggestedErpLabel ? (
                                      <span className="text-cyan-700 dark:text-cyan-400 font-bold block">
                                        {rec.suggestedErpLabel}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">ایجاد جدید پیشنهادی</span>
                                    )}
                                    {(() => {
                                      const isLinkedOrMatched = Boolean(rec.erpRecordId || rec.suggestedErpId);
                                      if (!isLinkedOrMatched) return null;
                                      const titleDiff = (rec.diffSummary || []).find(
                                        (d) => d.field === 'Title' || d.field === 'TitleWarning'
                                      );
                                      if (!titleDiff) return null;
                                      return (
                                        <div className="p-2 rounded-lg border border-amber-300 dark:border-amber-500/40 bg-amber-50/90 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 space-y-0.5 max-w-xs">
                                          <div className="flex items-center gap-1 font-black text-[10px]">
                                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                            <span>مغایرت عنوان بین صندوق و ERP</span>
                                          </div>
                                          <div className="text-[10px] leading-4">
                                            <span className="text-amber-700 dark:text-amber-400">صندوق: </span>
                                            <span className="font-bold">{titleDiff.sourceValue || '—'}</span>
                                          </div>
                                          <div className="text-[10px] leading-4">
                                            <span className="text-amber-700 dark:text-amber-400">ERP: </span>
                                            <span className="font-bold">{titleDiff.erpValue || '—'}</span>
                                          </div>
                                        </div>
                                      );
                                    })()}
                                  </div>
                                ) : receiptBreakdown ? (
                                  <div className="text-[11px] font-mono space-y-0.5">
                                    <div>نقد: {fmtRial(receiptBreakdown.cashRial)}</div>
                                    <div>کارت‌خوان: {fmtRial(receiptBreakdown.posCardRial)}</div>
                                    <div>بانک/حواله: {fmtRial(receiptBreakdown.bankTransferRial)}</div>
                                  </div>
                                ) : (
                                  <div className="font-mono font-bold tabular-nums text-slate-900 dark:text-slate-100">
                                    {fmtRial(rec.netAmountRial)}
                                  </div>
                                )}
                              </td>
                              <td className="py-2.5 px-3">
                                <StatusText tone={statusToneForMatch(rec.matchStatus)}>
                                  {SEPIDAR_MATCH_STATUS_LABELS_FA[rec.matchStatus] || rec.matchStatus}
                                </StatusText>
                              </td>
                              <td className="py-2.5 px-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <ErpButton
                                    size="sm"
                                    variant="ghost"
                                    icon={<Eye className="w-3.5 h-3.5" />}
                                    onClick={() => setInspectRecord(rec)}
                                  >
                                    جزئیات
                                  </ErpButton>

                                  {activeTab === 'master_reconcile' &&
                                    rec.matchStatus !== 'transferred' &&
                                    rec.matchStatus !== 'rejected' && (
                                      <>
                                        {!rec.suggestedErpId ? (
                                          <ErpButton
                                            size="sm"
                                            variant="primary"
                                            disabled={busyAction}
                                            icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                            onClick={() => {
                                              if (rec.entityType === 'item') {
                                                openEditMasterModal(rec, 'approve_create');
                                              } else {
                                                handleMasterDecision(rec, 'approve_create');
                                              }
                                            }}
                                          >
                                            تایید ایجاد
                                          </ErpButton>
                                        ) : (
                                          <ErpButton
                                            size="sm"
                                            variant="primary"
                                            disabled={busyAction}
                                            icon={<CheckCircle2 className="w-3.5 h-3.5" />}
                                            onClick={() => {
                                              if (rec.entityType === 'item') {
                                                openEditMasterModal(
                                                  rec,
                                                  'approve_update',
                                                  rec.suggestedErpId || undefined,
                                                  'product'
                                                );
                                              } else {
                                                handleMasterDecision(
                                                  rec,
                                                  'approve_update',
                                                  rec.suggestedErpId || undefined,
                                                  rec.erpEntityType || undefined
                                                );
                                              }
                                            }}
                                          >
                                            تایید بروزرسانی
                                          </ErpButton>
                                        )}
                                        <ErpButton
                                          size="sm"
                                          variant="secondary"
                                          disabled={busyAction}
                                          icon={<Link2 className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setLinkRecord(rec);
                                            setSelectedLinkErpId(rec.suggestedErpId || '');
                                            setSelectedLinkErpType(
                                              rec.entityType === 'item' ? 'product' : rec.erpEntityType || ''
                                            );
                                          }}
                                        >
                                          اتصال دستی
                                        </ErpButton>
                                        <ErpButton
                                          size="sm"
                                          variant="danger-subtle"
                                          disabled={busyAction}
                                          icon={<XCircle className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setRejectTarget(rec);
                                            setRejectReason('');
                                          }}
                                        >
                                          رد
                                        </ErpButton>
                                      </>
                                    )}

                                  {activeTab === 'master_reconcile' &&
                                    (rec.matchStatus === 'transferred' ||
                                      rec.matchStatus === 'approved' ||
                                      rec.matchStatus === 'rejected') && (
                                      <>
                                        <ErpButton
                                          size="sm"
                                          variant="secondary"
                                          disabled={busyAction}
                                          icon={<Link2 className="w-3.5 h-3.5" />}
                                          onClick={() => {
                                            setLinkRecord(rec);
                                            setSelectedLinkErpId(rec.erpRecordId || rec.suggestedErpId || '');
                                            setSelectedLinkErpType(
                                              rec.entityType === 'item' ? 'product' : rec.erpEntityType || ''
                                            );
                                          }}
                                        >
                                          ویرایش اتصال
                                        </ErpButton>
                                        {rec.matchStatus !== 'rejected' && rec.erpRecordId && (
                                          <ErpButton
                                            size="sm"
                                            variant="secondary"
                                            disabled={busyAction}
                                            icon={<Edit3 className="w-3.5 h-3.5" />}
                                            onClick={() =>
                                              openEditMasterModal(
                                                rec,
                                                'approve_update',
                                                rec.erpRecordId || undefined,
                                                rec.entityType === 'item' ? 'product' : rec.erpEntityType || undefined
                                              )
                                            }
                                          >
                                            اصلاح و بروزرسانی
                                          </ErpButton>
                                        )}
                                        <ErpButton
                                          size="sm"
                                          variant="ghost"
                                          disabled={busyAction}
                                          icon={<RotateCcw className="w-3.5 h-3.5" />}
                                          onClick={() => handleMasterDecision(rec, 'reset_to_review')}
                                        >
                                          بازگردانی به بررسی
                                        </ErpButton>
                                      </>
                                    )}

                                  {activeTab === 'document_transfer' && canSelectForTransfer && (
                                    <>
                                      <ErpButton
                                        size="sm"
                                        variant="primary"
                                        disabled={busyAction}
                                        onClick={() => handleOpenDocumentPreview([rec.id])}
                                      >
                                        پیش‌نمایش و انتقال
                                      </ErpButton>
                                      <ErpButton
                                        size="sm"
                                        variant="danger-subtle"
                                        disabled={busyAction}
                                        onClick={() => {
                                          setRejectTarget(rec);
                                          setRejectReason('');
                                        }}
                                      >
                                        رد
                                      </ErpButton>
                                    </>
                                  )}
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Manual Raw Status/Type Code Mapping Table (inside Master Reconcile) */}
              {activeTab === 'master_reconcile' && (
                <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                    <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                      جدول نگاشت دستی کدهای وضعیت خام صندوق (بدون حدس خودکار)
                    </h4>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      هر کد خام State / Type / SaleType که در داده‌های سپیدار مشاهده شود اینجا ظاهر می‌گردد. تا زمانی که معنی یک کد تأیید نشود، اسناد دارای آن کد در وضعیت «نیازمند بررسی» می‌مانند.
                    </p>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-right">
                      <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2.5 px-3 font-bold">گروه کد</th>
                          <th className="py-2.5 px-3 font-bold">کد خام مبدأ</th>
                          <th className="py-2.5 px-3 font-bold">معنی نگاشت‌شده</th>
                          <th className="py-2.5 px-3 font-bold">تایید وضعیت</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {statusMappings.length === 0 ? (
                          <tr>
                            <td colSpan={4} className="py-6 text-center text-slate-400">
                              هنوز کد وضعیت خامی از صندوق دریافت نشده است.
                            </td>
                          </tr>
                        ) : (
                          statusMappings.map((m) => (
                            <tr key={`${m.codeGroup}:${m.rawCode}`}>
                              <td className="py-2.5 px-3 font-bold text-slate-700 dark:text-slate-300">
                                {CODE_GROUP_LABELS[m.codeGroup] || m.codeGroup}
                              </td>
                              <td className="py-2.5 px-3 font-mono font-black text-slate-900 dark:text-slate-100">
                                {m.rawCode}
                              </td>
                              <td className="py-2 px-3">
                                <select
                                  value={m.mappedMeaning}
                                  disabled={busyAction}
                                  onChange={(e) => {
                                    const nextMeaning = e.target.value as SepidarMappedStatusMeaning;
                                    handleSaveStatusMapping(
                                      m,
                                      nextMeaning,
                                      SEPIDAR_MAPPED_MEANING_LABELS_FA[nextMeaning],
                                      nextMeaning !== 'unmapped'
                                    );
                                  }}
                                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold"
                                >
                                  {(Object.keys(SEPIDAR_MAPPED_MEANING_LABELS_FA) as SepidarMappedStatusMeaning[]).map(
                                    (meaning) => (
                                      <option key={meaning} value={meaning}>
                                        {SEPIDAR_MAPPED_MEANING_LABELS_FA[meaning]}
                                      </option>
                                    )
                                  )}
                                </select>
                              </td>
                              <td className="py-2.5 px-3">
                                <StatusText tone={m.isConfirmed && m.mappedMeaning !== 'unmapped' ? 'success' : 'warning'}>
                                  {m.isConfirmed && m.mappedMeaning !== 'unmapped' ? 'تاییدشده' : 'نیازمند تعیین دستی'}
                                </StatusText>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* SUBSECTION 8: OPERATIONS, ERRORS & DISCREPANCIES */}
          {activeTab === 'operations_logs' && (
            <div className="space-y-4">
              {/* Recent Sync Runs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    آخرین بسته‌های دریافت‌شده از سرویس ویندوزی (Sync Runs)
                  </h4>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">موجودیت</th>
                        <th className="py-2.5 px-3 font-bold">حالت</th>
                        <th className="py-2.5 px-3 font-bold">دریافتی / درج / بروزرسانی / خطا</th>
                        <th className="py-2.5 px-3 font-bold">وضعیت</th>
                        <th className="py-2.5 px-3 font-bold">زمان اجرا</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(overview?.recentRuns || []).length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-6 text-center text-slate-400">
                            هنوز اجرای همگام‌سازی ثبت نشده است.
                          </td>
                        </tr>
                      ) : (
                        overview!.recentRuns.map((run) => (
                          <tr key={run.runId}>
                            <td className="py-2.5 px-3 font-bold">{SEPIDAR_ENTITY_LABELS_FA[run.entityType]}</td>
                            <td className="py-2.5 px-3 font-mono">{run.mode}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {run.receivedCount} / +{run.insertedCount} / ~{run.updatedCount} / !{run.errorCount}
                            </td>
                            <td className="py-2.5 px-3">
                              <StatusText
                                tone={
                                  run.status === 'completed'
                                    ? 'success'
                                    : run.status === 'partial'
                                    ? 'warning'
                                    : 'danger'
                                }
                              >
                                {run.status}
                              </StatusText>
                            </td>
                            <td className="py-2.5 px-3 text-slate-500">{fmtDateFa(run.startedAt)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Error Logs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    گزارش خطاها، رکوردهای معیوب و مغایرت‌ها ({filteredErrorsList.length.toLocaleString('fa-IR')})
                  </h4>
                  <div className="w-full sm:w-80">
                    <UnifiedSearchInput
                      value={opsSearchText}
                      onChange={setOpsSearchText}
                      placeholder="جستجو بر اساس مبلغ (ریال)، کد خطا، SourceID یا شرح..."
                    />
                  </div>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredErrorsList.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">
                      {opsSearchText.trim()
                        ? 'هیچ خطا یا مغایرتی مطابق عبارت یا مبلغ جستجو‌شده یافت نشد.'
                        : 'هیچ خطا یا مغایرت ثبت‌شده‌ای وجود ندارد.'}
                    </div>
                  ) : (
                    filteredErrorsList.map((err) => (
                      <div key={err.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusText tone={err.resolved ? 'success' : err.severity === 'error' ? 'danger' : 'warning'}>
                              {err.errorCode}
                            </StatusText>
                            {err.entityType && <span className="font-mono text-slate-500">{err.entityType}</span>}
                            {err.sourceId && <span className="font-mono text-slate-500">#{err.sourceId}</span>}
                            <span className="text-[11px] text-slate-400">{fmtDateFa(err.createdAt)}</span>
                          </div>
                          <p className="text-slate-700 dark:text-slate-300">{err.errorMessage}</p>
                        </div>
                        {!err.resolved && (
                          <ErpButton
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              await resolveSepidarErrorApi(err.id, activeBranchId);
                              notify('هشدار به عنوان بررسی‌شده بسته شد.');
                              await Promise.all([loadOverview(), loadTabData()]);
                            }}
                          >
                            علامت‌گذاری حل‌شده
                          </ErpButton>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* SUBSECTION 9: MONTHLY SALES RECONCILIATION */}
          {activeTab === 'monthly_report' && (
            <SepidarMonthlyReconciliationView
              branchId={activeBranchId}
              dateFilter={activeDateFilter}
              onNotify={notify}
            />
          )}

          {/* SUBSECTION 10: TRANSFER HISTORY, IMPORTED DOCS & AUDIT LOGS */}
          {activeTab === 'transfer_history' && (
            <div className="space-y-4">
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                <div className="flex-1">
                  <UnifiedSearchInput
                    value={historySearchText}
                    onChange={setHistorySearchText}
                    placeholder="جستجو بر اساس مبلغ (ریال)، شماره سند، شناسه دسته، SourceID یا تأییدکننده..."
                  />
                </div>
                {historySearchText.trim() && (
                  <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 shrink-0">
                    {filteredTransferHistory.length.toLocaleString('fa-IR')} دسته · {filteredImportedDocs.length.toLocaleString('fa-IR')} سند تاییدشده · {filteredAuditLogs.length.toLocaleString('fa-IR')} ممیزی
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    سابقه تأییدها و انتقال به ERP ({filteredTransferHistory.length.toLocaleString('fa-IR')} دسته)
                  </h4>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">شناسه دسته</th>
                        <th className="py-2.5 px-3 font-bold">دامنه / نوع</th>
                        <th className="py-2.5 px-3 font-bold">تعداد</th>
                        <th className="py-2.5 px-3 font-bold">جمع خالص (ریال)</th>
                        <th className="py-2.5 px-3 font-bold">تأییدکننده</th>
                        <th className="py-2.5 px-3 font-bold">زمان</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredTransferHistory.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-400">
                            {historySearchText.trim()
                              ? 'موردی مطابق جستجو در سابقه انتقال‌ها یافت نشد.'
                              : 'هنوز هیچ انتقالی تأیید نشده است.'}
                          </td>
                        </tr>
                      ) : (
                        filteredTransferHistory.map((h) => (
                          <tr key={h.id}>
                            <td className="py-2.5 px-3 font-mono">{h.transferBatchId}</td>
                            <td className="py-2.5 px-3 font-bold">
                              {h.transferScope === 'master' ? 'اطلاعات پایه' : 'اسناد'} · {h.entityType}
                            </td>
                            <td className="py-2.5 px-3 font-mono">{h.recordCount.toLocaleString('fa-IR')}</td>
                            <td className="py-2.5 px-3 font-mono font-bold">{fmtRial(h.totalAmountRial)}</td>
                            <td className="py-2.5 px-3">{h.approvedBy}</td>
                            <td className="py-2.5 px-3 text-slate-500">{fmtDateFa(h.approvedAt)}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Imported Documents Isolated Repository */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    مخزن اسناد تاییدشده صندوق (v1 — بدون اثر خودکار روی انبار/خزانه)
                  </h4>
                  <span className="text-[11px] text-slate-500">
                    {filteredImportedDocs.length.toLocaleString('fa-IR')} سند
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950/80 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <tr>
                        <th className="py-2.5 px-3 font-bold">نوع سند</th>
                        <th className="py-2.5 px-3 font-bold">شماره / SourceID</th>
                        <th className="py-2.5 px-3 font-bold">تاریخ شمسی</th>
                        <th className="py-2.5 px-3 font-bold">مبلغ خالص (ریال)</th>
                        <th className="py-2.5 px-3 font-bold">اثر انبار / خزانه</th>
                        <th className="py-2.5 px-3 font-bold">تأییدکننده</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {filteredImportedDocs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-400">
                            {historySearchText.trim()
                              ? 'سندی مطابق جستجو در مخزن اسناد تاییدشده یافت نشد.'
                              : 'سندی در مخزن اسناد تاییدشده ثبت نشده است.'}
                          </td>
                        </tr>
                      ) : (
                        filteredImportedDocs.map((d) => (
                          <tr key={d.id}>
                            <td className="py-2.5 px-3 font-bold">{SEPIDAR_ENTITY_LABELS_FA[d.docType]}</td>
                            <td className="py-2.5 px-3 font-mono">
                              {d.docNumber || '—'} (#{d.sourceId})
                            </td>
                            <td className="py-2.5 px-3 font-mono">{d.jalaliDate || d.docDate?.slice(0, 10) || '—'}</td>
                            <td className="py-2.5 px-3 font-mono font-bold">{fmtRial(d.netAmountRial)}</td>
                            <td className="py-2.5 px-3">
                              <StatusText tone="neutral">
                                انبار: {d.affectsInventory ? 'فعال' : 'خیر'} · خزانه: {d.affectsTreasury ? 'فعال' : 'خیر'}
                              </StatusText>
                            </td>
                            <td className="py-2.5 px-3">{d.approvedBy}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Audit Logs */}
              <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
                <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
                  <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    گزارش ممیزی عملیات کاربران و عامل‌ها (Audit Trail)
                  </h4>
                </div>
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto">
                  {filteredAuditLogs.length === 0 ? (
                    <div className="py-6 text-center text-xs text-slate-400">
                      {historySearchText.trim() ? 'موردی مطابق جستجو در ممیزی یافت نشد.' : 'سابقه‌ای ثبت نشده است.'}
                    </div>
                  ) : (
                    filteredAuditLogs.map((a) => (
                      <div key={a.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-slate-800 dark:text-slate-200">{a.action}</span>
                          <span className="text-slate-500">توسط {a.actorUsername}</span>
                          {a.targetId && <span className="font-mono text-[11px] text-slate-400">[{a.targetId}]</span>}
                        </div>
                        <span className="text-[11px] text-slate-400">{fmtDateFa(a.createdAt)}</span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Inspect Staging Record Detail Modal */}
      <UnifiedModal
        open={Boolean(inspectRecord)}
        onClose={() => setInspectRecord(null)}
        title={`جزئیات رکورد staging — ${inspectRecord ? SEPIDAR_ENTITY_LABELS_FA[inspectRecord.entityType] : ''}`}
        subtitle={inspectRecord ? `SourceID: ${inspectRecord.sourceId} | وضعیت: ${SEPIDAR_MATCH_STATUS_LABELS_FA[inspectRecord.matchStatus]}` : ''}
        icon={<Receipt className="w-5 h-5" />}
        maxWidthClass="max-w-3xl"
      >
        {inspectRecord && (
          <div className="space-y-4 text-xs">
            {inspectRecord.validationErrors.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-500/30 space-y-1">
                <div className="font-bold text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertCircle className="w-4 h-4" /> موارد نیازمند بررسی پیش از انتقال:
                </div>
                <ul className="list-disc pr-5 text-amber-700 dark:text-amber-200 space-y-0.5">
                  {inspectRecord.validationErrors.map((e, idx) => (
                    <li key={idx}>{e}</li>
                  ))}
                </ul>
              </div>
            )}

            {inspectRecord.diffSummary.length > 0 && (
              <div className="space-y-1.5">
                <div className="font-bold text-slate-700 dark:text-slate-300">مقایسه فیلدها (صندوق در برابر ERP):</div>
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-50 dark:bg-slate-950 text-slate-500">
                      <tr>
                        <th className="py-2 px-3">فیلد</th>
                        <th className="py-2 px-3">مقدار صندوق سپیدار</th>
                        <th className="py-2 px-3">مقدار فعلی ERP</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {inspectRecord.diffSummary.map((d) => (
                        <tr key={d.field}>
                          <td className="py-2 px-3 font-bold">{d.labelFa}</td>
                          <td className="py-2 px-3 font-mono text-rose-700 dark:text-rose-400">{String(d.sourceValue ?? '—')}</td>
                          <td className="py-2 px-3 font-mono text-slate-600 dark:text-slate-300">{String(d.erpValue ?? '—')}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="font-bold text-slate-700 dark:text-slate-300">
                  داده پاک‌سازی‌شده دریافتی از {inspectRecord.sourceDbName || SEPIDAR_DEFAULT_DB_NAME} (شماره حساب‌ها ماسک شده و فیلدهای حساس حذف شده‌اند):
                </div>
                <div className="w-full sm:w-64">
                  <UnifiedSearchInput
                    value={inspectSearch}
                    onChange={setInspectSearch}
                    placeholder="جستجوی مبلغ (ریال) یا فیلد..."
                  />
                </div>
              </div>
              <pre
                dir="ltr"
                className="p-3 rounded-xl bg-slate-950 text-slate-200 text-[11px] font-mono overflow-x-auto max-h-80"
              >
                {filteredInspectPayloadLines}
              </pre>
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Master Create / Update with Field Overrides Modal (Title, Accounting Code, Barcode) */}
      <UnifiedModal
        open={Boolean(editMasterModal)}
        onClose={() => setEditMasterModal(null)}
        title={
          editMasterModal?.action === 'approve_create'
            ? 'بررسی، اصلاح و ایجاد محصول نهایی در ERP'
            : 'بررسی، اصلاح و بروزرسانی رکورد در ERP'
        }
        subtitle={
          editMasterModal
            ? `${SEPIDAR_ENTITY_LABELS_FA[editMasterModal.record.entityType]} · SourceID: ${editMasterModal.record.sourceId}`
            : ''
        }
        icon={<Edit3 className="w-5 h-5" />}
        maxWidthClass="max-w-lg"
        onSave={() => {
          if (!editMasterModal) return;
          if (editMasterModal.record.entityType === 'item' && !overrideTitle.trim()) {
            notify('وارد کردن نام فارسی/متنی محصول نهایی الزامی است (بارکد در فیلد جداگانه ثبت می‌شود).', 'error');
            return;
          }
          handleMasterDecision(
            editMasterModal.record,
            editMasterModal.action,
            editMasterModal.erpRecordId,
            editMasterModal.erpEntityType,
            {
              title: overrideTitle.trim() || undefined,
              accountingCode: overrideAccCode.trim() || undefined,
              barcode: overrideBarcode.trim() || undefined,
            }
          );
        }}
        saveLabel={editMasterModal?.action === 'approve_create' ? 'تأیید و ایجاد در ERP' : 'تأیید و بروزرسانی در ERP'}
        saveDisabled={busyAction}
      >
        {editMasterModal && (
          <div className="space-y-3.5 text-xs">
            {editMasterModal.record.titleIsBarcode && (
              <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-500/30 bg-amber-50/70 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
                <span>
                  {editMasterModal.record.titleBarcodeWarning ||
                    'در سپیدار مقدار بارکد داخل فیلد عنوان (Title) ثبت شده است. بارکد به فیلد بارکد منتقل شد؛ لطفاً نام واقعی محصول نهایی را وارد کنید.'}
                </span>
              </div>
            )}

            <div className="space-y-1">
              <label className="block font-bold text-slate-700 dark:text-slate-200">
                {editMasterModal.record.entityType === 'item' ? 'نام محصول نهایی در بخش فروش' : 'عنوان / نام رکورد'}
              </label>
              <input
                type="text"
                value={overrideTitle}
                onChange={(e) => setOverrideTitle(e.target.value)}
                placeholder="مثال: شیرینی تر مخلوط ممتاز"
                className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-bold text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="block font-bold text-slate-700 dark:text-slate-200">
                  {editMasterModal.record.entityType === 'item' ? 'کد حسابداری محصول (accountId / Code)' : 'کد'}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={overrideAccCode}
                  onChange={(e) => setOverrideAccCode(e.target.value)}
                  className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-slate-100"
                />
              </div>

              {editMasterModal.record.entityType === 'item' && (
                <div className="space-y-1">
                  <label className="block font-bold text-slate-700 dark:text-slate-200">بارکد محصول</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={overrideBarcode}
                    onChange={(e) => setOverrideBarcode(e.target.value)}
                    className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono font-bold text-slate-900 dark:text-slate-100"
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </UnifiedModal>

      {/* Manual Link Existing ERP Record Modal */}
      <UnifiedModal
        open={Boolean(linkRecord)}
        onClose={() => setLinkRecord(null)}
        title="اتصال دستی رکورد صندوق به رکورد موجود در ERP"
        subtitle={linkRecord?.displayTitle || ''}
        icon={<Link2 className="w-5 h-5" />}
        onSave={() => {
          if (!linkRecord || !selectedLinkErpId) return;
          handleMasterDecision(
            linkRecord,
            'link_existing',
            selectedLinkErpId,
            linkRecord.entityType === 'item' ? 'product' : selectedLinkErpType
          );
        }}
        saveLabel="تایید و ثبت اتصال"
        saveDisabled={!selectedLinkErpId || busyAction}
      >
        {linkRecord && (
          <div className="space-y-3 text-xs min-h-[260px]">
            <p className="text-slate-600 dark:text-slate-400">
              {linkRecord.entityType === 'item' ? (
                <>
                  محصول نهایی متناظر در <strong className="font-bold text-slate-800 dark:text-slate-200">بخش فروش (Products)</strong> را انتخاب کنید تا نگاشت پایدار بین <span className="font-mono font-bold">item#{linkRecord.sourceId}</span> (کد سپیدار: <span className="font-mono font-bold">{linkRecord.sourceCode || '—'}</span>) و ERP ذخیره شود:
                </>
              ) : (
                <>
                  رکورد متناظر در ERP را انتخاب کنید تا نگاشت پایدار بین <span className="font-mono font-bold">{linkRecord.entityType}#{linkRecord.sourceId}</span> و ERP ذخیره شود:
                </>
              )}
            </p>
            <SearchableSelect
              options={getCandidateListForEntity(linkRecord.entityType, erpCandidates).map((c) => ({
                value: `${c.erpEntityType}|${c.id}`,
                label: c.label,
                searchText: c.searchBlob,
              }))}
              value={selectedLinkErpId ? `${selectedLinkErpType}|${selectedLinkErpId}` : ''}
              onChange={(val) => {
                if (!val) {
                  setSelectedLinkErpType('');
                  setSelectedLinkErpId('');
                  return;
                }
                const [etype, eid] = val.split('|');
                setSelectedLinkErpType(etype || '');
                setSelectedLinkErpId(eid || '');
              }}
              placeholder="جستجو و انتخاب رکورد موجود ERP..."
              searchPlaceholder="جستجوی فارسی نام، کد حسابداری (accountId)، بارکد یا دوره..."
              className="w-full"
              usePortal
            />
          </div>
        )}
      </UnifiedModal>

      {/* Reject Reason Modal */}
      <UnifiedModal
        open={Boolean(rejectTarget)}
        onClose={() => setRejectTarget(null)}
        title="رد کردن رکورد staging"
        subtitle={rejectTarget?.displayTitle || ''}
        icon={<XCircle className="w-5 h-5" />}
        onSave={handleConfirmReject}
        saveLabel="ثبت رد رکورد"
        saveDisabled={busyAction}
      >
        <div className="space-y-3 text-xs">
          <label className="block font-bold text-slate-700 dark:text-slate-300">علت رد کردن (در سابقه ممیزی ذخیره می‌شود):</label>
          <textarea
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="مثال: فاکتور تکراری با سابقه فروش اکسل ماه گذشته..."
            className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
          />
        </div>
      </UnifiedModal>

      {/* Mandatory Document Transfer Preview & Approval Modal */}
      <UnifiedModal
        open={Boolean(docPreview)}
        onClose={() => setDocPreview(null)}
        title="پیش‌نمایش نهایی و تأیید انتقال اسناد به ERP"
        subtitle="لطفاً تعداد اسناد، جمع ریالی و هشدارها را پیش از تأیید نهایی بررسی کنید."
        icon={<FileCheck2 className="w-5 h-5" />}
        maxWidthClass="max-w-3xl"
        onSave={handleCommitDocumentTransfer}
        saveLabel={`تایید و انتقال ${docPreview?.eligibleCount || 0} سند`}
        saveDisabled={
          busyAction ||
          !docPreview ||
          docPreview.eligibleCount === 0 ||
          (docPreview.duplicateWarningCount > 0 && !allowDupWarnings)
        }
      >
        {docPreview && (
          <div className="space-y-4 text-xs">
            <KpiStrip
              items={[
                { label: 'قابل انتقال / مسدود', value: `${docPreview.eligibleCount} / ${docPreview.blockedCount}`, tone: docPreview.eligibleCount > 0 ? 'success' : 'danger' },
                { label: 'فروش ناخالص (ریال)', value: fmtRial(docPreview.grossAmountRial), isAmount: true },
                { label: 'تخفیف / مالیات', value: fmtRial(docPreview.taxDutyAmountRial - docPreview.discountAmountRial), isAmount: true },
                { label: 'خالص قابل انتقال (ریال)', value: fmtRial(docPreview.netAmountRial), tone: 'success', isAmount: true },
              ]}
            />

            <div className="p-3 rounded-xl bg-cyan-50 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-500/30 text-cyan-900 dark:text-cyan-200 leading-5">
              {docPreview.safetyNoticeFa}
            </div>

            {docPreview.blockedItems.length > 0 && (
              <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 space-y-1.5">
                <div className="font-bold text-rose-800 dark:text-rose-300">
                  {docPreview.blockedItems.length} سند مسدود (منتقل نخواهند شد):
                </div>
                <ul className="list-disc pr-5 text-rose-700 dark:text-rose-300 max-h-36 overflow-y-auto space-y-0.5">
                  {docPreview.blockedItems.map((b) => (
                    <li key={b.id}>
                      <span className="font-mono font-bold">{b.docNumber || b.sourceId}</span>: {b.reasons.join(' | ')}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {docPreview.duplicateWarnings.length > 0 && (
              <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-500/30 space-y-2">
                <div className="font-bold text-amber-800 dark:text-amber-300">
                  هشدار احتمال تکراری بودن با سابقه اکسل ERP ({docPreview.duplicateWarnings.length} سند):
                </div>
                <ul className="list-disc pr-5 text-amber-800 dark:text-amber-200 max-h-32 overflow-y-auto space-y-0.5">
                  {docPreview.duplicateWarnings.map((w) => (
                    <li key={w.id}>
                      سند <span className="font-mono font-bold">{w.docNumber || w.sourceId}</span> مشابه {w.candidates[0]?.reason}
                    </li>
                  ))}
                </ul>
                <label className="flex items-center gap-2 pt-1 cursor-pointer font-bold text-amber-900 dark:text-amber-200">
                  <input
                    type="checkbox"
                    checked={allowDupWarnings}
                    onChange={(e) => setAllowDupWarnings(e.target.checked)}
                  />
                  <span>موارد تکراری را بررسی کردم و ثبت این اسناد را صریحاً تایید می‌کنم.</span>
                </label>
              </div>
            )}

            <div>
              <label className="block font-bold text-slate-700 dark:text-slate-300 mb-1">یادداشت دسته انتقال (اختیاری):</label>
              <input
                type="text"
                value={transferNotes}
                onChange={(e) => setTransferNotes(e.target.value)}
                placeholder="مثال: تایید اسناد فروش نیمه اول فروردین..."
                className="w-full h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>
        )}
      </UnifiedModal>
    </div>
  );
};
